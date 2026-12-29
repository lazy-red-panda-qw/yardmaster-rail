import {
  CompiledEdge,
  ConsistGeometrySnapshot,
  LockedRoute,
  SignalDef,
  SimState,
  SwitchRuntimeState,
  RoutePosition,
  TrackEdge,
  TrackNode,
  TrackType,
  Vec2,
  YardMapData,
} from './types';
import { activeIndex, nodeRoutes, pairedEdge, routePosition, transitionRoute, TURNOUT_STANDARDS } from './trackwork';
import { compileMapEdges, sampleEdge } from './geometry';
import { createMapCache } from './mapCache';
import { catalogFor, getRollingStockPreset, savedVehicleRules } from './rollingStock';

export interface NextEdgeOption {
  edgeId: string;
  dir: 1 | -1; // travel direction when entering the next edge
  viaNodeId: string;
  isSwitch: boolean;
  routeIndex?: number;
}

export function getNodeEdgeDir(edge: TrackEdge, nodeId: string): 1 | -1 {
  if (edge.fromNodeId === nodeId) return 1;
  if (edge.toNodeId === nodeId) return -1;
  throw new Error(`Edge ${edge.id} is not connected to node ${nodeId}`);
}

export function getExitNodeId(edge: TrackEdge, dir: 1 | -1): string {
  return dir === 1 ? edge.toNodeId : edge.fromNodeId;
}

export function getEntryNodeId(edge: TrackEdge, dir: 1 | -1): string {
  return dir === 1 ? edge.fromNodeId : edge.toNodeId;
}

interface MapLookups {
  nodeMap: Map<string, TrackNode>;
  edgeMap: Map<string, TrackEdge>;
  nodeEdges: Map<string, TrackEdge[]>;
  signalMap: Map<string, SignalDef>;
  signalsByEdgeDir: Map<string, SignalDef[]>;
}
const mapLookupsCache = createMapCache<MapLookups>();

export function buildMapLookups(map: YardMapData): MapLookups {
  const cached = mapLookupsCache.get(map);
  if (cached) return cached;

  const nodeMap = new Map<string, TrackNode>();
  const edgeMap = new Map<string, TrackEdge>();
  const nodeEdges = new Map<string, TrackEdge[]>();
  const signalsByEdgeDir = new Map<string, SignalDef[]>();
  const signalMap = new Map<string, SignalDef>();

  for (const n of map.nodes) {
    nodeMap.set(n.id, n);
    nodeEdges.set(n.id, []);
  }
  for (const e of map.edges) {
    edgeMap.set(e.id, e);
    nodeEdges.get(e.fromNodeId)?.push(e);
    nodeEdges.get(e.toNodeId)?.push(e);
  }
  for (const s of map.signals) {
    signalMap.set(s.id, s);
    const key = `${s.edgeId}|${s.direction}`;
    let list = signalsByEdgeDir.get(key);
    if (!list) {
      list = [];
      signalsByEdgeDir.set(key, list);
    }
    list.push(s);
  }
  for (const [key, list] of signalsByEdgeDir.entries()) {
    const isForward = key.endsWith('|1');
    list.sort((a, b) => (isForward ? a.s - b.s : b.s - a.s));
  }
  const result = { nodeMap, edgeMap, nodeEdges, signalMap, signalsByEdgeDir };
  mapLookupsCache.set(map, result);
  return result;
}

export interface PortalConnection {
  nodeId: string;
  node: TrackNode;
  edgeId: string;
  edge: TrackEdge;
  inwardDir: 1 | -1; // travel direction from portal INTO the yard
  outwardDir: 1 | -1; // travel direction from yard OUT to the portal
  label: string;
  direction: 'west' | 'east';
  role: 'inbound' | 'outbound' | 'bidirectional';
}

/**
 * Dynamically resolves any `kind === 'portal'` node to its connected throat edge,
 * inward/outward directions, display label, and traffic role (supports single & double-track maps).
 */
export function resolvePortalConnection(
  map: YardMapData,
  portalNodeId: string,
  lookups?: ReturnType<typeof buildMapLookups>
): PortalConnection | null {
  const lk = lookups ?? buildMapLookups(map);
  const node = lk.nodeMap.get(portalNodeId);
  if (!node || node.kind !== 'portal') return null;
  const connected = lk.nodeEdges.get(portalNodeId);
  if (!connected || connected.length === 0) return null;
  const edge = connected[0];
  const inwardDir = getNodeEdgeDir(edge, portalNodeId);
  const outwardDir: 1 | -1 = inwardDir === 1 ? -1 : 1;
  const role = node.portalConfig?.role ?? 'bidirectional';
  const direction = node.portalConfig?.direction ?? (node.pos.x <= 0 ? 'west' : 'east');
  const label = node.portalConfig?.label ?? node.name ?? node.id;
  return {
    nodeId: node.id,
    node,
    edgeId: edge.id,
    edge,
    inwardDir,
    outwardDir,
    label,
    direction,
    role,
  };
}

