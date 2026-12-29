import {
  findPath, requestPbsThroatPassage, requestPoolIntent, resourceView,
  type BlockReason, type DispatchState, type PassageRequest, type PathPlan, type PoolTarget,
  type WaitEdge,
} from './dispatch';
import type {
  Consist, ConsistGeometrySnapshot, RouteLeg, RouteSetResult, RouteStep, SimState, YardMapData,
} from './types';
import { compileMapEdges, computeConsistLength, evaluateConsistGeometry, getConsistEndpoints } from './geometry';
import { buildMapLookups, getEdgeCode, getEntryNodeId, getNodeEntryFoulingDistance, getFoulingTopology } from './topology';
import { activeIndex, nodeRoutes } from './trackwork';
import { computeConsistPhysics } from './rollingStock';
import { getRailNetwork, passagePool, portalTarget, receivingPool, throughExits } from './railTopology';
import { forgetPassage, hydrateRailLedger, railLedger, syncRailOccupancy, type RailGeos } from './railLedger';
import { computeSmartTargetS, planDispatchRoute, planMoveRoute } from './pathfinder';
import { couplingClearance } from './timetableBridge';
import { isPreparing } from './brakes';
import { priorityObstruction, servicePath } from './priority';

const descriptions: Record<BlockReason | 'yield_for_priority', string> = {
  yield_for_priority: '待避高优客车',
  pool_full: '目标池满员', length_exceeded: '泊位净长不足', role_mismatch: '股道用途不符',
  no_forward_exit: '无可用牵引出口', unreachable: '目标方向不可达', already_reserved: '已预约',
  passing_reserve: '保留交会泊位', unsafe_exchange: '等待下游腾出泊位',
  yield_WaitForOpposingClear: '原地礼让对向列车', opposing_corridor_active: '对向单线占用',
  throat_conflict: '等待咽喉出清',
};

export const dispatchReason = (code: keyof typeof descriptions) => descriptions[code];

function deferToPassenger(state: SimState, c: Consist) {
  const priority = priorityObstruction(state, c);
  if (!priority) return false;
  const s = railLedger(state);
  s.intents = s.intents.filter((i) => i.request.agentId !== c.id);
  c.pbs = { taskId: c.tasks[0].id, leg: c.activeRoute!.currentLegIndex, stage: 'waiting',
    reason: 'yield_for_priority', holdHere: true, retryAt: state.simTimeSec + 0.6 };
  c.arsBlockReason = descriptions.yield_for_priority + ' · ' + priority.trainNumber;
  c.arsConflict = undefined;
  return true;
}

function targetForLeg(state: SimState, c: Consist, leg: RouteLeg): PoolTarget | undefined {
  const net = getRailNetwork(state.map);
  const last = leg.steps.at(-1)!;
  const exit = net.boundary.get(last.edgeId);
  const length = computeConsistLength(c.vehicles);
  if (exit && exit.outwardDir === last.dir) return portalTarget(exit.nodeId, length);
  const berth = net.berths.get(last.edgeId);
  if (!berth) return;
  const target: PoolTarget = {
    poolId: berth.poolId, entries: [{ berthId: berth.berthId, direction: last.dir }],
    minRequiredLengthM: length, stopS: leg.stopS,
  };
  const task = c.tasks[0];
  if (task?.type === 'couple' && leg === c.activeRoute?.legs.at(-1)) {
    const cut = state.consists.find((x) => x.id === task.targetConsistId && !x.dispatched);
    if (!cut || cut.derailed) return;
    const rescue = c.controlMode !== 'external_ai' && cut.securementState === 'unsecured' &&
      Math.abs(cut.speed) <= 1.4 && cut.chain[0].edgeId === last.edgeId;
    if (!rescue && Math.abs(cut.speed) > 0.05) return;
    const { aEnd, bEnd } = getConsistEndpoints(cut, compileMapEdges(state.map));
    const end = [aEnd, bEnd].find((p) => p.edgeId === last.edgeId && p.dir === -last.dir);
    if (!end || !couplingClearance(state.map, end, length).valid) return;
    target.stopS = end.s;
    target.contact = { berthId: last.edgeId, occupantId: cut.id, direction: last.dir };
  }
  return target;
}

