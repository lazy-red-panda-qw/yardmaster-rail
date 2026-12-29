import {
  advanceOccupancyAndRelease, createDispatchState, resourceView,
  type DispatchState, type PbsReservation, type UnscheduledOccupancy,
} from './dispatch';
import { compileMapEdges, evaluateConsistGeometry } from './geometry';
import { getFouledNodeMap, getRouteLockedEdgeIds, getExitNodeId, buildMapLookups } from './topology';
import { getRailNetwork, foulGroup, portalPool } from './railTopology';
import { transitionRoute } from './trackwork';
import type { ConsistGeometrySnapshot, SimState, LockedRoute, Consist } from './types';

export type RailGeos = Record<string, ConsistGeometrySnapshot>;
export function railLedger(state: SimState) {
  return state.dispatch ??= createDispatchState();
}

export function forgetPassage(state: SimState, id: string) {
  const s = state.dispatch;
  if (!s) return;
  s.intents = s.intents.filter((i) => i.request.agentId !== id);
  s.reservations = s.reservations.filter((r) => r.agentId !== id);
  const c = state.consists.find((x) => x.id === id);
  if (c) c.pbs = undefined;
}

export function syncRailOccupancy(state: SimState, geos: RailGeos, fouled = getFouledNodeMap(state, geos)) {
  const s = railLedger(state);
  const net = getRailNetwork(state.map);
  const items: UnscheduledOccupancy[] = [];
  const parked: DispatchState['occupants'] = [];
  for (const c of state.consists) {
    const geo = geos[c.id];
    if (!geo || c.dispatched) continue;
    const intervals = geo.occupiedEdgeSpans.filter((v) => v.sMax - v.sMin > 0.05);
    const groups = [...fouled].filter(([, f]) => f.foulingConsistIds.includes(c.id)).map(([id]) => foulGroup(id));
    items.push({ agentId: c.id, intervals, conflictGroupIds: groups });
    const r = s.reservations.find((r) => r.agentId === c.id);
    const prior = s.occupants.find((o) => o.agentId === c.id);
    if (r?.enteredBerth) {
      parked.push({ agentId: c.id, berthId: r.berthId, nextTarget: r.nextTarget });
    } else if (intervals.length === 1 && Math.abs(c.speed) < 0.05) {
      const span = intervals[0], b = net.berths.get(span.edgeId);
      if (b && span.sMin >= b.sMin && span.sMax <= b.sMax) {
        const intent = s.intents.find((i) => i.request.agentId === c.id);
        parked.push({ agentId: c.id, berthId: b.berthId, nextTarget: intent?.request.target ??
          (prior?.berthId === b.berthId && c.tasks.length ? prior.nextTarget : null) });
      }
    }
  }
  // Explicit manual routes, including unassigned panel routes, are hard obstacles.
  for (const r of state.lockedRoutes) {
    const ids = getRouteLockedEdgeIds(r);
    const groups: string[] = [];
    for (const id of [...Object.keys(r.switchPositions), ...(r.crossingNodeIds ?? [])]) {
      const pair = r.switchEdgePairs?.[id] ?? r.crossingEdgePairs?.[id];
      if (!pair || r.sectionStates?.[pair[0]] !== 'cleared') groups.push(foulGroup(id));
    }
    items.push({ agentId: r.consistId ?? 'route:' + r.id,
      intervals: ids.map((edgeId) => ({ edgeId })), conflictGroupIds: groups });
  }
  s.unscheduled = items;
  s.occupants = parked;
}