export function listPortalConnections(map: YardMapData): PortalConnection[] {
  const lk = buildMapLookups(map);
  const out: PortalConnection[] = [];
  for (const n of map.nodes) {
    if (n.kind !== 'portal') continue;
    const conn = resolvePortalConnection(map, n.id, lk);
    if (conn) out.push(conn);
  }
  return out;
}

/**
 * Picks a compatible (entry, exit) portal pair for any map (respecting `role` and preferring opposite sides).
 */
export function pickPortalPair(
  map: YardMapData,
  seedIndex: number = 0
): { entryPortalNodeId: string; exitPortalNodeId: string } {
  const all = listPortalConnections(map);
  if (all.length === 0) {
    return { entryPortalNodeId: '', exitPortalNodeId: '' };
  }
  const inbound = all.filter((p) => p.role !== 'outbound');
  const outbound = all.filter((p) => p.role !== 'inbound');
  const inList = inbound.length > 0 ? inbound : all;
  const outList = outbound.length > 0 ? outbound : all;

  const entry = inList[Math.abs(seedIndex) % inList.length];
  // Prefer an outbound portal on the opposite side (different direction)
  const opposite = outList.filter(
    (p) => p.nodeId !== entry.nodeId && p.direction !== entry.direction
  );
  const diff = outList.filter((p) => p.nodeId !== entry.nodeId);
  const exit =
    opposite[Math.abs(seedIndex) % opposite.length] ??
    diff[Math.abs(seedIndex) % diff.length] ??
    outList[0] ??
    entry;
  return { entryPortalNodeId: entry.nodeId, exitPortalNodeId: exit.nodeId };
}

export function isPassengerPlatform(edge?: TrackEdge): boolean {
  return !!edge && (!!edge.passengerPlatform || edge.trackType === 'platform' && !edge.platformCargoTypes?.length);
}

export function isYardDeliveryEdge(map: YardMapData, edgeId: string): boolean {
  const edge = map.edges.find((e) => e.id === edgeId);
  return edge?.trackType === 'yard' && !isPassengerPlatform(edge);
}

export function isPlatformEdge(map: YardMapData, edgeId: string): boolean {
  const edge = map.edges.find((e) => e.id === edgeId);
  return edge?.trackType === 'platform';
}

// ===========================================================================
// Phase 4.2a: Generic Dead-End Track Detection (zero map hardcoding)
// ===========================================================================

const deadEndEdgeCache = createMapCache<Set<string>>();

/**
 * Computes and caches the set of all edges belonging to a single-end dead-end stub
 * (walking outward across any degree-2 junction chain until hitting a non-junction or deg !== 2 node).
 * Any edge where either end terminates at a non-portal `degree === 1` node (e.g. buffer stop) is marked dead-end.
 */
export function getDeadEndEdgeSet(
  map: YardMapData,
  lookups?: ReturnType<typeof buildMapLookups>
): Set<string> {
  if (!lookups) {
    const cached = deadEndEdgeCache.get(map);
    if (cached) return cached;
  }

  const lk = lookups ?? buildMapLookups(map);
  const deadEndSet = new Set<string>();

  const endHitsDeadEnd = (startEdgeId: string, startNodeId: string): boolean => {
    let prevEdgeId = startEdgeId;
    let curNodeId = startNodeId;
    const visitedNodes = new Set<string>();

    while (true) {
      if (visitedNodes.has(curNodeId)) return false;
      visitedNodes.add(curNodeId);

      const node = lk.nodeMap.get(curNodeId);
      if (!node) return false;
      const inc = lk.nodeEdges.get(curNodeId) ?? [];
      if (inc.length === 1) {
        return node.kind !== 'portal';
      }
      if (inc.length !== 2 || node.kind !== 'junction') {
        return false;
      }
      const nextEdge = inc.find((e) => e.id !== prevEdgeId);
      if (!nextEdge) return false;
      prevEdgeId = nextEdge.id;
      curNodeId = nextEdge.fromNodeId === curNodeId ? nextEdge.toNodeId : nextEdge.fromNodeId;
    }
  };

  for (const e of map.edges) {
    if (endHitsDeadEnd(e.id, e.fromNodeId) || endHitsDeadEnd(e.id, e.toNodeId)) {
      deadEndSet.add(e.id);
    }
  }

  if (!lookups) {
    deadEndEdgeCache.set(map, deadEndSet);
  }
  return deadEndSet;
}

export function isDeadEndTrack(
  map: YardMapData,
  edgeId: string,
  lookups?: ReturnType<typeof buildMapLookups>
): boolean {
  return getDeadEndEdgeSet(map, lookups).has(edgeId);
}

// ===========================================================================
// Phase 4.2a: Tiered Line Speed Limits & Automatic Curve Radius Speed Limits
// ===========================================================================

export function getDefaultTrackSpeedKmh(trackType: TrackType): number {
  switch (trackType) {
    case 'mainline':
      return 120;
    case 'lead':
      return 35;
    case 'yard':
    case 'platform':
    case 'headshunt':
    case 'runaround':
      return 30;
    case 'siding':
    case 'industry':
      return 20;
  }
}

