// Pure headless corridor direction locking, safe refuge analysis, portal admission control,
// dynamic bypass rerouting & N-consist wait-for graph cycle detection.
// ZERO React / DOM / Canvas imports. ZERO map-ID hardcoding.

import {
  CompiledEdge,
  Consist,
  ConsistGeometrySnapshot,
  DeadlockCycle,
  EdgeSpan,
  ExternalTrainNotice,
  RouteConflictInfo,
  RouteStep,
  SimState,
  YardMapData,
} from './types';
import {
  COUPLER_GAP,
  compileMapEdges,
  computeConsistLength,
  evaluateConsistGeometry,
} from './geometry';
import { freightFormationLength, getRollingStockPreset, passengerFormation } from './rollingStock';
import { getRailNetwork, passagePool, receivingPool } from './railTopology';
import { detectDeadlocks, resourceView } from './dispatch';
import { createMapCache } from './mapCache';
import {
  FOULING_STOP_BUFFER_M,
  buildMapLookups,
  getEdgeCode,
  getFouledNodeMap,
  getFoulingTopology,
  getLegalNextEdges,
  getNodeEdgeDir,
  getNodeEntryFoulingDistance,
  getRouteLockedEdgeIds,
  isDeadEndTrack,
} from './topology';
import { planDispatchRoute, planMoveRoute } from './pathfinder';

export type CorridorKind =
  | 'single_track_bottleneck'
  | 'passing_loop'
  | 'portal_stem'
  | 'dead_end_spur';

export interface Corridor {
  id: string;
  kind: CorridorKind;
  edgeIds: string[];
  /** Canonical travel dir along each edge when traversing endNodeIds[0] -> endNodeIds[1] */
  edgeDirs: Array<1 | -1>;
  endNodeIds: [string, string];
  totalLengthM: number;
  isBridge: boolean;
  isPortalConnected: boolean;
  isBidirectional: boolean;
  fixedCanonicalDir?: 1 | -1; // 1 = end0->end1, -1 = end1->end0
  label: string;
}

export interface CorridorEdgeInfo {
  edgeId: string;
  corridorId: string | null;
  lengthM: number;
  usableLengthM: number;
  marginFrom: number;
  marginTo: number;
  isBridge: boolean;
  isNoStopZone: boolean;
  noStopReason?: string;
}

export interface CorridorTopology {
  corridors: Corridor[];
  corridorById: Record<string, Corridor>;
  edgeToCorridorId: Record<string, string | null>;
  edgeInfo: Record<string, CorridorEdgeInfo>;
  bridgeEdgeIds: Set<string>;
  portalFunnelCorridorIds: Record<string, string[]>;
  singleTrackBottleneckCount: number;
  noStopZoneEdgeCount: number;
}

export interface CorridorSummaryStats {
  totalCorridors: number;
  singleTrackBottlenecks: number;
  passingLoops: number;
  portalStems: number;
  deadEndSpurs: number;
  noStopZoneEdges: number;
  bottleneckLabels: string[];
  portalFunnels: Record<string, string[]>;
}

const DEFAULT_SHORT_THROAT_USABLE_M = 55;
const REFUGE_LENGTH_MARGIN_M = 3.0;
const LOOP_LENGTH_MARGIN_M = 6.0;
const BUFFER_STOP_MARGIN_M = 3.5;
const NON_FOULING_END_MARGIN_M = 2.0;

const corridorTopoCache = createMapCache<CorridorTopology>();

function findBridgeEdgeIds(map: YardMapData): Set<string> {
  const adj = new Map<string, Array<{ edgeId: string; to: string }>>();
  for (const n of map.nodes) adj.set(n.id, []);
  for (const e of map.edges) {
    adj.get(e.fromNodeId)?.push({ edgeId: e.id, to: e.toNodeId });
    adj.get(e.toNodeId)?.push({ edgeId: e.id, to: e.fromNodeId });
  }

  let timer = 0;
  const tin = new Map<string, number>();
  const low = new Map<string, number>();
  const bridges = new Set<string>();

  const dfs = (u: string, parentEdgeId: string | null) => {
    timer += 1;
    tin.set(u, timer);
    low.set(u, timer);
    for (const { edgeId, to } of adj.get(u) ?? []) {
      if (edgeId === parentEdgeId) continue;
      if (tin.has(to)) {
        low.set(u, Math.min(low.get(u)!, tin.get(to)!));
      } else {
        dfs(to, edgeId);
        low.set(u, Math.min(low.get(u)!, low.get(to)!));
        if (low.get(to)! > tin.get(u)!) {
          bridges.add(edgeId);
        }
      }
    }
  };

  for (const n of map.nodes) {
    if (!tin.has(n.id)) dfs(n.id, null);
  }
  return bridges;
}

function classifyCorridor(
  map: YardMapData,
  endAId: string,
  endBId: string,
  isBridge: boolean
): {
  kind: CorridorKind;
  isPortalConnected: boolean;
  isBidirectional: boolean;
  fixedCanonicalDir?: 1 | -1;
} {
  const nodeMap = new Map(map.nodes.map((n) => [n.id, n]));
  const nodeA = nodeMap.get(endAId);
  const nodeB = nodeMap.get(endBId);
  const aIsBuffer = nodeA?.kind === 'buffer';
  const bIsBuffer = nodeB?.kind === 'buffer';
  const aIsPortal = nodeA?.kind === 'portal';
  const bIsPortal = nodeB?.kind === 'portal';
  const isPortalConnected = aIsPortal || bIsPortal;

  let isBidirectional = true;
  let fixedCanonicalDir: 1 | -1 | undefined;

  if (aIsPortal && !bIsPortal) {
    const role = nodeA?.portalConfig?.role ?? 'bidirectional';
    if (role === 'inbound') {
      isBidirectional = false;
      fixedCanonicalDir = 1; // A (portal) -> B (yard)
    } else if (role === 'outbound') {
      isBidirectional = false;
      fixedCanonicalDir = -1; // B (yard) -> A (portal)
    }
  } else if (bIsPortal && !aIsPortal) {
    const role = nodeB?.portalConfig?.role ?? 'bidirectional';
    if (role === 'inbound') {
      isBidirectional = false;
      fixedCanonicalDir = -1; // B (portal) -> A (yard)
    } else if (role === 'outbound') {
      isBidirectional = false;
      fixedCanonicalDir = 1; // A (yard) -> B (portal)
    }
  }

  let kind: CorridorKind;
  if (aIsBuffer || bIsBuffer) {
    kind = 'dead_end_spur';
    isBidirectional = false;
  } else if (isPortalConnected && !isBidirectional) {
    kind = 'portal_stem';
  } else if (isBridge && isBidirectional) {
    kind = 'single_track_bottleneck';
  } else {
    kind = 'passing_loop';
  }

  return { kind, isPortalConnected, isBidirectional, fixedCanonicalDir };
}

/**
 * Automatically derives logical corridors, single-track bottlenecks, portal funnels,
 * and no-stop throat zones strictly from the undirected rail graph & fouling clearances.
 */