function afterWork(state: SimState, c: Consist): PoolTarget | undefined {
  const m = c.externalMission;
  if (!m || m.phase === 'departing' || !m.exitPortalNodeId) return;
  const power = c.vehicles.filter((v) => v.isLocomotive);
  const cut = m.kind === 'outbound_pickup' && state.consists.find((x) => x.id === m.targetConsistId);
  const vehicles = m.kind === 'inbound_dropoff' ? power : cut ? [...c.vehicles, ...cut.vehicles] : c.vehicles;
  return portalTarget(m.exitPortalNodeId, computeConsistLength(vehicles));
}

function throughTarget(map: YardMapData, exit: string): PoolTarget {
  const entries: NonNullable<PoolTarget['entries']>[number][] = [];
  for (const [key, plan] of throughExits(map, exit)) {
    const i = key.lastIndexOf('/');
    entries.push({ berthId: key.slice(0, i), direction: key.slice(i + 1) === '1' ? 1 : -1, costSec: plan.costSec });
  }
  return { poolId: passagePool, role: 'arrival_departure', entries };
}

function isDrop(c: Consist) {
  return c.externalMission?.kind === 'inbound_dropoff' && c.externalMission.phase === 'entering_yard';
}

// Estimate the actual cost after separation. On a pushed approach the
// stopping coordinate belongs to the rear, not to the departing power unit.
export function powerExit(state: SimState, c: Consist, leg: RouteLeg) {
  const dir = leg.steps.at(-1)!.dir;
  const forward = leg.directionMode === 'forward';
  const length = computeConsistLength(c.vehicles);
  const power: Consist = {
    ...c, activeRoute: null, tasks: [], vehicles: c.vehicles.filter((v) => v.isLocomotive),
    headS: forward ? leg.stopS : leg.stopS - dir * length,
    chain: [{ edgeId: leg.stopEdgeId, dir: forward ? dir : dir === 1 ? -1 : 1 }],
  };
  const tracks = compileMapEdges(state.map);
  const blocked = state.consists.filter((v) => !v.dispatched && v.id !== c.id &&
    !v.vehicles.some((car) => car.isLocomotive)).flatMap((v) => evaluateConsistGeometry(v, tracks).occupiedEdgeSpans);
  // Project the detached wagons on the far side of the power unit. They
  // remain here after uncoupling, even when every moving train has gone.
  const rear = power.headS - power.chain[0].dir * length;
  const coupler = power.headS - power.chain[0].dir * computeConsistLength(power.vehicles);
  blocked.push({ edgeId: leg.stopEdgeId, sMin: Math.min(rear, coupler), sMax: Math.max(rear, coupler) });
  return planDispatchRoute(state.map, tracks, power, c.externalMission!.exitPortalNodeId, blocked);
}