export function getEdgeBaseSpeedLimitKmh(edge: TrackEdge): number {
  if (typeof edge.maxSpeedKmh === 'number' && edge.maxSpeedKmh > 0) {
    return edge.maxSpeedKmh;
  }
  return getDefaultTrackSpeedKmh(edge.trackType);
}

export function getEdgeBaseSpeedLimitMps(edge: TrackEdge): number {
  return getEdgeBaseSpeedLimitKmh(edge) / 3.6;
}

const curveSpeedCache = new WeakMap<
  CompiledEdge,
  { minRadiusM: number; curveSpeedMps: number }
>();

/**
 * Shared pure helper returning still-locked (un-cleared) edge IDs on a LockedRoute.
 * Placed in topology.ts so both interlocking.ts and corridorControl.ts reuse one source of truth
 * with zero circular dependencies.
 */
export function getRouteLockedEdgeIds(route: LockedRoute): string[] {
  if (!route.sectionStates) return route.edgeIds;
  return route.edgeIds.filter((eid) => route.sectionStates![eid] !== 'cleared');
}

function computeCurveStats(comp: CompiledEdge): {
  minRadiusM: number;
  curveSpeedMps: number;
} {
  const cached = curveSpeedCache.get(comp);
  if (cached) return cached;

  const len = comp.length;
  if (len <= 0 || comp.samples.length <= 2) {
    const straight = { minRadiusM: Infinity, curveSpeedMps: Infinity };
    curveSpeedCache.set(comp, straight);
    return straight;
  }
  // Bogie-scale 18m half-chord window filters discrete OSM vertex kinks while preserving
  // sustained tight port/industrial curves. 2-point moving average + 15th percentile radius
  // prevents a single localized bend from throttling an entire 140–217m mainline edge.
  // Short connectors need several samples on both sides of a local bend.
  const win = len < 18 ? len / 4 : len < 36 ? len * 0.45 : 18;
  const step = len < 18 ? len / 16 : len < 36 ? win * 0.35 : 6;
  const rawRadii: number[] = [];

  for (let s = win; s <= len - win; s += step) {
    const p0 = sampleEdge(comp, s - win);
    const p1 = sampleEdge(comp, s + win);
    let dTheta = p1.angle - p0.angle;
    while (dTheta > Math.PI) dTheta -= Math.PI * 2;
    while (dTheta < -Math.PI) dTheta += Math.PI * 2;
    const absD = Math.abs(dTheta);
    const r = absD > 1e-4 ? (2 * win) / absD : Infinity;
    rawRadii.push(r);
  }

  let effRadiusM = Infinity;
  if (rawRadii.length > 0) {
    const smoothCurv: number[] = [];
    if (rawRadii.length === 1) {
      smoothCurv.push(Number.isFinite(rawRadii[0]) ? 1 / rawRadii[0] : 0);
    } else {
      for (let i = 0; i < rawRadii.length - 1; i++) {
        const k0 = Number.isFinite(rawRadii[i]) ? 1 / rawRadii[i] : 0;
        const k1 = Number.isFinite(rawRadii[i + 1]) ? 1 / rawRadii[i + 1] : 0;
        smoothCurv.push((k0 + k1) * 0.5);
      }
    }
    smoothCurv.sort((a, b) => b - a);
    const idx = Math.min(smoothCurv.length - 1, Math.floor(smoothCurv.length * 0.15));
    const effK = smoothCurv[idx];
    effRadiusM = effK > 1e-6 ? 1 / effK : Infinity;
  }

  const curveSpeedMps =
    effRadiusM >= 900
      ? Infinity
      : Math.max(20, Math.min(120, 4.0 * Math.sqrt(effRadiusM))) / 3.6;

  const stats = { minRadiusM: effRadiusM, curveSpeedMps };
  curveSpeedCache.set(comp, stats);
  return stats;
}

export function getEdgeMinCurveRadiusM(comp: CompiledEdge): number {
  return computeCurveStats(comp).minRadiusM;
}

export function getEdgeCurveSpeedLimitMps(comp: CompiledEdge): number {
  return computeCurveStats(comp).curveSpeedMps;
}

export function getEdgeEffectiveSpeedLimitMps(
  edge: TrackEdge,
  comp?: CompiledEdge
): number {
  const base = getEdgeBaseSpeedLimitMps(edge);
  if (!comp) return base;
  return Math.min(base, getEdgeCurveSpeedLimitMps(comp));
}

export function getEdgeEffectiveSpeedLimitKmh(
  edge: TrackEdge,
  comp?: CompiledEdge
): number {
  return getEdgeEffectiveSpeedLimitMps(edge, comp) * 3.6;
}

/**
 * Returns the human-readable track code for any edge ID (never leaks raw internal `E_119` keys).
 */
export function getEdgeCode(map: YardMapData, edgeId: string): string {
  return map.edges.find((e) => e.id === edgeId)?.code ?? edgeId.replace(/^E_/, '');
}

/**
 * Returns the sole straight-through opposite edge ID for a 4-way diamond crossing node.
 */