export function getCorridorTopology(
  map: YardMapData,
  compiled?: Record<string, CompiledEdge>
): CorridorTopology {
  const cached = corridorTopoCache.get(map);
  if (cached) return cached;

  const compMap = compiled ?? compileMapEdges(map);
  const lookups = buildMapLookups(map);
  const foulingTopo = getFoulingTopology(map, compMap);
  const bridgeEdgeIds = findBridgeEdgeIds(map);

  const adj = new Map<string, Array<{ edgeId: string; other: string }>>();
  for (const n of map.nodes) adj.set(n.id, []);
  for (const e of map.edges) {
    adj.get(e.fromNodeId)?.push({ edgeId: e.id, other: e.toNodeId });
    adj.get(e.toNodeId)?.push({ edgeId: e.id, other: e.fromNodeId });
  }

  const assignedEdge = new Set<string>();
  const corridors: Corridor[] = [];
  const corridorById: Record<string, Corridor> = {};
  const edgeToCorridorId: Record<string, string | null> = {};

  for (const e of map.edges) edgeToCorridorId[e.id] = null;

  const registerCorridor = (
    edgeIds: string[],
    edgeDirs: Array<1 | -1>,
    endNodeIds: [string, string]
  ) => {
    const isBridge = edgeIds.some((eid) => bridgeEdgeIds.has(eid));
    const cls = classifyCorridor(map, endNodeIds[0], endNodeIds[1], isBridge);
    const totalLengthM = edgeIds.reduce(
      (sum, eid) => sum + (compMap[eid]?.length ?? 0),
      0
    );
    const codes = edgeIds.map((eid) => getEdgeCode(map, eid));
    const label =
      codes.length === 1 ? codes[0] : `${codes[0]}..${codes[codes.length - 1]}`;
    const id = `cor_${corridors.length + 1}_${codes[0]}`;
    const cor: Corridor = {
      id,
      kind: cls.kind,
      edgeIds,
      edgeDirs,
      endNodeIds,
      totalLengthM,
      isBridge,
      isPortalConnected: cls.isPortalConnected,
      isBidirectional: cls.isBidirectional,
      fixedCanonicalDir: cls.fixedCanonicalDir,
      label,
    };
    corridors.push(cor);
    corridorById[id] = cor;
    for (const eid of edgeIds) {
      assignedEdge.add(eid);
      edgeToCorridorId[eid] = id;
    }
  };

  // Class A: Maximal deg === 2 chains (2+ edges linked through degree-2 nodes)
  for (const startEdge of map.edges) {
    if (assignedEdge.has(startEdge.id)) continue;
    const fromDeg = adj.get(startEdge.fromNodeId)?.length ?? 0;
    const toDeg = adj.get(startEdge.toNodeId)?.length ?? 0;
    if (fromDeg !== 2 && toDeg !== 2) continue;

    // Orient chain starting from startEdge.fromNodeId -> startEdge.toNodeId
    const chainIds: string[] = [startEdge.id];
    const chainDirs: Array<1 | -1> = [1];
    const localVisited = new Set<string>([startEdge.id]);

    // Extend forward from toNodeId
    let endB = startEdge.toNodeId;
    while ((adj.get(endB)?.length ?? 0) === 2) {
      const next = adj.get(endB)?.find((x) => !localVisited.has(x.edgeId));
      if (!next || assignedEdge.has(next.edgeId)) break;
      const eObj = lookups.edgeMap.get(next.edgeId);
      if (!eObj) break;
      localVisited.add(next.edgeId);
      chainIds.push(next.edgeId);
      chainDirs.push(eObj.fromNodeId === endB ? 1 : -1);
      endB = next.other;
    }

    // Extend backward from fromNodeId
    let endA = startEdge.fromNodeId;
    while ((adj.get(endA)?.length ?? 0) === 2) {
      const prev = adj.get(endA)?.find((x) => !localVisited.has(x.edgeId));
      if (!prev || assignedEdge.has(prev.edgeId)) break;
      const eObj = lookups.edgeMap.get(prev.edgeId);
      if (!eObj) break;
      localVisited.add(prev.edgeId);
      chainIds.unshift(prev.edgeId);
      // Since we prepend going backward from endA -> prev.other, canonical dir prev.other -> endA
      chainDirs.unshift(eObj.toNodeId === endA ? 1 : -1);
      endA = prev.other;
    }

    if (chainIds.length >= 2) {
      registerCorridor(chainIds, chainDirs, [endA, endB]);
    }
  }

  // Class B: Standalone single-edge portal stems (e.g. M8, SH1, E_M_W, E_M_E)
  for (const e of map.edges) {
    if (assignedEdge.has(e.id)) continue;
    const fNode = lookups.nodeMap.get(e.fromNodeId);
    const tNode = lookups.nodeMap.get(e.toNodeId);
    if (fNode?.kind === 'portal' || tNode?.kind === 'portal') {
      registerCorridor([e.id], [1], [e.fromNodeId, e.toNodeId]);
    }
  }

  // Class C: Standalone switch/crossing-to-switch/crossing bridge edges (mainline/lead single-track necks)
  for (const e of map.edges) {
    if (assignedEdge.has(e.id)) continue;
    if (!bridgeEdgeIds.has(e.id)) continue;
    if (e.trackType !== 'mainline' && e.trackType !== 'lead') continue;
    const fNode = lookups.nodeMap.get(e.fromNodeId);
    const tNode = lookups.nodeMap.get(e.toNodeId);
    if (!fNode || !tNode) continue;
    if (fNode.kind === 'buffer' || tNode.kind === 'buffer') continue;
    registerCorridor([e.id], [1], [e.fromNodeId, e.toNodeId]);
  }

  // Compute usable lengths & no-stop zones
  const edgeInfo: Record<string, CorridorEdgeInfo> = {};
  let noStopZoneEdgeCount = 0;

  for (const e of map.edges) {
    const comp = compMap[e.id];
    const lengthM = comp?.length ?? 0;
    const fNode = lookups.nodeMap.get(e.fromNodeId);
    const tNode = lookups.nodeMap.get(e.toNodeId);
    const foulFrom = getNodeEntryFoulingDistance(foulingTopo, e.id, e.fromNodeId);
    const foulTo = getNodeEntryFoulingDistance(foulingTopo, e.id, e.toNodeId);
    const marginFrom =
      foulFrom > 0
        ? foulFrom + FOULING_STOP_BUFFER_M
        : fNode?.kind === 'buffer'
          ? BUFFER_STOP_MARGIN_M
          : fNode?.kind === 'portal'
            ? 0
            : NON_FOULING_END_MARGIN_M;
    const marginTo =
      foulTo > 0
        ? foulTo + FOULING_STOP_BUFFER_M
        : tNode?.kind === 'buffer'
          ? BUFFER_STOP_MARGIN_M
          : tNode?.kind === 'portal'
            ? 0
            : NON_FOULING_END_MARGIN_M;
    const usableLengthM = Math.max(0, lengthM - marginFrom - marginTo);

    const corId = edgeToCorridorId[e.id] ?? null;
    const cor = corId ? corridorById[corId] : null;
    const bothJunctionLike =
      (fNode?.kind === 'switch' || fNode?.kind === 'crossing') &&
      (tNode?.kind === 'switch' || tNode?.kind === 'crossing');

    let isNoStopZone = false;
    let noStopReason: string | undefined;

    if (cor?.kind === 'single_track_bottleneck') {
      isNoStopZone = true;
      noStopReason = `双向单线瓶颈走廊 (${cor.label})`;
    } else if (e.trackType === 'lead') {
      isNoStopZone = true;
      noStopReason = '道岔联络/渡线咽喉';
    } else if (cor?.kind === 'portal_stem' && !cor.isBidirectional) {
      const endA = lookups.nodeMap.get(cor.endNodeIds[0]);
      const endB = lookups.nodeMap.get(cor.endNodeIds[1]);
      const isOutbound =
        (endA?.kind === 'portal' && endA.portalConfig?.role === 'outbound') ||
        (endB?.kind === 'portal' && endB.portalConfig?.role === 'outbound');
      if (isOutbound) {
        isNoStopZone = true;
        noStopReason = '出站单向正线区间';
      }
    } else if (bothJunctionLike && usableLengthM < DEFAULT_SHORT_THROAT_USABLE_M) {
      isNoStopZone = true;
      noStopReason = '道岔间短咽喉区段';
    }

    if (isNoStopZone) noStopZoneEdgeCount += 1;

    edgeInfo[e.id] = {
      edgeId: e.id,
      corridorId: corId,
      lengthM,
      usableLengthM,
      marginFrom, marginTo,
      isBridge: bridgeEdgeIds.has(e.id),
      isNoStopZone,
      noStopReason,
    };
  }

  // Compute portal entry funnels: BFS inward strictly across bridge corridors until hitting parallel yard throat
  const portalFunnelCorridorIds: Record<string, string[]> = {};
  for (const node of map.nodes) {
    if (node.kind !== 'portal') continue;
    const funnel: string[] = [];
    const visitedNodes = new Set<string>([node.id]);
    const queue: string[] = [node.id];

    while (queue.length > 0) {
      const curNodeId = queue.shift()!;
      const inc = adj.get(curNodeId) ?? [];
      for (const { edgeId, other } of inc) {
        if (visitedNodes.has(other)) continue;
        if (!bridgeEdgeIds.has(edgeId)) continue;
        const eObj = lookups.edgeMap.get(edgeId);
        if (!eObj || (eObj.trackType !== 'mainline' && eObj.trackType !== 'lead')) continue;
        const cId = edgeToCorridorId[edgeId];
        if (cId && !funnel.includes(cId)) {
          const cor = corridorById[cId];
          // Don't include dead-end spurs or sibling portal stems (another portal's dead branch)
          const isSiblingPortalBranch =
            cor &&
            cor.isPortalConnected &&
            !cor.endNodeIds.includes(node.id);
          if (cor && cor.kind !== 'dead_end_spur' && !isSiblingPortalBranch) {
            funnel.push(cId);
            // Jump to the far endpoint of this bridge corridor if all its edges are bridges
            if (cor.edgeIds.every((eid) => bridgeEdgeIds.has(eid))) {
              const farEnd =
                cor.endNodeIds[0] === curNodeId ? cor.endNodeIds[1] : cor.endNodeIds[0];
              if (!visitedNodes.has(farEnd)) {
                visitedNodes.add(farEnd);
                // Only keep expanding deeper if the far end isn't a portal
                const farNode = lookups.nodeMap.get(farEnd);
                if (farNode && farNode.kind !== 'portal' && farNode.kind !== 'buffer') {
                  queue.push(farEnd);
                }
              }
              continue;
            }
          }
          continue;
        }
        visitedNodes.add(other);
        const otherNode = lookups.nodeMap.get(other);
        if (otherNode && otherNode.kind !== 'portal' && otherNode.kind !== 'buffer') {
          queue.push(other);
        }
      }
    }
    portalFunnelCorridorIds[node.id] = funnel;
  }

  const singleTrackBottleneckCount = corridors.filter(
    (c) => c.kind === 'single_track_bottleneck'
  ).length;

  const topo: CorridorTopology = {
    corridors,
    corridorById,
    edgeToCorridorId,
    edgeInfo,
    bridgeEdgeIds,
    portalFunnelCorridorIds,
    singleTrackBottleneckCount,
    noStopZoneEdgeCount,
  };
  corridorTopoCache.set(map, topo);
  return topo;
}