export function syncSectionalRelease(state: SimState, geos: RailGeos) {
  const s = railLedger(state);
  for (const r of [...s.reservations]) {
    const c = state.consists.find((c) => c.id === r.agentId);
    const geo = geos[r.agentId];
    if (!c || !geo || c.dispatched || c.derailed || c.holdSignal || !c.activeRoute ||
        c.pbs?.taskId !== c.tasks[0]?.id || c.pbs?.leg !== c.activeRoute.currentLegIndex) {
      forgetPassage(state, r.agentId);
      continue;
    }
    const locks = state.lockedRoutes.filter((l) => l.consistId === r.agentId);
    const occupied = new Set(geo.occupiedEdgeSpans.filter((p) => p.sMax - p.sMin > 0.05).map((p) => p.edgeId));
    let tail = r.clearedSections;
    while (tail < r.sections.length - 1) {
      const id = r.sections[tail].edgeId;
      if (occupied.has(id) || locks.some((l) => l.edgeIds.includes(id) && l.sectionStates?.[id] !== 'cleared')) break;
      if (!r.sections.slice(tail + 1).some((v) => occupied.has(v.edgeId))) break;
      tail++;
    }
    // A point belongs to the transition into the next edge. Its actuator
    // releases with the approach boundary, before that next edge is free.
    if (tail > r.clearedSections) {
      const step = r.sections[tail];
      const node = step.entryRoute?.nodeId;
      if (node) {
        step.entryRoute = null;
        step.conflictGroupIds = step.conflictGroupIds.filter((g) => g !== foulGroup(node));
      }
    }
    const entered = occupied.has(r.berthId);
    if (tail !== r.clearedSections || entered && !r.enteredBerth) {
      advanceOccupancyAndRelease(s, { agentId: c.id, clearedSections: tail, enteredBerth: entered });
    }
  }
}

function importRoute(state: SimState, c: Consist, lock: LockedRoute): PbsReservation | null {
  const leg = c.activeRoute?.legs[c.activeRoute.currentLegIndex];
  if (!leg || !c.tasks.length) return null;
  const net = getRailNetwork(state.map);
  const steps = getRouteLockedEdgeIds(lock).map((id) => leg.steps.find((s) => s.edgeId === id));
  const end = steps.at(-1);
  if (!end || steps.some((s) => !s)) return null;
  const boundary = net.boundary.get(end.edgeId);
  const berthId = boundary && boundary.outwardDir === end.dir ? portalPool(boundary.nodeId) : end.edgeId;
  if (!net.berths.has(berthId)) return null;
  const lookups = buildMapLookups(state.map);
  const sections = steps.map((item, i) => {
    const step = item!;
    const edge = net.segments.edges.get(step.edgeId)!;
    const prev = steps[i - 1];
    const n = prev && lookups.nodeMap.get(getExitNodeId(lookups.edgeMap.get(prev.edgeId)!, prev.dir));
    const route = n && transitionRoute(n, prev!.edgeId, step.edgeId);
    const cor = net.corridorByEdge.get(step.edgeId);
    return {
      edgeId: edge.id, direction: step.dir, sMin: 0, sMax: edge.lengthM, costSec: 0, reversal: false,
      entryRoute: route && n ? { nodeId: n.id, actuatorId: n.kind === 'switch' ? n.id : null, routeId: route.id } : null,
      conflictGroupIds: [...(edge.conflictGroupIds ?? []), ...(route && n ? [foulGroup(n.id)] : [])],
      corridor: cor?.bidirectionalBottleneck ? { corridorId: cor.corridorId,
        direction: step.dir * (edge.corridorDirection ?? 1) as 1 | -1 } : null,
    };
  });
  return { agentId: c.id, berthId, approach: null, clearedSections: 0, enteredBerth: false, sections, nextTarget: null };
}

export function hydrateRailLedger(state: SimState) {
  const missing = !state.dispatch;
  const ledger = railLedger(state);
  if (!missing) return;
  const compiled = compileMapEdges(state.map);
  const geos: RailGeos = {};
  for (const c of state.consists) {
    if (c.dispatched) continue;
    geos[c.id] = evaluateConsistGeometry(c, compiled);
    c.pbs = undefined;
    const lock = state.lockedRoutes.find((r) => r.consistId === c.id);
    const r = lock && importRoute(state, c, lock);
    if (!r) continue;
    ledger.reservations.push(r);
    c.pbs = { taskId: c.tasks[0].id, leg: c.activeRoute!.currentLegIndex, stage: 'locked', interlocked: true,
      berthId: r.berthId, exiting: r.berthId.startsWith('portal/') };
  }
  syncRailOccupancy(state, geos);
}

export function getPoolOverview(state: SimState) {
  const net = getRailNetwork(state.map);
  const s = state.dispatch ?? createDispatchState();
  const view = resourceView(net.graph, s);
  return [...net.pools.values()].map((p) => ({
    id: p.poolId, total: p.berths.length,
    free: p.berths.filter((b) => !view.berth('', b.berthId).length).length,
    incoming: s.intents.filter((i) => i.request.target.poolId === p.poolId).length,
  }));
}