export function buildRailRequest(state: SimState, c: Consist, geo: ConsistGeometrySnapshot): PassageRequest | undefined {
  const route = c.activeRoute;
  const leg = route?.legs[route.currentLegIndex];
  if (!route || !leg || !c.tasks.length) return;
  const net = getRailNetwork(state.map);
  const forward = leg.directionMode === 'forward';
  const id = forward ? c.chain[0].edgeId : geo.tailEdgeId;
  const at = leg.steps.find((s) => s.edgeId === id);
  if (!at) return;
  const edge = buildMapLookups(state.map).edgeMap.get(id)!;
  const length = computeConsistLength(c.vehicles);
  const next = route.legs[route.currentLegIndex + 1];
  const m = c.externalMission;
  let target = targetForLeg(state, c, leg);
  let nextTarget = next ? targetForLeg(state, c, next) : afterWork(state, c);
  if (next && !nextTarget) return;
  if (m?.platformStop) {
    if (m.phase === 'departing') {
      target = portalTarget(m.exitPortalNodeId, length);
      nextTarget = undefined;
    } else {
      const notice = state.externalTrains.find((n) => n.consistId === c.id);
      const path = notice?.trip && servicePath(state.map, notice.trip);
      if (!path?.platform || !target || next || leg.stopEdgeId !== path.platform) return;
      target = { ...target, role: 'passenger_platform', entries: [{ berthId: path.platform, direction: path.direction }] };
    }
  } else if (m?.kind === 'through_pass' && !next) {
    const passing = throughTarget(state.map, m.exitPortalNodeId);
    if (!c.pbs?.exiting && passing.entries?.length) target = passing;
    else nextTarget = undefined;
  } else if (!next && isDrop(c) && target?.poolId === receivingPool) {
    const entries: NonNullable<PoolTarget['entries']>[number][] = [];
    for (const b of net.pools.get(receivingPool)!.berths) {
      if (b.usableLengthM < length) continue;
      for (const direction of b.entryDirections) {
        const stopS = (b.sMin + b.sMax + direction * length) / 2;
        const projected = { ...leg, steps: [{ edgeId: b.edgeId, dir: direction }], stopEdgeId: b.edgeId, stopS };
        if (!powerExit(state, c, projected)) continue;
        entries.push({ berthId: b.berthId, direction, costSec: b.berthId === leg.stopEdgeId ? 0 : 300 });
      }
    }
    if (!entries.length) return;
    target = { poolId: receivingPool, role: 'arrival_departure', entries, minRequiredLengthM: length };
  }
  if (!target) return;
  if (nextTarget) {
    const departure = !next && isDrop(c) ? powerExit(state, c, leg) : undefined;
    const steps = next?.steps ?? (m?.kind === 'through_pass' && !m.platformStop ? leg.steps : departure?.legs[0].steps ?? []);
    const begin = next || departure ? 1 : steps.findIndex((s) => target.entries?.some((v) =>
      v.berthId === s.edgeId && v.direction === s.dir)) + 1;
    const end = departure?.switchbackCount ? steps.length : steps.length - 1;
    nextTarget.viaBerthIds = steps.slice(begin, end).filter((step) => net.berths.has(step.edgeId))
      .map((step) => step.edgeId);
  }
  const start = { nodeId: getEntryNodeId(edge, at.dir), firstEdgeId: id, s: forward ? c.headS : geo.tailS };
  const speedMps = computeConsistPhysics(c.vehicles, state).structuralMaxSpeedMps;
  return { agentId: c.id, agentLengthM: length, speedMps, start, target, nextTarget };
}

function pathSteps(state: SimState, plan: PathPlan): RouteStep[] {
  const edges = buildMapLookups(state.map).edgeMap;
  return plan.sections.filter((s) => edges.has(s.edgeId)).map((s) => ({ edgeId: s.edgeId, dir: s.direction }));
}

function applyPath(state: SimState, c: Consist, req: PassageRequest, plan: PathPlan): RouteStep[] {
  const leg = c.activeRoute!.legs[c.activeRoute!.currentLegIndex];
  const steps = pathSteps(state, plan);
  const end = steps.at(-1)!;
  const m = c.externalMission;
  const task = c.tasks[0];
  if (m?.kind === 'through_pass' && !m.platformStop && req.target.poolId === passagePool) {
    const exit = throughExits(state.map, m.exitPortalNodeId).get(end.edgeId + '/' + end.dir)!;
    leg.steps = [...steps, ...pathSteps(state, exit)];
  } else {
    leg.steps = steps;
    if (req.target.poolId === receivingPool && isDrop(c) && task.type === 'move' &&
        leg === c.activeRoute!.legs.at(-1)) {
      const b = getRailNetwork(state.map).berths.get(end.edgeId)!;
      const len = req.agentLengthM;
      const ideal = computeSmartTargetS(state.map, compileMapEdges(state.map), c, end.edgeId, 'move', end.dir);
      const lo = b.sMin + (end.dir === 1 ? len : 0), hi = b.sMax - (end.dir === -1 ? len : 0);
      leg.stopS = Math.min(hi, Math.max(lo, ideal));
      leg.stopEdgeId = task.targetEdgeId = m!.targetYardEdgeId = end.edgeId;
      task.label = '进站甩车至 [' + getEdgeCode(state.map, end.edgeId) + ']';
      const n = state.externalTrains.find((x) => x.consistId === c.id);
      if (n) n.targetYardEdgeId = end.edgeId;
    }
  }
  return steps;
}

function blocked(c: Consist, reason: BlockReason, waits: WaitEdge[], time: number) {
  c.pbs = { ...c.pbs, taskId: c.tasks[0].id, leg: c.activeRoute!.currentLegIndex, stage: 'waiting',
    reason, waits, retryAt: time + 0.6 };
  c.arsBlockReason = descriptions[reason];
  c.arsConflict = { kind: 'corridor_conflict', blockingConsistId: waits[0]?.holder };
  c.pbs.holdHere = Math.abs(c.speed) < 0.05 && !c.pbs.exiting;
}