export function getCorridorSummaryStats(map: YardMapData): CorridorSummaryStats {
  const topo = getCorridorTopology(map);
  const bottlenecks = topo.corridors.filter((c) => c.kind === 'single_track_bottleneck');
  const portalFunnels: Record<string, string[]> = {};
  for (const [pid, cIds] of Object.entries(topo.portalFunnelCorridorIds)) {
    const p = map.nodes.find((n) => n.id === pid);
    const key = p?.name ?? pid;
    portalFunnels[key] = cIds.map((cid) => topo.corridorById[cid]?.label ?? cid);
  }
  return {
    totalCorridors: topo.corridors.length,
    singleTrackBottlenecks: bottlenecks.length,
    passingLoops: topo.corridors.filter((c) => c.kind === 'passing_loop').length,
    portalStems: topo.corridors.filter((c) => c.kind === 'portal_stem').length,
    deadEndSpurs: topo.corridors.filter((c) => c.kind === 'dead_end_spur').length,
    noStopZoneEdges: topo.noStopZoneEdgeCount,
    bottleneckLabels: bottlenecks.map((c) => c.label),
    portalFunnels,
  };
}

/**
 * Returns whether stopping a consist of length `consistLength` on `edgeId` is safe
 * (never blocks a single-track bottleneck corridor or short switch throat).
 */
export function isSafeRefugeEdge(
  topology: CorridorTopology,
  edgeId: string,
  consistLength: number,
  options?: { travelDir?: 1 | -1; allowPortalExit?: boolean; map?: YardMapData }
): boolean {
  const info = topology.edgeInfo[edgeId];
  if (!info) return false;

  if (options?.allowPortalExit && options.map && options.travelDir) {
    const e = options.map.edges.find((x) => x.id === edgeId);
    if (e) {
      const exitNodeId = options.travelDir === 1 ? e.toNodeId : e.fromNodeId;
      const exitNode = options.map.nodes.find((n) => n.id === exitNodeId);
      if (exitNode?.kind === 'portal') return true;
    }
  }

  if (info.isNoStopZone) return false;
  if (info.usableLengthM >= consistLength + REFUGE_LENGTH_MARGIN_M) return true;

  // Exception: multi-edge parallel passing loop whose cumulative length fully holds the consist
  if (info.corridorId) {
    const cor = topology.corridorById[info.corridorId];
    if (cor && cor.kind === 'passing_loop' && cor.edgeIds.length >= 2) {
      if (cor.totalLengthM >= consistLength + LOOP_LENGTH_MARGIN_M) {
        return true;
      }
    }
  }

  return false;
}

