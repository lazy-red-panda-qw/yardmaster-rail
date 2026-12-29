import { isPreparing } from './brakes';
import { compileMapEdges, evaluateConsistGeometry } from './geometry';
import { createMapCache } from './mapCache';
import { buildMapLookups, getExitNodeId } from './topology';
import { activeIndex, transitionRoute } from './trackwork';
import type {
  Consist, ConsistGeometrySnapshot, DerailerState, LockedRoute, SimState, TrackFacility, YardMapData,
} from './types';

type Derailer = Extract<TrackFacility, { kind: 'derailer' }>;
type BufferStop = Extract<TrackFacility, { kind: 'buffer_stop' }>;
type Snapshots = Record<string, ConsistGeometrySnapshot>;

function indexFacilities(map: YardMapData) {
  const stops = new Map<string, BufferStop>();
  const byEdge = new Map<string, Derailer[]>();
  const derailers: Derailer[] = [];
  const groups = new Map<string, string>();
  for (const edge of map.edges) {
    if (edge.clearanceGroupId) groups.set(edge.id, edge.clearanceGroupId);
  }
  for (const assembly of map.assemblies ?? []) {
    if (assembly.kind !== 'gauntlet_track' || !assembly.clearanceGroupId) continue;
    for (const id of assembly.edgeIds) groups.set(id, assembly.clearanceGroupId);
  }
  for (const f of map.facilities ?? []) {
    if (f.kind === 'buffer_stop') stops.set(f.nodeId, f);
    if (f.kind !== 'derailer') continue;
    derailers.push(f);
    const list = byEdge.get(f.edgeId) ?? [];
    list.push(f);
    byEdge.set(f.edgeId, list);
  }
  return { stops, byEdge, derailers, groups };
}

const cache = createMapCache<ReturnType<typeof indexFacilities>>();

export function facilityIndex(map: YardMapData) {
  const cached = cache.get(map);
  if (cached) return cached;
  const index = indexFacilities(map);
  cache.set(map, index);
  return index;
}

export function initialDerailers(map: YardMapData): Record<string, DerailerState> {
  return Object.fromEntries(facilityIndex(map).derailers.map((d) => [d.id, { position: 'engaged' }]));
}

export function coversDerailer(geo: ConsistGeometrySnapshot, d: Derailer): boolean {
  return geo.occupiedEdgeSpans.some((span) =>
    span.edgeId === d.edgeId && span.sMin <= d.s + 0.05 && span.sMax >= d.s - 0.05);
}

export function routeDerailers(
  map: YardMapData, ids: string[], firstS: number, firstDir: number,
  lastS?: number, lastDir?: number
): string[] {
  return facilityIndex(map).derailers.filter((d) => {
    const index = ids.indexOf(d.edgeId);
    if (index < 0 || (index === 0 && (d.s - firstS) * firstDir < 0)) return false;
    return index !== ids.length - 1 || lastS === undefined || lastDir === undefined ||
      (lastS - d.s) * lastDir >= 0;
  }).map((d) => d.id);
}

export function lockDerailers(state: SimState, route: LockedRoute): void {
  for (const id of route.derailerIds ?? []) {
    state.derailers[id] = { position: 'retracted', lockedBy: route.id, trainId: route.consistId };
  }
}

function stageOneAuthority(state: SimState, c: Consist, d: Derailer, g: ConsistGeometrySnapshot) {
  const plan = c.activeRoute;
  if (!plan || isPreparing(c) || c.derailed || c.dispatched || c.holdSignal) return false;
  const leg = plan.legs[plan.currentLegIndex];
  if (!leg) return false;
  const forward = leg.directionMode === 'forward';
  const leading = forward ? c.chain[0].edgeId : g.tailEdgeId;
  const s = forward ? c.headS : g.tailS;
  const start = leg.steps.findIndex((step) => step.edgeId === leading);
  const end = leg.steps.findIndex((step) => step.edgeId === d.edgeId);
  if (start < 0 || end < start) return false;
  const dir = leg.steps[end].dir;
  if (end === start && (d.s - s) * dir < 0) return false;
  if (end === leg.steps.length - 1 && (leg.stopS - d.s) * dir < 0) return false;
  const lookups = buildMapLookups(state.map);
  for (let i = start; i <= end; i++) {
    const step = leg.steps[i];
    if (i < end) {
      const edge = lookups.edgeMap.get(step.edgeId)!;
      const node = lookups.nodeMap.get(getExitNodeId(edge, step.dir))!;
      if (node.kind === 'switch') {
        const sw = state.switches[node.id];
        const desired = transitionRoute(node, step.edgeId, leg.steps[i + 1].edgeId);
        if (!sw || sw.moving || !desired || activeIndex(sw) !== desired.index) return false;
      }
    }
    for (const signal of lookups.signalsByEdgeDir.get(`${step.edgeId}|${step.dir}`) ?? []) {
      if (i === start && (signal.s - s) * step.dir < 0) continue;
      if (i === end && (signal.s - d.s) * step.dir > 0) continue;
      if (!state.signals[signal.id]?.commandedOpen) return false;
    }
  }
  return true;
}