function draft(s: DispatchState, id: string): DispatchState {
  return { ...s, reservations: s.reservations.filter((r) => r.agentId !== id),
    intents: s.intents.filter((i) => i.request.agentId !== id) };
}

export function admitRailIntent(state: SimState, c: Consist, geo = evaluateConsistGeometry(c, compileMapEdges(state.map))) {
  if (isPreparing(c)) return;
  if (deferToPassenger(state, c)) return 'yield_for_priority' as const;
  const req = buildRailRequest(state, c, geo);
  if (!req) return 'unreachable' as const;
  const ledger = railLedger(state);
  const res = requestPoolIntent(getRailNetwork(state.map).graph, ledger, req);
  if (!res.ok) {
    blocked(c, res.reason, res.waits, state.simTimeSec);
    return res.reason;
  }
  applyPath(state, c, req, res.plan);
  c.pbs = { taskId: c.tasks[0].id, leg: c.activeRoute!.currentLegIndex,
    stage: 'intent', berthId: res.plan.berthId!, exiting: c.pbs?.exiting };
  return undefined;
}

// The body and the brake model already include payload, traction and consist mass.
export function pbsLookaheadM(c: Consist) {
  const v = Math.abs(c.speed);
  return Math.max(65, v * v / (2 * Math.max(0.1, c.decelMps2) * 0.85) + 3 * v + 12);
}

function protection(state: SimState, c: Consist, geo: ConsistGeometrySnapshot, ahead?: string) {
  const leg = c.activeRoute!.legs[c.activeRoute!.currentLegIndex];
  const forward = leg.directionMode === 'forward';
  const lead = forward ? c.chain[0].edgeId : geo.tailEdgeId;
  const at = ahead ?? lead;
  let s = forward ? c.headS : geo.tailS;
  let distance = 0;
  if (at !== lead) {
    const compiled = compileMapEdges(state.map);
    for (const st of leg.steps.slice(leg.steps.findIndex((st) => st.edgeId === lead))) {
      if (st.edgeId !== lead) s = st.dir === 1 ? 0 : compiled[st.edgeId].length;
      if (st.edgeId === at) break;
      distance += st.dir === 1 ? compiled[st.edgeId].length - s : s;
    }
  }
  const atIndex = leg.steps.findIndex(step => step.edgeId === at);
  const step = leg.steps[atIndex] ?? leg.steps[0];
  const network = getRailNetwork(state.map);
  const info = network.segments.edges.get(at)!;
  const node = step.dir === 1 ? info.to : info.from;
  const sig = buildMapLookups(state.map).signalsByEdgeDir.get(at + '|' + step.dir)?.find((sig) =>
    sig.role !== 'mainline_block' && (sig.s - s) * step.dir >= -0.05);
  const margin = Math.max(6, getNodeEntryFoulingDistance(
    getFoulingTopology(state.map, compileMapEdges(state.map)), at, node) + 1.8);
  const limit = step.dir === 1 ? info.lengthM - margin : margin;
  const stopS = !sig ? limit : step.dir === 1 ? Math.min(sig.s - 4, limit) : Math.max(sig.s + 4, limit);
  let requestDistance = distance + (stopS - s) * step.dir;
  // A through train may need the exit route before the platform departure
  // signal starts braking it. Move only the request point. A refused request
  // still uses the actual outer stop and fouling limit in either direction.
  if (ahead && atIndex > 0) {
    const previous = leg.steps[atIndex - 1];
    const departure = buildMapLookups(state.map).signalsByEdgeDir
      .get(previous.edgeId + '|' + previous.dir)?.find(f => f.requestThroughExit);
    if (departure) {
      const approach = network.segments.edges.get(previous.edgeId)!;
      const toJoint = previous.dir === 1 ? approach.lengthM - departure.s : departure.s;
      const toGuard = step.dir === 1 ? stopS : info.lengthM - stopS;
      requestDistance -= toJoint + 4 + toGuard;
    }
  }
  return { guard: { guardId: sig?.id, stopEdgeId: at, stopS }, distance: requestDistance };
}