function getCanonicalDirForEdgeStep(
  corridor: Corridor,
  edgeId: string,
  travelDir: 1 | -1
): 1 | -1 {
  const idx = corridor.edgeIds.indexOf(edgeId);
  if (idx < 0) return travelDir;
  return corridor.edgeDirs[idx] === travelDir ? 1 : -1;
}

interface CorridorOccupant {
  consistId: string;
  canonicalDir: 1 | -1 | 0; // 0 = stationary without known direction
  source: 'physical' | 'locked_route';
}

export interface CorridorLiveState {
  corridorId: string;
  occupants: CorridorOccupant[];
  activeDirs: Set<1 | -1>;
  hasStationaryUnknown: boolean;
}

export function getCorridorLiveState(
  state: SimState,
  corridor: Corridor,
  geos: Record<string, ConsistGeometrySnapshot>,
  ignoreConsistId?: string
): CorridorLiveState {
  const edgeSet = new Set(corridor.edgeIds);
  const occupants: CorridorOccupant[] = [];
  const activeDirs = new Set<1 | -1>();
  let hasStationaryUnknown = false;

  const addOcc = (consistId: string, dir: 1 | -1 | 0, source: 'physical' | 'locked_route') => {
    occupants.push({ consistId, canonicalDir: dir, source });
    if (dir === 1 || dir === -1) activeDirs.add(dir);
    else hasStationaryUnknown = true;
  };

  // 1. Physical occupancy
  for (const c of state.consists) {
    if (c.dispatched || c.id === ignoreConsistId) continue;
    const snap = geos[c.id];
    const physEdges = snap
      ? snap.occupiedEdgeSpans.filter((sp) => sp.sMax - sp.sMin > 0.05).map((sp) => sp.edgeId)
      : c.chain.map((ce) => ce.edgeId);

    const hitEdge = physEdges.find((eid) => edgeSet.has(eid));
    const exitingPortalInCorridor =
      c.portalExit && edgeSet.has(c.portalExit.edgeId);

    if (!hitEdge && !exitingPortalInCorridor) continue;

    let dir: 1 | -1 | 0 = 0;
    if (c.portalExit && edgeSet.has(c.portalExit.edgeId)) {
      dir = getCanonicalDirForEdgeStep(corridor, c.portalExit.edgeId, c.portalExit.outwardDir);
    } else if (c.activeRoute) {
      const leg = c.activeRoute.legs[c.activeRoute.currentLegIndex];
      const matchStep = leg?.steps.find((st) => edgeSet.has(st.edgeId));
      if (matchStep) {
        dir = getCanonicalDirForEdgeStep(corridor, matchStep.edgeId, matchStep.dir);
      }
    }
    if (dir === 0 && hitEdge && Math.abs(c.speed) > 0.05) {
      const seg = c.chain.find((ce) => ce.edgeId === hitEdge);
      if (seg) {
        const travelDir: 1 | -1 = c.speed >= 0 ? seg.dir : (seg.dir === 1 ? -1 : 1);
        dir = getCanonicalDirForEdgeStep(corridor, hitEdge, travelDir);
      }
    }
    addOcc(c.id, dir, 'physical');
  }

  // 2. Un-cleared locked route segments
  const lookups = buildMapLookups(state.map);
  for (const r of state.lockedRoutes) {
    if (r.consistId && r.consistId === ignoreConsistId) continue;
    const ownerId = r.consistId ?? `route:${r.id}`;
    const lockedSet = new Set(getRouteLockedEdgeIds(r));
    const matching = r.edgeIds.filter((eid) => edgeSet.has(eid) && lockedSet.has(eid));
    if (matching.length === 0) continue;

    let dir: 1 | -1 | 0 = 0;
    if (matching.length >= 2) {
      const i0 = corridor.edgeIds.indexOf(matching[0]);
      const i1 = corridor.edgeIds.indexOf(matching[1]);
      if (i0 >= 0 && i1 >= 0 && i0 !== i1) {
        dir = i1 > i0 ? 1 : -1;
      }
    }
    if (dir === 0) {
      const mIdx = r.edgeIds.indexOf(matching[0]);
      const eObj = lookups.edgeMap.get(matching[0]);
      if (eObj && mIdx < r.edgeIds.length - 1) {
        const nxtObj = lookups.edgeMap.get(r.edgeIds[mIdx + 1]);
        if (nxtObj) {
          const sharedIsTo =
            eObj.toNodeId === nxtObj.fromNodeId || eObj.toNodeId === nxtObj.toNodeId;
          const travelDir: 1 | -1 = sharedIsTo ? 1 : -1;
          dir = getCanonicalDirForEdgeStep(corridor, matching[0], travelDir);
        }
      } else if (eObj && mIdx > 0) {
        const prevObj = lookups.edgeMap.get(r.edgeIds[mIdx - 1]);
        if (prevObj) {
          const sharedIsFrom =
            eObj.fromNodeId === prevObj.fromNodeId || eObj.fromNodeId === prevObj.toNodeId;
          const travelDir: 1 | -1 = sharedIsFrom ? 1 : -1;
          dir = getCanonicalDirForEdgeStep(corridor, matching[0], travelDir);
        }
      }
    }
    if (dir === 0 && r.consistId) {
      const owner = state.consists.find((c) => c.id === r.consistId);
      const leg = owner?.activeRoute?.legs[owner.activeRoute.currentLegIndex];
      const st = leg?.steps.find((s) => s.edgeId === matching[0]);
      if (st) dir = getCanonicalDirForEdgeStep(corridor, st.edgeId, st.dir);
    }
    addOcc(ownerId, dir, 'locked_route');
  }

  return { corridorId: corridor.id, occupants, activeDirs, hasStationaryUnknown };
}

function countFreeRefugesBeyondNode(
  state: SimState,
  topology: CorridorTopology,
  startNodeId: string,
  forbiddenEdgeSet: Set<string>,
  consistLength: number,
  excludedEdgeIds: Set<string>,
  occupiedEdges: Set<string>,
  lockedEdges: Set<string>,
  maxHops = 5
): number {
  const lookups = buildMapLookups(state.map);
  const visitedNodes = new Set<string>([startNodeId]);
  const visitedEdges = new Set<string>(forbiddenEdgeSet);
  const queue: Array<{ nodeId: string; depth: number }> = [{ nodeId: startNodeId, depth: 0 }];
  let freeCount = 0;

  while (queue.length > 0 && freeCount < 2) {
    const { nodeId, depth } = queue.shift()!;
    if (depth >= maxHops) continue;
    const inc = lookups.nodeEdges.get(nodeId) ?? [];
    for (const e of inc) {
      if (visitedEdges.has(e.id)) continue;
      visitedEdges.add(e.id);
      const other = e.fromNodeId === nodeId ? e.toNodeId : e.fromNodeId;
      const otherNode = lookups.nodeMap.get(other);

      if (
        !excludedEdgeIds.has(e.id) &&
        !occupiedEdges.has(e.id) &&
        !lockedEdges.has(e.id) &&
        isSafeRefugeEdge(topology, e.id, consistLength)
      ) {
        freeCount += 1;
        if (freeCount >= 2) return freeCount;
      }

      if (otherNode && otherNode.kind !== 'buffer' && otherNode.kind !== 'portal' && !visitedNodes.has(other)) {
        visitedNodes.add(other);
        queue.push({ nodeId: other, depth: depth + 1 });
      }
    }
  }
  return freeCount;
}

