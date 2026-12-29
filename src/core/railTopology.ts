import { analyzePoolTopology, buildSegmentGraph, findPath } from './dispatch';
import type { DirectedPortGraph, PortEdge, PortNode, PoolTarget, PathPlan } from './dispatch';
import { createMapCache } from './mapCache';
import { compileMapEdges } from './geometry';
import { getCorridorTopology } from './corridorControl';
import { buildMapLookups, getEdgeEffectiveSpeedLimitMps, isDeadEndTrack, isPassengerPlatform, listPortalConnections } from './topology';
import { nodeRoutes } from './trackwork';
import type { YardMapData } from './types';

export const portalPool = (id: string) => 'portal/' + id;
export const foulGroup = (id: string) => 'node/' + id;
export const sharedGroup = (id: string) => 'clearance/' + id;
export const passagePool = 'through';
export const receivingPool = 'receiving';

function compile(map: YardMapData) {
  const compiled = compileMapEdges(map);
  const topo = getCorridorTopology(map, compiled);
  const nodes: PortNode[] = map.nodes.map((n) => ({
    id: n.id, position: [n.pos.x, n.pos.y],
    decisionPoint: n.kind === 'switch' || n.kind === 'crossing',
    routes: n.kind === 'crossing' || n.kind === 'switch' ? nodeRoutes(n).map((r) => ({
      id: r.id, fromEdgeId: r.edgePair[0], toEdgeId: r.edgePair[1],
      passive: n.kind === 'crossing', conflictGroupIds: [foulGroup(n.id)],
      switchCostSec: n.switchConfig?.throwDurationSec ?? 0.4,
      speedMps: r.maxSpeedKmh ? r.maxSpeedKmh / 3.6 : undefined,
      turnPenaltySec: Math.max(0, r.curveResistanceFactor - 1),
    })) : undefined,
  }));
  const ports = listPortalConnections(map);
  const { nodeMap } = buildMapLookups(map);
  const boundary = new Map(ports.map((p) => [p.edgeId, p]));
  const edges: PortEdge[] = [];
  for (const e of map.edges) {
    const info = topo.edgeInfo[e.id];
    const cor = info.corridorId ? topo.corridorById[info.corridorId] : undefined;
    const sign = cor?.edgeDirs[cor.edgeIds.indexOf(e.id)] ?? 1;
    const portal = boundary.get(e.id);
    // Boundary permissions apply at the portal. The inner block may
    // still be used for a protected change of direction before that limit.
    const direction = e.travelDirection ?? (portal && portal.role !== 'bidirectional'
      ? portal.role === 'inbound' ? portal.inwardDir : portal.outwardDir : 'both');
    const base: PortEdge = {
      id: e.id, from: e.fromNodeId, to: e.toNodeId, direction,
      lengthM: info.lengthM, speedMps: getEdgeEffectiveSpeedLimitMps(e, compiled[e.id]),
      conflictGroupIds: e.clearanceGroupId ? [sharedGroup(e.clearanceGroupId)] : [],
    };
    const dead = isDeadEndTrack(map, e.id);
    const roles: string[] = [];
    const industrial = e.trackType === 'industry' || e.trackType === 'platform' && !!e.platformCargoTypes?.length;
    const passenger = isPassengerPlatform(e);
    const terminalSpur = cor?.kind === 'dead_end_spur' && dead &&
      (nodeMap.get(e.fromNodeId)?.kind === 'buffer' || nodeMap.get(e.toNodeId)?.kind === 'buffer');
    const transit = portal || e.clearanceGroupId || cor?.kind === 'single_track_bottleneck' ||
      e.trackType === 'lead' && !terminalSpur;
    if (!transit && info.usableLengthM > 0) {
      if (passenger) roles.push('passenger_platform');
      if (industrial) roles.push('industrial_spot');
      if (e.trackType === 'yard' || e.trackType === 'siding') roles.push('classification');
      if (!dead && !info.isNoStopZone && !industrial && cor?.kind !== 'portal_stem' &&
          (e.trackType === 'mainline' || e.trackType === 'yard' && !passenger)) roles.push('arrival_departure');
      if (e.trackType === 'headshunt' || e.trackType === 'runaround' || e.allowSwitchback || terminalSpur ||
          e.trackType === 'mainline' && !roles.length) roles.push('headshunt');
    }
    if (roles.length) {
      const poolId = roles.includes('arrival_departure')
        ? e.trackType === 'mainline' ? passagePool : receivingPool
        : roles[0];
      const sMax = info.lengthM - info.marginTo;
      edges.push({ ...base, berths: [{
        berthId: e.id, poolId, roles, sMin: info.marginFrom, sMax,
        usableLengthM: sMax - info.marginFrom, isDeadEnd: dead,
        conflictGroupIds: cor?.kind === 'passing_loop' && poolId === passagePool
          ? ['passing/' + cor.id] : [],
      }] });
    } else {
      edges.push({ ...base, kind: cor ? 'transit' : 'throat', corridorId: cor?.id,
        corridorDirection: sign, bottleneck: cor?.kind === 'single_track_bottleneck' ||
          !!portal && portal.role === 'bidirectional' });
    }
  }
  // The physical boundary edge is still a zero-capacity resource. The
  // virtual successor represents acceptance beyond the simulated network.
  for (const p of ports) {
    const id = portalPool(p.nodeId);
    nodes.push({ id });
    edges.push({ id, from: p.nodeId, to: id, direction: 1,
      lengthM: 2048, speedMps: 25, kind: 'holding',
      berths: [{ berthId: id, poolId: id, sink: true, roles: ['portal_staging'] }] });
  }
  const graph: DirectedPortGraph = { nodes, edges };
  const segments = buildSegmentGraph(graph);
  const topology = analyzePoolTopology(graph);
  return { graph, segments, ...topology, boundary, exits: new Map<string, Map<string, PathPlan>>() };
}

export type RailNetwork = ReturnType<typeof compile>;
const networks = createMapCache<RailNetwork>();

export function getRailNetwork(map: YardMapData): RailNetwork {
  let network = networks.get(map);
  if (!network) {
    network = compile(map);
    networks.set(map, network);
  }
  return network;
}

export function portalTarget(id: string, length: number): PoolTarget {
  return { poolId: portalPool(id), role: 'portal_staging', minRequiredLengthM: length, stopS: 0 };
}

// Cache only topology-dependent continuations. Every actual exit grant
// rechecks occupancy. Prefer the final block on each parallel passing line.
export function throughExits(map: YardMapData, portalId: string) {
  const net = getRailNetwork(map);
  const known = net.exits.get(portalId);
  if (known) return known;
  const result = new Map<string, PathPlan>();
  const topo = getCorridorTopology(map);
  const candidates = net.pools.get(passagePool)?.berths ?? [];
  const hasLoops = candidates.some((b) => topo.edgeInfo[b.edgeId].corridorId);
  for (const b of candidates) {
    const cor = topo.edgeInfo[b.edgeId].corridorId;
    if (hasLoops && !cor) continue;
    const edge = net.segments.edges.get(b.edgeId)!;
    for (const dir of b.entryDirections) {
      const nodeId = dir === 1 ? edge.to : edge.from;
      const plan = findPath(net.graph, {
        start: { nodeId, incomingEdgeId: b.edgeId }, target: portalTarget(portalId, 0),
      });
      if (!plan || cor && plan.sections.some((s) => topo.edgeInfo[s.edgeId]?.corridorId === cor)) continue;
      result.set(b.edgeId + '/' + dir, plan);
    }
  }
  net.exits.set(portalId, result);
  return result;
}