export function syncDerailers(state: SimState, geos?: Snapshots): void {
  const { derailers } = facilityIndex(state.map);
  if (!derailers.length) return;
  const compiled = compileMapEdges(state.map);
  const live = geos ?? Object.fromEntries(state.consists.filter((c) => !c.dispatched)
    .map((c) => [c.id, evaluateConsistGeometry(c, compiled)]));
  // Reconstruct equipment ownership on routes saved before this map had devices.
  for (const route of state.lockedRoutes) {
    if (route.derailerIds) continue;
    const signal = buildMapLookups(state.map).signalMap.get(route.originSignalId);
    const train = state.consists.find((c) => c.id === route.consistId);
    const plan = train?.activeRoute;
    const leg = plan?.legs[plan.currentLegIndex];
    const first = leg?.steps.find((step) => step.edgeId === route.edgeIds[0]);
    const startS = train && leg
      ? leg.directionMode === 'forward' ? train.headS : live[train.id]?.tailS
      : signal?.s;
    const dir = first?.dir ?? signal?.direction;
    if (startS === undefined || !dir) continue;
    const guard = route.guardSignalId && buildMapLookups(state.map).signalMap.get(route.guardSignalId);
    route.derailerIds = routeDerailers(state.map, route.edgeIds, startS, dir,
      guard ? guard.s : leg?.stopS, guard ? guard.direction : leg?.steps.at(-1)?.dir);
  }
  for (const d of derailers) {
    const runtime = state.derailers[d.id];
    if (state.interlockingMode === 'stage0_manual' && !runtime.lockedBy) continue;
    if (Object.values(live).some((g) => coversDerailer(g, d))) continue;
    if (state.interlockingMode === 'stage2_interlocking') {
      const route = state.lockedRoutes.find((r) => r.derailerIds?.includes(d.id) &&
        r.sectionStates?.[d.edgeId] !== 'cleared');
      if (route) {
        if (runtime.lockedBy !== route.id) {
          state.derailers[d.id] = { position: 'retracted', lockedBy: route.id, trainId: route.consistId };
        }
        continue;
      }
    }
    if (state.interlockingMode === 'stage1_track_circuit') {
      const c = state.consists.find((c) => live[c.id] && stageOneAuthority(state, c, d, live[c.id]));
      if (c) {
        runtime.position = 'retracted';
        runtime.lockedBy = 'stage1';
        runtime.trainId = c.id;
        continue;
      }
    }
    if (runtime.position !== 'engaged' || runtime.lockedBy) state.derailers[d.id] = { position: 'engaged' };
  }
}

export function clearanceBlocked(
  state: SimState, edgeId: string, trainId?: string, ownRouteId?: string, geos?: Snapshots
): boolean {
  const { groups } = facilityIndex(state.map);
  const group = groups.get(edgeId);
  if (!group) return false;
  const conflicts = (id: string) => groups.get(id) === group;
  if (state.lockedRoutes.some((r) => r.id !== ownRouteId &&
      (!trainId || r.consistId !== trainId) &&
      r.edgeIds.some((id) => conflicts(id) && r.sectionStates?.[id] !== 'cleared'))) return true;
  return state.consists.some((c) => !c.dispatched && c.id !== trainId &&
    (geos?.[c.id]?.occupiedEdgeSpans.some((s) => conflicts(s.edgeId)) ??
      c.chain.some((s) => conflicts(s.edgeId))));
}