function reselectArrival(state: SimState, c: Consist, geos: RailGeos) {
  if (!isDrop(c) || !c.activeRoute || c.activeRoute.currentLegIndex !== 0) return;
  const net = getRailNetwork(state.map);
  const target = c.externalMission!.targetYardEdgeId;
  if (!target || !net.berths.has(target)) return;
  const view = resourceView(net.graph, railLedger(state));
  const occupied = view.berth(c.id, target);
  if (!occupied.length) return;
  const spans = Object.values(geos).filter((v) => v.consistId !== c.id).flatMap((v) => v.occupiedEdgeSpans);
  const len = computeConsistLength(c.vehicles);
  let best: Consist['activeRoute'] = null;
  let bestCost = Infinity;
  for (const b of net.pools.get(receivingPool)?.berths ?? []) {
    if (b.usableLengthM < len || view.berth(c.id, b.berthId).length) continue;
    const route = planMoveRoute(state.map, compileMapEdges(state.map), c, b.edgeId, undefined, 'move', spans);
    if (!route || route.legs[0].directionMode !== c.activeRoute.legs[0].directionMode ||
        !route.legs.every((l) => targetForLeg(state, c, l))) continue;
    const exit = powerExit(state, c, route.legs.at(-1)!);
    if (exit && route.totalCost + exit.totalCost < bestCost) {
      best = route;
      bestCost = route.totalCost + exit.totalCost;
    }
  }
  if (!best) return occupied;
  c.activeRoute = best;
}

export type RouteCommit = (steps: RouteStep[]) => RouteSetResult;

export function routeAtBoundary(state: SimState, c: Consist, geos: RailGeos, commit?: RouteCommit) {
  if (isPreparing(c) || !c.activeRoute || !c.tasks.length || c.portalExit || !geos[c.id]) return;
  const route = c.activeRoute;
  const geo = geos[c.id];
  if (c.pbs && (c.pbs.taskId !== c.tasks[0].id || c.pbs.leg !== route.currentLegIndex ||
      (commit && c.pbs.stage === 'locked' && !c.pbs.interlocked))) forgetPassage(state, c.id);
  const ledger = railLedger(state);
  const net = getRailNetwork(state.map);
  const current = ledger.reservations.find((r) => r.agentId === c.id);
  const leg = route.legs[route.currentLegIndex];
  const extending = current && !c.externalMission?.platformStop && c.externalMission?.kind === 'through_pass' &&
    net.berths.get(current.berthId)?.poolId === passagePool && route.currentLegIndex === route.legs.length - 1;
  if (current && !extending) return;
  if (c.pbs?.retryAt && state.simTimeSec < c.pbs.retryAt) return;
  if (!current && deferToPassenger(state, c)) return;
  const { guard, distance } = protection(state, c, geo, extending ? current.berthId : undefined);
  if (extending) {
    if (distance > pbsLookaheadM(c)) return;
    c.pbs = { ...c.pbs!, stage: 'exit', exiting: true };
  }
  const owned = net.corridorByEdge.get(leg.stopEdgeId);
  // A controlled reposition wholly inside an already occupied corridor
  // consumes no new berth. Keep the work limit exclusive in the panel.
  if (!c.externalMission && owned && commit &&
      leg.steps.every((s) => net.corridorByEdge.get(s.edgeId) === owned)) {
    if (state.lockedRoutes.some((r) => r.consistId === c.id && r.destEdgeId === leg.stopEdgeId)) return;
    const start = leg.steps.find((s) => s.edgeId === (leg.directionMode === 'forward' ? c.chain[0].edgeId : geo.tailEdgeId));
    if (!start) return;
    const view = resourceView(net.graph, ledger);
    const path = findPath(net.graph, {
      start: { firstEdgeId: start.edgeId, nodeId: getEntryNodeId(buildMapLookups(state.map).edgeMap.get(start.edgeId)!, start.dir) },
      target: { edgeId: leg.stopEdgeId }, atomic: true,
      accept: (s) => net.corridorByEdge.get(s.edgeId) === owned && !view.section(c.id, s).length,
    });
    if (path && commit(pathSteps(state, path)).ok) {
      c.pbs = { taskId: c.tasks[0].id, leg: route.currentLegIndex, stage: 'locked', interlocked: true };
      syncRailOccupancy(state, geos);
    } else {
      blocked(c, 'throat_conflict', [], state.simTimeSec);
      Object.assign(c.pbs!, guard);
    }
    return;
  }
  if (!c.pbs || c.pbs.stage === 'waiting' && !current) {
    const reason = admitRailIntent(state, c, geo);
    if (reason === 'yield_for_priority') return;
    if (reason && !c.pbs) blocked(c, reason, [], state.simTimeSec);
    if (reason && Math.abs(c.speed) < 0.05) return;
  }
  const leavingPlatform = c.externalMission?.platformStop && c.externalMission.phase === 'departing';
  if (!leavingPlatform && distance > pbsLookaheadM(c)) {
    if (c.pbs) Object.assign(c.pbs, guard);
    return;
  }

  const previous = c.activeRoute;
  const fail = (reason: BlockReason, waits: WaitEdge[]) => {
    c.activeRoute = previous;
    blocked(c, reason, waits, state.simTimeSec);
    Object.assign(c.pbs!, guard);
  };
  const noPlace = reselectArrival(state, c, geos);
  if (noPlace) return fail('pool_full', noPlace);
  const req = buildRailRequest(state, c, geo);
  if (!req) return fail('unreachable', []);
  const work = draft(ledger, c.id);
  const actives: Record<string, string> = {};
  for (const n of state.map.nodes) {
    if (n.kind === 'switch') actives[n.id] = nodeRoutes(n)[activeIndex(state.switches[n.id])].id;
  }
  const result = requestPbsThroatPassage(net.graph, work, { ...req, activeRoutes: actives });
  if (!result.ok) return fail(result.reason, result.waits);
  const steps = pathSteps(state, result.plan);
  // The electrical interlocking validates the candidate before any ledger
  // write. In manual stages no switches or signals are operated automatically.
  if (commit) {
    const lock = commit(steps);
    if (!lock.ok) {
      const id = lock.conflict?.blockingConsistId;
      return fail('throat_conflict', id ? [{
        waiter: c.id, holder: id, resource: lock.conflict?.edgeId ?? lock.conflict?.nodeId ?? 'interlocking',
      }] : []);
    }
  }
  state.dispatch = work;
  applyPath(state, c, req, result.plan);
  if (isDrop(c) && c.tasks[0].type === 'move') {
    const dest = c.activeRoute.legs.at(-1)!.stopEdgeId;
    c.tasks[0].targetEdgeId = c.externalMission!.targetYardEdgeId = dest;
    const notice = state.externalTrains.find((n) => n.consistId === c.id);
    if (notice) notice.targetYardEdgeId = dest;
  }
  c.pbs = { taskId: c.tasks[0].id, leg: c.activeRoute.currentLegIndex, stage: 'locked',
    berthId: result.plan.berthId!, exiting: req.target.poolId.startsWith('portal/'), interlocked: !!commit };
  c.arsBlockReason = undefined;
  c.arsConflict = undefined;
}