export interface CorridorAccessResult {
  ok: boolean;
  conflictStepIdx?: number;
  reason?: string;
  conflict?: RouteConflictInfo;
}

/**
 * Chain-signal & direction-lock gate evaluated for a candidate route step sequence.
 * Enforces:
 * 1. Single active direction per bidirectional corridor (never head-on inside single track or loop)
 * 2. No-stop rule: never terminate a partial fallback inside a single-track bottleneck corridor
 * 3. Following capacity guard: a 2nd same-direction train may enter a bottleneck only if >= 1
 *    other free refuge track exists beyond the exit for it to clear into.
 */
export function checkCorridorAccessForSteps(
  state: SimState,
  consist: Consist,
  steps: RouteStep[],
  geos: Record<string, ConsistGeometrySnapshot>,
  topology: CorridorTopology,
  options: { isPartial: boolean; fullLegDestEdgeId: string }
): CorridorAccessResult {
  if (steps.length === 0) return { ok: true };
  const lookups = buildMapLookups(state.map);
  const consistLen = computeConsistLength(consist.vehicles);
  const ownEdges = new Set<string>(
    geos[consist.id]?.occupiedEdgeSpans
      .filter((sp) => sp.sMax - sp.sMin > 0.05)
      .map((sp) => sp.edgeId) ?? consist.chain.map((ce) => ce.edgeId)
  );

  const visitedCorridorIds = new Set<string>();
  const lastStep = steps[steps.length - 1];
  const lastStepEdge = lookups.edgeMap.get(lastStep.edgeId);
  const endsAtPortal = lastStepEdge
    ? lookups.nodeMap.get(lastStep.dir === 1 ? lastStepEdge.toNodeId : lastStepEdge.fromNodeId)?.kind === 'portal'
    : false;
  const activeTaskType = consist.tasks[0]?.type;

  // Gather occupied / locked edges lazily only if needed for following-capacity checks
  let occupiedEdgesCache: Set<string> | null = null;
  let lockedEdgesCache: Set<string> | null = null;
  const ensureOccSets = () => {
    if (!occupiedEdgesCache) {
      occupiedEdgesCache = new Set<string>();
      for (const [cid, snap] of Object.entries(geos)) {
        if (cid === consist.id) continue;
        for (const sp of snap.occupiedEdgeSpans) {
          if (sp.sMax - sp.sMin > 0.05) occupiedEdgesCache.add(sp.edgeId);
        }
      }
    }
    if (!lockedEdgesCache) {
      lockedEdgesCache = new Set<string>();
      for (const r of state.lockedRoutes) {
        if (r.consistId === consist.id) continue;
        const list = getRouteLockedEdgeIds(r);
        for (const eid of list) lockedEdgesCache.add(eid);
      }
    }
  };

  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const corId = topology.edgeToCorridorId[st.edgeId];
    if (!corId || visitedCorridorIds.has(corId)) continue;
    visitedCorridorIds.add(corId);

    const cor = topology.corridorById[corId];
    if (!cor || cor.kind === 'dead_end_spur') continue;

    // If consist is already physically inside this corridor, allow it to continue exiting!
    const alreadyInside = cor.edgeIds.some((eid) => ownEdges.has(eid));
    const corEdgeSet = new Set(cor.edgeIds);
    const travelCanonDir = getCanonicalDirForEdgeStep(cor, st.edgeId, st.dir);

    // Check Rule 2: Cannot terminate a partial fallback OR non-final switchback leg inside a single-track bottleneck
    const stopInsideCorridor = corEdgeSet.has(lastStep.edgeId);
    const activeRoute = consist.activeRoute;
    const isNonFinalLeg = Boolean(
      activeRoute && activeRoute.currentLegIndex < activeRoute.legs.length - 1
    );
    if (
      cor.kind === 'single_track_bottleneck' &&
      stopInsideCorridor &&
      !endsAtPortal &&
      (options.isPartial ||
        isNonFinalLeg ||
        (activeTaskType !== 'dispatch' && activeTaskType !== 'couple'))
    ) {
      return {
        ok: false,
        conflictStepIdx: i,
        reason: `单线走廊 ${cor.label} 内禁止停车等待，需一镜到底直达落脚股道`,
        conflict: {
          kind: 'corridor_conflict',
          edgeId: st.edgeId,
        },
      };
    }

    if (alreadyInside) continue;
    if (!cor.isBidirectional) continue;

    const live = getCorridorLiveState(state, cor, geos, consist.id);
    const oppDir: 1 | -1 = travelCanonDir === 1 ? -1 : 1;

    // Rule 1: Bidirectional Direction Lock (strictly block opposing or stationary-unknown)
    if (live.activeDirs.has(oppDir) || live.hasStationaryUnknown) {
      const blocker = live.occupants.find(
        (o) => o.canonicalDir === oppDir || o.canonicalDir === 0
      );
      const blockerConsistId =
        blocker && !blocker.consistId.startsWith('route:') ? blocker.consistId : undefined;
      const blockerName = blockerConsistId
        ? state.consists.find((c) => c.id === blockerConsistId)?.name ?? blockerConsistId
        : '对向列车';
      return {
        ok: false,
        conflictStepIdx: i,
        reason: `等待对向车出清走廊（${cor.label} 被 ${blockerName} 占用/锁闭）`,
        conflict: {
          kind: 'corridor_conflict',
          edgeId: st.edgeId,
          blockingConsistId: blockerConsistId,
        },
      };
    }

    // Rule 3: Same-direction following capacity protection inside single-track bottlenecks
    if (cor.kind === 'single_track_bottleneck' && live.activeDirs.has(travelCanonDir)) {
      const leader = live.occupants.find((o) => o.canonicalDir === travelCanonDir);
      const leaderConsistId =
        leader && !leader.consistId.startsWith('route:') ? leader.consistId : undefined;
      const leaderConsist = leaderConsistId
        ? state.consists.find((c) => c.id === leaderConsistId && !c.dispatched)
        : undefined;

      // Exiting toward the same portal or single-exit throat: wait for leader to clear
      const exitNodeId = travelCanonDir === 1 ? cor.endNodeIds[1] : cor.endNodeIds[0];
      const exitNode = lookups.nodeMap.get(exitNodeId);
      if (exitNode?.kind === 'portal') {
        return {
          ok: false,
          conflictStepIdx: i,
          reason: `等待前车出清单线出口走廊 ${cor.label}`,
          conflict: {
            kind: 'corridor_conflict',
            edgeId: st.edgeId,
            blockingConsistId: leaderConsistId,
          },
        };
      }

      // Entering yard across bottleneck: require >= 1 free refuge BEYOND exit excluding leader's target
      ensureOccSets();
      const excluded = new Set<string>();
      if (leaderConsist?.externalMission?.targetYardEdgeId) {
        excluded.add(leaderConsist.externalMission.targetYardEdgeId);
      }
      if (leaderConsist?.activeRoute) {
        const lLeg = leaderConsist.activeRoute.legs[leaderConsist.activeRoute.currentLegIndex];
        if (lLeg) excluded.add(lLeg.stopEdgeId);
      }
      const freeBeyond = countFreeRefugesBeyondNode(
        state,
        topology,
        exitNodeId,
        corEdgeSet,
        consistLen,
        excluded,
        occupiedEdgesCache!,
        lockedEdgesCache!
      );
      if (freeBeyond < 1) {
        return {
          ok: false,
          conflictStepIdx: i,
          reason: `等待前车出清单线走廊 ${cor.label}（前方落脚股道不足）`,
          conflict: {
            kind: 'corridor_conflict',
            edgeId: st.edgeId,
            blockingConsistId: leaderConsistId,
          },
        };
      }
    }
  }

  return { ok: true };
}