export function resolveCrossingNextEdge(
  node: TrackNode,
  incomingEdgeId: string
): string | null {
  if (node.kind !== 'crossing') return null;
  for (const route of nodeRoutes(node)) {
    const next = pairedEdge(route, incomingEdgeId);
    if (next) return next;
  }
  return null;
}

/**
 * Returns topologically legal outgoing edge transitions ignoring live switch alignment.
 * Strictly forbids invalid straight <-> diverging traversal through a switch frog,
 * and strictly routes straight-through at 4-way diamond crossings.
 */
export function getLegalNextEdges(
  map: YardMapData,
  edgeId: string,
  dir: 1 | -1,
  lookups?: ReturnType<typeof buildMapLookups>
): NextEdgeOption[] {
  const { nodeMap, edgeMap, nodeEdges } = lookups ?? buildMapLookups(map);
  const edge = edgeMap.get(edgeId);
  if (!edge) return [];
  const viaNodeId = getExitNodeId(edge, dir);
  const node = nodeMap.get(viaNodeId);
  if (!node) return [];

  if (node.kind === 'buffer' || node.kind === 'portal') {
    return [];
  }

  if (node.kind === 'junction') {
    const connected = nodeEdges.get(node.id) ?? [];
    return connected
      .filter((e) => e.id !== edgeId)
      .map((e) => ({
        edgeId: e.id,
        dir: getNodeEdgeDir(e, node.id),
        viaNodeId: node.id,
        isSwitch: false,
      }));
  }

  const options: NextEdgeOption[] = [];
  for (const route of nodeRoutes(node)) {
    const nextId = pairedEdge(route, edgeId);
    const next = nextId && edgeMap.get(nextId);
    if (next) options.push({
      edgeId: next.id, dir: getNodeEdgeDir(next, node.id), viaNodeId: node.id,
      isSwitch: node.kind === 'switch', routeIndex: route.index,
    });
  }
  return options;
}

export type SwitchTraversalResult =
  | { ok: true; nextEdgeId: string }
  | { ok: false; reason: 'switch_moving' | 'split_switch' | 'invalid'; detail: string };

/**
 * Checks whether a train entering a switch node from `incomingEdgeId` can safely traverse
 * based on the live switch state.
 */
export function resolveSwitchTraversal(
  node: TrackNode,
  incomingEdgeId: string,
  swState: SwitchRuntimeState | undefined
): SwitchTraversalResult {
  if (node.kind === 'crossing') {
    const next = resolveCrossingNextEdge(node, incomingEdgeId);
    if (next) return { ok: true, nextEdgeId: next };
  }
  if (!swState || node.kind !== 'switch') {
    return { ok: false, reason: 'invalid', detail: `节点 ${node.id} 缺少活动道岔配置` };
  }
  if (swState.moving) {
    return { ok: false, reason: 'switch_moving', detail: `道岔 ${node.name ?? node.id} 正在扳动中，禁止通过` };
  }
  const route = nodeRoutes(node)[activeIndex(swState)];
  const next = route && pairedEdge(route, incomingEdgeId);
  if (next) return { ok: true, nextEdgeId: next };
  return {
    ok: false, reason: 'split_switch',
    detail: `道岔 ${node.name ?? node.id} 当前路由未开通 ${incomingEdgeId}，逆向进入导致挤岔！`,
  };
}

export function requiredSwitchPositionForTransition(
  node: TrackNode,
  incomingEdgeId: string,
  targetNextEdgeId: string
): RoutePosition | null {
  if (node.kind !== 'switch') return null;
  const route = transitionRoute(node, incomingEdgeId, targetNextEdgeId);
  return route ? routePosition(route.index) : null;
}

export interface MapValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateMap(map: YardMapData): MapValidationResult {
  const errors: string[] = [];
  const nodeMap = new Map<string, TrackNode>();
  const edgeMap = new Map<string, TrackEdge>();

  for (const n of map.nodes) {
    if (nodeMap.has(n.id)) errors.push(`重复节点 ID: ${n.id}`);
    nodeMap.set(n.id, n);
  }

  const nodeEdges = new Map<string, TrackEdge[]>();
  for (const n of map.nodes) nodeEdges.set(n.id, []);

  for (const e of map.edges) {
    if (edgeMap.has(e.id)) errors.push(`重复轨道段 ID: ${e.id}`);
    edgeMap.set(e.id, e);
    if (!nodeMap.has(e.fromNodeId)) {
      errors.push(`轨道段 ${e.id} 引用了不存在的起点节点 ${e.fromNodeId}`);
    } else {
      nodeEdges.get(e.fromNodeId)?.push(e);
    }
    if (!nodeMap.has(e.toNodeId)) {
      errors.push(`轨道段 ${e.id} 引用了不存在的终点节点 ${e.toNodeId}`);
    } else {
      nodeEdges.get(e.toNodeId)?.push(e);
    }
    if (!Number.isFinite(e.maxSpeedMps) || e.maxSpeedMps <= 0 ||
        (e.maxSpeedKmh !== undefined && (!Number.isFinite(e.maxSpeedKmh) || e.maxSpeedKmh <= 0))) {
      errors.push(`轨道段 ${e.id} 限速必须为正数`);
    }
  }