export function canAutomate(state: SimState, c: Consist) {
  return state.interlockingMode === 'stage2_interlocking' && state.upgrades.arsAutoRouting &&
    (c.controlMode === 'external_ai' ? state.arsMainlineEnabled : state.arsShuntingEnabled);
}

/** Rebuild only legacy records. Modern snapshots carry exact lock cursors and retry times. */
export function restoreRailSchedule(state: SimState) {
  if (state.dispatch) return;
  hydrateRailLedger(state);
  const ledger = railLedger(state);
  for (const c of state.consists) {
    if (isPreparing(c) || !c.activeRoute || c.dispatched || c.derailed || !c.tasks.length) continue;
    const geo = evaluateConsistGeometry(c, compileMapEdges(state.map));
    const request = buildRailRequest(state, c, geo);
    if (!request) continue;
    const reservation = ledger.reservations.find((r) => r.agentId === c.id);
    if (reservation) {
      reservation.nextTarget = reservation.berthId.startsWith('portal/') ? null : request.nextTarget ?? null;
    } else if (!c.holdSignal && (c.externalMission || canAutomate(state, c))) {
      const result = requestPoolIntent(getRailNetwork(state.map).graph, ledger, request);
      if (!result.ok) blocked(c, result.reason, result.waits, state.simTimeSec);
      else c.pbs = { taskId: c.tasks[0].id, leg: c.activeRoute.currentLegIndex,
        stage: 'intent', berthId: result.plan.berthId! };
    }
  }
}