export interface PortalAdmissionResult {
  allowed: boolean;
  reason?: string;
  blockingConsistId?: string;
}

/**
 * Portal Admission Control: prevents spawning new external trains into a single-track
 * funnel that is already occupied/opposingly locked, or into a saturated yard with no free refuge.
 */
export function canAdmitExternalTrainAtPortal(
  state: SimState,
  notice: ExternalTrainNotice,
  geos?: Record<string, ConsistGeometrySnapshot>
): PortalAdmissionResult {
  const compiled = compileMapEdges(state.map);
  const topology = getCorridorTopology(state.map, compiled);
  const liveGeos =
    geos ??
    Object.fromEntries(
      state.consists
        .filter((c) => !c.dispatched)
        .map((c) => [c.id, evaluateConsistGeometry(c, compiled)])
    );
  const lookups = buildMapLookups(state.map);
  const portalNode = lookups.nodeMap.get(notice.entryPortalNodeId);
  if (!portalNode) {
    return { allowed: false, reason: '入口节点不存在' };
  }

  // 1. Check all single-track corridors inside the portal's inward funnel
  const funnelIds = topology.portalFunnelCorridorIds[notice.entryPortalNodeId] ?? [];
  const portalConnEdges = lookups.nodeEdges.get(notice.entryPortalNodeId) ?? [];
  const entryEdge = portalConnEdges[0];
  if (entryEdge) {
    const entryDir = getNodeEdgeDir(entryEdge, notice.entryPortalNodeId);
    // A partially locked outbound train can be committed to the same
    // bidirectional throat before its last block appears in lockedRoutes.
    if ((portalNode.portalConfig?.role ?? 'bidirectional') === 'bidirectional') {
      const opposing = state.consists.find((c) => {
        if (c.dispatched || c.derailed || !c.activeRoute || c.pbs?.reason === 'yield_for_priority') return false;
        const task = c.tasks[0];
        if (task?.type !== 'dispatch' || task.portalNodeId !== notice.entryPortalNodeId) return false;
        const leg = c.activeRoute.legs[c.activeRoute.currentLegIndex];
        return leg?.steps.some((s) => s.edgeId === entryEdge.id && s.dir !== entryDir);
      });
      if (opposing) {
        return {
          allowed: false, blockingConsistId: opposing.id,
          reason: `单线入口已有对向列车 ${opposing.name} 计划出站，站外待进`,
        };
      }
    }
    for (const cId of funnelIds) {
      const cor = topology.corridorById[cId];
      if (!cor) continue;
      const live = getCorridorLiveState(state, cor, liveGeos);
      if (live.occupants.length === 0) continue;

      if (cor.kind === 'single_track_bottleneck') {
        const firstOcc = live.occupants[0];
        const bId = firstOcc.consistId.startsWith('route:') ? undefined : firstOcc.consistId;
        const bName = bId
          ? state.consists.find((c) => c.id === bId)?.name ?? bId
          : '在途列车';
        return {
          allowed: false,
          reason: `单线入口走廊 ${cor.label} 被 ${bName} 占用/锁闭，站外待进`,
          blockingConsistId: bId,
        };
      }

      // One-way portal stem: only block if the very entry edge itself is occupied or locked
      if (cor.edgeIds.includes(entryEdge.id)) {
        const entryOccupied = state.consists.some(
          (c) =>
            !c.dispatched &&
            (c.portalExit?.portalNodeId === notice.entryPortalNodeId ||
              c.chain.some((ce) => ce.edgeId === entryEdge.id))
        );
        const entryLocked = state.lockedRoutes.some((r) => {
          const locked = r.sectionStates
            ? r.edgeIds.filter((eid) => r.sectionStates![eid] !== 'cleared')
            : r.edgeIds;
          return locked.includes(entryEdge.id);
        });
        if (entryOccupied || entryLocked) {
          return {
            allowed: false,
            reason: `入口闭塞段 ${getEdgeCode(state.map, entryEdge.id)} 占用中，站外待进`,
          };
        }
      }
    }
  }

  // Physical entry checks precede the final transactional gate. Count
  // eligible net lengths, including the actual coupler gaps in the consist.
  if (notice.kind !== 'outbound_pickup') {
    const net = getRailNetwork(state.map);
    const drop = notice.kind === 'inbound_dropoff';
    const pool = net.pools.get(drop ? receivingPool : passagePool);
    const stock = getRollingStockPreset(state);
    let length = stock.mainlineLoco.length;
    if (drop) {
      length = freightFormationLength(state, notice.carSpecs ?? []);
    } else if (notice.isPassenger) {
      length = computeConsistLength(passengerFormation(state, notice.trip?.route.serviceClass));
    } else {
      length += 2 * stock.freightByCargo.general.length + stock.freightByCargo.coal.length + 3 * COUPLER_GAP;
    }
    const view = state.dispatch && resourceView(net.graph, state.dispatch);
    if (pool && !pool.berths.some((b) => b.usableLengthM >= length && !view?.berth('', b.berthId).length)) {
      return { allowed: false, reason: drop ? '站内到发线不足，站外待进' : '站内通过能力饱和，站外待进' };
    }
  }
  return { allowed: true };
}