  for (const n of map.nodes) {
    const conn = nodeEdges.get(n.id) ?? [];
    if (n.kind === 'switch' || n.kind === 'crossing') {
      const routes = nodeRoutes(n);
      const kind = n.assemblyKind ?? (n.kind === 'crossing' ? 'diamond_crossing' : 'simple_turnout');
      const count = kind.startsWith('double_slip') ? 4 :
        kind.includes('three_way') || kind === 'single_slip' ? 3 : 2;
      const degree = kind === 'simple_turnout' || kind.endsWith('_wye') ? 3 : 4;
      if (routes.length !== count || conn.length !== degree ||
          (kind === 'diamond_crossing') !== (n.kind === 'crossing') ||
          !routes[n.initialRouteIndex ?? 0]) errors.push(`节点 ${n.id} 的端口数、初始位置或路由数量有误`);
      const used = new Set<string>();
      const pairs = new Set<string>();
      const names = new Set<string>();
      routes.forEach((route, index) => {
        const [a, b] = route.edgePair;
        const key = [a, b].sort().join('|');
        if (route.index !== index || !route.id || names.has(route.id) || pairs.has(key) || a === b ||
            ![a, b].every((id) => conn.some((e) => e.id === id))) {
          errors.push(`节点 ${n.id} 第 ${index + 1} 条路由的编号或端口无效`);
        }
        if (route.kind === 'diverging') {
          const spec = route.turnoutNumber && TURNOUT_STANDARDS[route.turnoutNumber];
          if (!spec || route.maxSpeedKmh !== spec.maxSpeedKmh || route.curveResistanceFactor !== spec.curveResistanceFactor)
            errors.push(`节点 ${n.id} 侧股号数与限速或阻力系数不符`);
        } else if (route.kind !== 'through' || route.curveResistanceFactor !== 1) {
          errors.push(`节点 ${n.id} 直股路由参数无效`);
        }
        names.add(route.id);
        pairs.add(key);
        used.add(a);
        used.add(b);
      });
      if (used.size !== conn.length) errors.push(`节点 ${n.id} 存在未接通端口`);
    } else if (n.kind === 'buffer' || n.kind === 'portal') {
      if (conn.length !== 1) {
        errors.push(`端点节点 ${n.id} (${n.kind}) 连接轨道数为 ${conn.length}（应为 1）`);
      }
    } else if (n.kind === 'junction') {
      if (conn.length !== 2) {
        errors.push(`连接节点 ${n.id} (junction) 连接轨道数为 ${conn.length}（应为 2）`);
      }
    }
  }

  if (errors.length === 0) {
    const compiled = compileMapEdges(map);
    const devices = new Set<string>();
    const buffers = new Set<string>();
    for (const f of map.facilities ?? []) {
      if (!f.id || devices.has(f.id)) errors.push(`工务设施编号重复或为空：${f.id}`);
      devices.add(f.id);
      if (f.kind === 'buffer_stop') {
        const edge = nodeEdges.get(f.nodeId)?.[0];
        if (nodeMap.get(f.nodeId)?.kind !== 'buffer' || !edge || buffers.has(f.nodeId) ||
            !Number.isFinite(f.setbackM) || f.setbackM < 0 || f.setbackM >= compiled[edge.id].length ||
            !Number.isFinite(f.impactToleranceMps) || f.impactToleranceMps < 0) {
          errors.push(`车挡 ${f.id} 必须设在独立尽头，且退距和撞击容差有效`);
        }
        buffers.add(f.nodeId);
      } else if (!compiled[f.edgeId] || !Number.isFinite(f.s) || f.s < 0 ||
                 f.s > compiled[f.edgeId].length || ![1, -1].includes(f.direction)) {
        errors.push(`工务设施 ${f.id} 的方向或轨道坐标无效`);
      }
    }
    for (const assembly of map.assemblies ?? []) {
      if (assembly.edgeIds.some((id) => !edgeMap.has(id)) || assembly.nodeIds.some((id) => !nodeMap.has(id))) {
        errors.push(`总成 ${assembly.id} 引用了不存在的节点或轨道`);
      }
      if (assembly.kind === 'gauntlet_track' && (!assembly.clearanceGroupId ||
          new Set(assembly.edgeIds).size < 2 || assembly.edgeIds.some((id) => {
            const group = edgeMap.get(id)?.clearanceGroupId;
            return group && group !== assembly.clearanceGroupId;
          }))) errors.push(`套线 ${assembly.id} 的共享限界组无效`);
    }
    for (const e of map.edges) {
      const length = compiled[e.id]?.length;
      const start = e.gradeStartS ?? 0, end = e.gradeEndS ?? length;
      if (!Number.isFinite(e.gradePermille ?? 0) || !Number.isFinite(start) || !Number.isFinite(end) ||
          start < 0 || end <= start || end > length + 0.01) errors.push('坡度或有效区间无效 · ' + e.id);
    }
    for (const s of map.signals) {
      const comp = compiled[s.edgeId];
      if (!comp) {
        errors.push(`信号机 ${s.id} 引用了不存在的轨道段 ${s.edgeId}`);
      } else if (s.s < 0 || s.s > comp.length + 0.01) {
        errors.push(
          `信号机 ${s.id} 的位置 s=${s.s.toFixed(1)} 超出轨道段 ${s.edgeId} 长度 ${comp.length.toFixed(1)}`
        );
      }
    }
    for (const c of map.initialConsists) {
      const comp = compiled[c.edgeId];
      if (!comp) {
        errors.push(`初始车组 ${c.id} 引用了不存在的轨道段 ${c.edgeId}`);
      } else if (c.headS < 0 || c.headS > comp.length + 0.01) {
        errors.push(
          `初始车组 ${c.id} 的 headS=${c.headS.toFixed(1)} 超出轨道段 ${c.edgeId} 长度 ${comp.length.toFixed(1)}`
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

// ===========================================================================
// Phase 3.2g: Static Fouling Point (警冲标) Geometry Cache & Live Fouling Map
// Pure headless math cached in WeakMap (NEVER written into JSON SimState).
// ===========================================================================

export const FOULING_CLEARANCE_MARGIN_M = 0.45;
export const FOULING_STOP_BUFFER_M = 1.8;
export const FOULING_OCCUPANCY_PAD_M = 0.5;
export const FOULING_MAX_SCAN_M = 60;
const FOULING_SCAN_STEP_M = 0.5;

export interface EdgeNodeFoulingEntry {
  edgeId: string;
  nodeId: string;
  foulingDistance: number;
  fullyFouled: boolean;
}

export interface SwitchFoulingPost {
  nodeId: string;
  pos: Vec2;
  angle: number;
  normal: Vec2;
  straightEdgeId: string;
  divergingEdgeId: string;
  straightPt: Vec2;
  divergingPt: Vec2;
  straightDist: number;
  divergingDist: number;
}

export interface FoulingTopology {
  maxVehicleWidth: number;
  clearanceCenterDist: number;
  entries: Record<string, EdgeNodeFoulingEntry>; // keyed by `${edgeId}|${nodeId}`
  switchPosts: Record<string, SwitchFoulingPost>; // keyed by switch nodeId
}

export interface NodeFoulingInfo {
  nodeId: string;
  foulingConsistIds: string[];
  consistEdges: Record<string, string[]>;
}

const foulingTopoCache = createMapCache<FoulingTopology>();

export function getMaxVehicleWidthForMap(map: YardMapData): number {
  const source = { map, vehicleRulesVersion: savedVehicleRules(map.vehicleRulesVersion) };
  const preset = getRollingStockPreset(source);
  const { extras, localCoach } = catalogFor(source);
  let maxW = Math.max(
    preset.mainlineLoco.width,
    preset.shunter.width,
    preset.passengerCoach.width,
    map.signalSystem === 'JP' ? Math.max(extras.JRC_HC85.width, localCoach.width) : 0,
    ...Object.values(preset.freightByCargo).map((s) => s.width)
  );
  for (const c of map.initialConsists) {
    for (const v of c.vehicles) {
      if (v.width > maxW) maxW = v.width;
    }
  }
  return maxW;
}

function sampleEdgeOutwardFromNode(
  comp: CompiledEdge,
  nodeId: string,
  d: number
): { x: number; y: number; angle: number } {
  const fromStart = comp.edge.fromNodeId === nodeId;
  const clamped = Math.max(0, Math.min(comp.length, d));
  const p = sampleEdge(comp, fromStart ? clamped : comp.length - clamped);
  return {
    x: p.x,
    y: p.y,
    angle: fromStart ? p.angle : p.angle + Math.PI,
  };
}

function sampleOutwardPoints(comp: CompiledEdge, nodeId: string, maxDistM: number): Vec2[] {
  const limit = Math.min(comp.length, maxDistM);
  const pts: Vec2[] = [];
  for (let d = 0; d <= limit + 1e-4; d += FOULING_SCAN_STEP_M) {
    const p = sampleEdgeOutwardFromNode(comp, nodeId, Math.min(limit, d));
    pts.push({ x: p.x, y: p.y });
  }
  return pts;
}

function minDistToPoints(pt: Vec2, pts: Vec2[]): number {
  let minD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(pt.x - pts[i].x, pt.y - pts[i].y);
    if (d < minD) minD = d;
  }
  return minD;
}

function computeConvergingFouling(
  branchComp: CompiledEdge,
  otherPts: Vec2[],
  nodeId: string,
  maxVehicleWidth: number,
  clearanceCenterDist: number
): EdgeNodeFoulingEntry {
  const maxD = Math.min(branchComp.length, FOULING_MAX_SCAN_M);
  const safeParallelMin = maxVehicleWidth + 0.15;
  let prevMinD = 0;
  let parallelSteps = 0;
  let lastMinD = 0;

  for (let d = FOULING_SCAN_STEP_M; d <= maxD + 1e-4; d += FOULING_SCAN_STEP_M) {
    const clampedD = Math.min(maxD, d);
    const p = sampleEdgeOutwardFromNode(branchComp, nodeId, clampedD);
    const minD = minDistToPoints(p, otherPts);
    lastMinD = minD;

    if (minD >= clearanceCenterDist) {
      return {
        edgeId: branchComp.edge.id,
        nodeId,
        foulingDistance: Math.round(clampedD * 100) / 100,
        fullyFouled: false,
      };
    }

    // Parallel-track protection guard: cap at inflection point once tracks run parallel safely
    if (clampedD >= 3.0 && minD >= safeParallelMin && minD - prevMinD < 0.01) {
      parallelSteps++;
      if (parallelSteps >= 3) {
        return {
          edgeId: branchComp.edge.id,
          nodeId,
          foulingDistance: Math.round(Math.max(FOULING_SCAN_STEP_M, clampedD - 1.0) * 100) / 100,
          fullyFouled: false,
        };
      }
    } else {
      parallelSteps = 0;
    }

    prevMinD = minD;
  }

  return {
    edgeId: branchComp.edge.id,
    nodeId,
    foulingDistance: Math.round(maxD * 100) / 100,
    fullyFouled: lastMinD < safeParallelMin,
  };
}

/**
 * Computes and caches static fouling-point geometry for every switch (degree 3)
 * and 4-way diamond crossing (degree 4) on the map.
 */
export function getFoulingTopology(
  map: YardMapData,
  compiled?: Record<string, CompiledEdge>
): FoulingTopology {
  const cached = foulingTopoCache.get(map);
  if (cached) return cached;

  const compMap = compiled ?? compileMapEdges(map);
  const maxVehicleWidth = getMaxVehicleWidthForMap(map);
  const clearanceCenterDist = Math.round((maxVehicleWidth + FOULING_CLEARANCE_MARGIN_M) * 1000) / 1000;
  const entries: Record<string, EdgeNodeFoulingEntry> = {};
  const switchPosts: Record<string, SwitchFoulingPost> = {};

  for (const node of map.nodes) {
    if (node.kind === 'switch' && node.switchConfig) {
      const cfg = node.switchConfig;
      const straightComp = compMap[cfg.straightEdgeId];
      const divergingComp = compMap[cfg.divergingEdgeId];
      if (!straightComp || !divergingComp) continue;

      const strPts = sampleOutwardPoints(straightComp, node.id, FOULING_MAX_SCAN_M);
      const divPts = sampleOutwardPoints(divergingComp, node.id, FOULING_MAX_SCAN_M);

      const strEntry = computeConvergingFouling(
        straightComp,
        divPts,
        node.id,
        maxVehicleWidth,
        clearanceCenterDist
      );
      const divEntry = computeConvergingFouling(
        divergingComp,
        strPts,
        node.id,
        maxVehicleWidth,
        clearanceCenterDist
      );

      entries[`${cfg.straightEdgeId}|${node.id}`] = strEntry;
      entries[`${cfg.divergingEdgeId}|${node.id}`] = divEntry;

      const sPtRaw = sampleEdgeOutwardFromNode(
        straightComp,
        node.id,
        Math.min(strEntry.foulingDistance, straightComp.length)
      );
      const dPtRaw = sampleEdgeOutwardFromNode(
        divergingComp,
        node.id,
        Math.min(divEntry.foulingDistance, divergingComp.length)
      );
      const pos: Vec2 = {
        x: (sPtRaw.x + dPtRaw.x) * 0.5,
        y: (sPtRaw.y + dPtRaw.y) * 0.5,
      };
      switchPosts[node.id] = {
        nodeId: node.id,
        pos,
        angle: sPtRaw.angle,
        normal: { x: -Math.sin(sPtRaw.angle), y: Math.cos(sPtRaw.angle) },
        straightEdgeId: cfg.straightEdgeId,
        divergingEdgeId: cfg.divergingEdgeId,
        straightPt: { x: sPtRaw.x, y: sPtRaw.y },
        divergingPt: { x: dPtRaw.x, y: dPtRaw.y },
        straightDist: strEntry.foulingDistance,
        divergingDist: divEntry.foulingDistance,
      };
    } else if (node.kind === 'crossing') {
      const routes = nodeRoutes(node);
      const cfg = { pairA: routes[0].edgePair, pairB: routes[1].edgePair };
      const compA0 = compMap[cfg.pairA[0]];
      const compA1 = compMap[cfg.pairA[1]];
      const compB0 = compMap[cfg.pairB[0]];
      const compB1 = compMap[cfg.pairB[1]];
      if (!compA0 || !compA1 || !compB0 || !compB1) continue;

      const axisAPts = [
        ...sampleOutwardPoints(compA0, node.id, FOULING_MAX_SCAN_M),
        ...sampleOutwardPoints(compA1, node.id, FOULING_MAX_SCAN_M),
      ];
      const axisBPts = [
        ...sampleOutwardPoints(compB0, node.id, FOULING_MAX_SCAN_M),
        ...sampleOutwardPoints(compB1, node.id, FOULING_MAX_SCAN_M),
      ];

      const pA = sampleEdgeOutwardFromNode(compA0, node.id, Math.min(2, compA0.length));
      const pB = sampleEdgeOutwardFromNode(compB0, node.id, Math.min(2, compB0.length));
      let dAng = Math.abs(pA.angle - pB.angle) % Math.PI;
      if (dAng > Math.PI * 0.5) dAng = Math.PI - dAng;
      const reqDist =
        maxVehicleWidth * 0.5 * (1 + Math.abs(Math.cos(dAng))) + FOULING_CLEARANCE_MARGIN_M;

      for (const comp of [compA0, compA1]) {
        entries[`${comp.edge.id}|${node.id}`] = computeConvergingFouling(
          comp,
          axisBPts,
          node.id,
          maxVehicleWidth,
          reqDist
        );
      }
      for (const comp of [compB0, compB1]) {
        entries[`${comp.edge.id}|${node.id}`] = computeConvergingFouling(
          comp,
          axisAPts,
          node.id,
          maxVehicleWidth,
          reqDist
        );
      }
    }
  }

  // Four-port devices protect every converging branch, not just a legacy pair.
  for (const node of map.nodes) {
    if (node.kind !== 'switch' || node.switchConfig) continue;
    const arms = [...new Set(nodeRoutes(node).flatMap((r) => r.edgePair))].map((id) => compMap[id]);
    const points = arms.map((arm) => sampleOutwardPoints(arm, node.id, FOULING_MAX_SCAN_M));
    arms.forEach((arm, i) => {
      const others = points.filter((_, j) => i !== j).flat();
      entries[`${arm.edge.id}|${node.id}`] = computeConvergingFouling(
        arm, others, node.id, maxVehicleWidth, clearanceCenterDist
      );
    });
  }

  const topo: FoulingTopology = {
    maxVehicleWidth,
    clearanceCenterDist,
    entries,
    switchPosts,
  };
  foulingTopoCache.set(map, topo);
  return topo;
}

export function getNodeEntryFoulingInfo(
  topology: FoulingTopology,
  edgeId: string,
  nodeId: string
): EdgeNodeFoulingEntry | null {
  return topology.entries[`${edgeId}|${nodeId}`] ?? null;
}

export function getNodeEntryFoulingDistance(
  topology: FoulingTopology,
  edgeId: string,
  nodeId: string
): number {
  return topology.entries[`${edgeId}|${nodeId}`]?.foulingDistance ?? 0;
}

export function getFoulingPointWorldPos(
  topology: FoulingTopology,
  switchNodeId: string
): SwitchFoulingPost | null {
  return topology.switchPosts[switchNodeId] ?? null;
}

/**
 * Computes live passive fouling occupancy across all switches & crossings:
 * a node is fouled by any consist that physically straddles it OR has any vehicle
 * envelope inside `[0, foulingDistance + FOULING_OCCUPANCY_PAD_M]` on an adjacent branch.
 */
export function getFouledNodeMap(
  state: SimState,
  geos: Record<string, ConsistGeometrySnapshot>,
  compiled?: Record<string, CompiledEdge>
): Map<string, NodeFoulingInfo> {
  const compMap = compiled ?? compileMapEdges(state.map);
  const topo = getFoulingTopology(state.map, compMap);
  const map = new Map<string, NodeFoulingInfo>();

  const mark = (nodeId: string, consistId: string, edgeId?: string) => {
    let info = map.get(nodeId);
    if (!info) {
      info = { nodeId, foulingConsistIds: [], consistEdges: {} };
      map.set(nodeId, info);
    }
    if (!info.foulingConsistIds.includes(consistId)) {
      info.foulingConsistIds.push(consistId);
    }
    if (edgeId) {
      const list = info.consistEdges[consistId] ?? [];
      if (!list.includes(edgeId)) list.push(edgeId);
      info.consistEdges[consistId] = list;
    }
  };

  for (const c of state.consists) {
    if (c.dispatched) continue;
    const g = geos[c.id];
    if (!g) continue;

    for (const nid of g.occupiedNodeIds) {
      mark(nid, c.id);
    }
    for (const sp of g.occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin <= 0.05) continue;
      const comp = compMap[sp.edgeId];
      if (!comp) continue;
      const fromId = comp.edge.fromNodeId;
      const toId = comp.edge.toNodeId;

      const fFrom = getNodeEntryFoulingDistance(topo, sp.edgeId, fromId);
      if (fFrom > 0 && sp.sMin < fFrom + FOULING_OCCUPANCY_PAD_M) {
        mark(fromId, c.id, sp.edgeId);
      }
      const fTo = getNodeEntryFoulingDistance(topo, sp.edgeId, toId);
      if (fTo > 0 && comp.length - sp.sMax < fTo + FOULING_OCCUPANCY_PAD_M) {
        mark(toId, c.id, sp.edgeId);
      }
    }
  }

  return map;
}