function collectDynamicObstacles(
  state: SimState,
  consist: Consist,
  geos: Record<string, ConsistGeometrySnapshot>,
  compiled: Record<string, CompiledEdge>,
  topology: CorridorTopology
): EdgeSpan[] {
  const obstacles: EdgeSpan[] = [];
  const coupleTargetId =
    consist.tasks[0]?.type === 'couple' ? consist.tasks[0].targetConsistId : null;

  // 1. Physical occupancy of all other consists
  for (const other of state.consists) {
    if (other.dispatched || other.id === consist.id || other.id === coupleTargetId) continue;
    const snap = geos[other.id];
    if (snap) obstacles.push(...snap.occupiedEdgeSpans);
  }

  // 2. Un-cleared locked route spans belonging to other consists
  for (const r of state.lockedRoutes) {
    if (r.consistId === consist.id) continue;
    const locked = getRouteLockedEdgeIds(r);
    for (const eid of locked) {
      const comp = compiled[eid];
      if (comp) {
        obstacles.push({ edgeId: eid, sMin: 0, sMax: comp.length });
      }
    }
  }

  // 3. Entire bidirectional corridors currently occupied/locked in the OTHER direction (or bottleneck-busy)
  const ownEdges = new Set(consist.chain.map((ce) => ce.edgeId));
  for (const cor of topology.corridors) {
    if (!cor.isBidirectional) continue;
    if (cor.edgeIds.some((eid) => ownEdges.has(eid))) continue;
    const live = getCorridorLiveState(state, cor, geos, consist.id);
    if (live.occupants.length > 0 && (cor.kind === 'passing_loop' || live.hasStationaryUnknown)) {
      for (const eid of cor.edgeIds) {
        const comp = compiled[eid];
        if (comp) obstacles.push({ edgeId: eid, sMin: 0, sMax: comp.length });
      }
    }
  }

  return obstacles;
}

function routesShareSameEdgeSeq(
  a: Consist['activeRoute'],
  b: Consist['activeRoute']
): boolean {
  if (!a || !b) return false;
  const la = a.legs[a.currentLegIndex];
  const lb = b.legs[0];
  if (!la || !lb) return false;
  if (la.steps.length !== lb.steps.length) return false;
  return la.steps.every((s, idx) => s.edgeId === lb.steps[idx].edgeId && s.dir === lb.steps[idx].dir);
}

/**
 * Dynamic passing/receiving track rerouting for stalled external trains.
 * Switches cleanly onto an unblocked parallel mainline/passing/yard track when available.
 */
export function tryDynamicBypassReroute(
  state: SimState,
  consist: Consist,
  geos: Record<string, ConsistGeometrySnapshot>,
  options?: {
    force?: boolean;
    cancelLocks?: (state: SimState, consistId: string) => void;
    logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  }
): { ok: boolean; reason: string } {
  const mission = consist.externalMission;
  if (!mission || consist.dispatched || consist.derailed) {
    return { ok: false, reason: '仅支持在途正常运行的外部干线列车' };
  }
  if (mission.platformStop && mission.phase !== 'departing') {
    return { ok: false, reason: '站停客车须先完成指定站台的上下客作业' };
  }

  const compiled = compileMapEdges(state.map);
  const topology = getCorridorTopology(state.map, compiled);
  const dynamicObstacles = collectDynamicObstacles(state, consist, geos, compiled, topology);

  // Refuse to cancel locks if train is physically straddling an active switch/crossing
  const myGeo = geos[consist.id];
  const onNode = myGeo ? myGeo.occupiedNodeIds.length > 0 : false;
  const safeCancel = () => {
    if (!onNode) options?.cancelLocks?.(state, consist.id);
  };

  if (mission.kind === 'through_pass' || mission.phase === 'departing') {
    const newRoute = planDispatchRoute(
      state.map,
      compiled,
      consist,
      mission.exitPortalNodeId,
      dynamicObstacles
    );
    if (!newRoute) {
      return { ok: false, reason: '暂无畅通的平行避让路径' };
    }
    if (!options?.force && routesShareSameEdgeSeq(consist.activeRoute, newRoute)) {
      return { ok: false, reason: '当前路径已是最优可用线路' };
    }
    safeCancel();
    consist.activeRoute = newRoute;
    consist.waitReason = undefined;
    consist.arsBlockReason = undefined;
    consist.arsConflict = undefined;
    consist.routeWaitSec = 0;
    consist.lastDynamicRerouteAtSec = state.simTimeSec;
    const stepSummary = newRoute.legs[0].steps
      .slice(0, 4)
      .map((s) => getEdgeCode(state.map, s.edgeId))
      .join('→');
    const msg = `${consist.name} 动态择空改道：经 [${stepSummary}…]`;
    options?.logFn?.('info', msg);
    return { ok: true, reason: msg };
  }

  if (mission.kind === 'inbound_dropoff' && mission.phase === 'entering_yard') {
    const reqLen = computeConsistLength(consist.vehicles) + 6;
    const occEdges = new Set<string>();
    for (const [cid, snap] of Object.entries(geos)) {
      if (cid === consist.id) continue;
      for (const sp of snap.occupiedEdgeSpans) {
        if (sp.sMax - sp.sMin > 0.05) occEdges.add(sp.edgeId);
      }
    }
    const lockEdges = new Set<string>();
    for (const r of state.lockedRoutes) {
      if (r.consistId === consist.id) continue;
      const list = getRouteLockedEdgeIds(r);
      for (const eid of list) lockEdges.add(eid);
    }

    const candidates = state.map.edges
      .filter(
        (e) =>
          e.trackType === 'yard' &&
          !isDeadEndTrack(state.map, e.id) &&
          !occEdges.has(e.id) &&
          !lockEdges.has(e.id) &&
          (topology.edgeInfo[e.id]?.usableLengthM ?? 0) >= reqLen
      )
      .sort((a, b) => {
        // Try alternate tracks ahead of current stuck target
        const aCur = a.id === mission.targetYardEdgeId ? 1 : 0;
        const bCur = b.id === mission.targetYardEdgeId ? 1 : 0;
        if (aCur !== bCur) return aCur - bCur;
        return (
          (topology.edgeInfo[b.id]?.usableLengthM ?? 0) -
          (topology.edgeInfo[a.id]?.usableLengthM ?? 0)
        );
      });

    for (const cand of candidates) {
      const r = planMoveRoute(
        state.map,
        compiled,
        consist,
        cand.id,
        undefined,
        'move',
        dynamicObstacles
      );
      if (!r) continue;
      if (
        !options?.force &&
        cand.id === mission.targetYardEdgeId &&
        routesShareSameEdgeSeq(consist.activeRoute, r)
      ) {
        continue;
      }
      safeCancel();
      const notice = state.externalTrains.find((n) => n.consistId === consist.id);
      mission.targetYardEdgeId = cand.id;
      if (notice) notice.targetYardEdgeId = cand.id;
      const code = getEdgeCode(state.map, cand.id);
      if (consist.tasks[0]?.type === 'move') {
        consist.tasks[0].targetEdgeId = cand.id;
        consist.tasks[0].targetS = undefined;
        consist.tasks[0].label = `改道进站甩车至 [${code}]`;
      }
      consist.activeRoute = r;
      consist.waitReason = undefined;
      consist.arsBlockReason = undefined;
      consist.arsConflict = undefined;
      consist.routeWaitSec = 0;
      consist.lastDynamicRerouteAtSec = state.simTimeSec;
      const msg = `${consist.name} 动态择空改派至空闲到发线 [${code}]`;
      options?.logFn?.('info', msg);
      return { ok: true, reason: msg };
    }
    return { ok: false, reason: '暂无空闲且可达的替代到发线' };
  }

  return { ok: false, reason: '当前阶段不支持自动避让改道' };
}

/**
 * Builds the live directed Wait-For Graph (A -> B means consist A is blocked by consist B)
 * and extracts all strongly connected deadlock cycles of length >= 2 using Tarjan SCC.
 * Strictly returns [] for acyclic waiting chains (A -> B -> C).
 */
export function detectDeadlockCycles(
  state: SimState,
  geos?: Record<string, ConsistGeometrySnapshot>
): DeadlockCycle[] {
  const compiled = compileMapEdges(state.map);
  const topology = getCorridorTopology(state.map, compiled);
  const liveGeos =
    geos ??
    Object.fromEntries(
      state.consists
        .filter((c) => !c.dispatched)
        .map((c) => [c.id, evaluateConsistGeometry(c, compiled)])
    );
  const active = state.consists.filter((c) => !c.dispatched && !c.derailed);
  const activeMap = new Map(active.map((c) => [c.id, c]));
  const lookups = buildMapLookups(state.map);
  const fouledMap = getFouledNodeMap(state, liveGeos, compiled);

  // Map edge -> locking consistId & occupying consistIds
  const edgeLockOwner = new Map<string, Set<string>>();
  for (const r of state.lockedRoutes) {
    if (!r.consistId || !activeMap.has(r.consistId)) continue;
    const locked = getRouteLockedEdgeIds(r);
    for (const eid of locked) {
      let s = edgeLockOwner.get(eid);
      if (!s) {
        s = new Set();
        edgeLockOwner.set(eid, s);
      }
      s.add(r.consistId);
    }
  }
  const edgeOccupiers = new Map<string, Set<string>>();
  for (const c of active) {
    const snap = liveGeos[c.id];
    if (!snap) continue;
    for (const sp of snap.occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin <= 0.05) continue;
      let s = edgeOccupiers.get(sp.edgeId);
      if (!s) {
        s = new Set();
        edgeOccupiers.set(sp.edgeId, s);
      }
      s.add(c.id);
    }
  }

  // Build adjacency list: A -> Set<B>
  const waitAdj = new Map<string, Set<string>>();
  const waitEdgesInfo = new Map<string, string>(); // "A|B" -> edgeId
  const addWait = (fromId: string, toId: string, edgeId?: string) => {
    if (!fromId || !toId || fromId === toId) return;
    if (!activeMap.has(fromId) || !activeMap.has(toId)) return;
    let s = waitAdj.get(fromId);
    if (!s) {
      s = new Set();
      waitAdj.set(fromId, s);
    }
    s.add(toId);
    if (edgeId && !waitEdgesInfo.has(`${fromId}|${toId}`)) {
      waitEdgesInfo.set(`${fromId}|${toId}`, edgeId);
    }
  };

  for (const c of active) {
    for (const wait of c.pbs?.waits ?? []) {
      const edgeId = wait.resource.startsWith('edge/') ? wait.resource.slice(5) : undefined;
      addWait(c.id, wait.holder, edgeId);
    }
    const isBlocked =
      c.aiState === 'waiting_signal' ||
      c.aiState === 'waiting_switch' ||
      c.aiState === 'waiting_obstacle' ||
      Boolean(c.arsConflict?.blockingConsistId);

    if (!isBlocked) continue;

    // Source 1: explicit ARS conflict blocker
    if (c.arsConflict?.blockingConsistId) {
      addWait(c.id, c.arsConflict.blockingConsistId, c.arsConflict.edgeId);
    }

    // Source 2–4: inspect upcoming route steps
    const leg = c.activeRoute?.legs[c.activeRoute.currentLegIndex];
    if (!leg || leg.steps.length === 0) continue;

    const myGeo = liveGeos[c.id];
    const leadEdgeId =
      leg.directionMode === 'forward' ? c.chain[0]?.edgeId : myGeo?.tailEdgeId ?? c.chain[0]?.edgeId;
    let startIdx = leg.steps.findIndex((st) => st.edgeId === leadEdgeId);
    if (startIdx < 0) startIdx = 0;

    // Check first blocked edge / node / corridor along remaining route
    for (let i = startIdx; i < Math.min(leg.steps.length, startIdx + 8); i++) {
      const st = leg.steps[i];
      if (i > startIdx) {
        // Node fouling/occupancy
        const prev = leg.steps[i - 1];
        const prevEdge = lookups.edgeMap.get(prev.edgeId);
        if (prevEdge) {
          const viaNodeId = prev.dir === 1 ? prevEdge.toNodeId : prevEdge.fromNodeId;
          const fInfo = fouledMap.get(viaNodeId);
          if (fInfo) {
            for (const otherId of fInfo.foulingConsistIds) {
              if (otherId !== c.id) addWait(c.id, otherId, st.edgeId);
            }
          }
        }
        // Locked edge owner
        const lockers = edgeLockOwner.get(st.edgeId);
        if (lockers) {
          for (const lid of lockers) {
            if (lid !== c.id) addWait(c.id, lid, st.edgeId);
          }
        }
        // Physical occupier
        const occs = edgeOccupiers.get(st.edgeId);
        if (occs) {
          for (const oid of occs) {
            if (oid !== c.id) addWait(c.id, oid, st.edgeId);
          }
        }
      }
      // Corridor direction / bottleneck blocker
      const corId = topology.edgeToCorridorId[st.edgeId];
      if (corId) {
        const cor = topology.corridorById[corId];
        if (cor?.isBidirectional) {
          const live = getCorridorLiveState(state, cor, liveGeos, c.id);
          const travelCanon = getCanonicalDirForEdgeStep(cor, st.edgeId, st.dir);
          const oppDir: 1 | -1 = travelCanon === 1 ? -1 : 1;
          for (const occ of live.occupants) {
            if (occ.consistId.startsWith('route:')) continue;
            if (occ.canonicalDir === oppDir || occ.canonicalDir === 0) {
              addWait(c.id, occ.consistId, st.edgeId);
            }
          }
        }
      }
      // Stop expanding once we found at least one concrete downstream wait edge
      if (waitAdj.get(c.id)?.size && i > startIdx) break;
    }
  }

  // Tarjan SCC algorithm to find all strongly connected components of size >= 2
  const snapshot = [...waitAdj].flatMap(([waiter, holders]) => [...holders].map((holder) => ({
    waiter, holder, resource: waitEdgesInfo.get(waiter + '|' + holder) ?? '',
  })));
  const cycles: DeadlockCycle[] = [];
  for (const group of detectDeadlocks(snapshot).cycles) {
    const scc = group.agents;
    const ordered = scc;
    const edgeSet = new Set(group.waits.map((w) => w.resource).filter(Boolean));
    const canonicalId = [...scc].sort().join('~');
    const names = ordered.map((id) => activeMap.get(id)?.name ?? id);
    cycles.push({
      id: canonicalId,
      consistIds: ordered,
      edgeIds: [...edgeSet],
      detectedAtSec: state.simTimeSec,
      durationSec: 0,
      summary: `${names.join(' → ')} → ${names[0]}`,
    });
  }

  return cycles;
}

// Re-export helper for external tests & callers inspecting legal next steps
export { getLegalNextEdges };
