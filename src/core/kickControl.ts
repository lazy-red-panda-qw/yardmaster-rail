import { requestPbsThroatPassage } from './dispatch';
import type { Consist, ShuntTask, SimState } from './types';
import { compileMapEdges, evaluateConsistGeometry, getConsistEndpoints } from './geometry';
import { getRailNetwork } from './railTopology';
import { railLedger, syncRailOccupancy } from './railLedger';
import { setInterlockedRouteForConsist } from './interlocking';
import { priorityObstruction } from './priority';
import { dispatchReason } from './simCoreBridge';
import { kickCars, kickFits, planKick, predictKickTrajectory, type KickOptions } from './kick';

export function kickPreview(state: SimState, c: Consist) {
  const k = c.kick, leg = c.activeRoute?.legs[0];
  if (!k || k.phase !== 'pushing' || !leg) return;
  const group = kickCars(c, k.count);
  if (!group) return;
  const ends = getConsistEndpoints(c, compileMapEdges(state.map));
  const position = (group.forward ? ends.aEnd : ends.bEnd).s;
  const speed = k.manual ? Math.abs(c.speed) : k.launchMps;
  const startS = k.manual ? position : k.releaseS;
  const forecast = predictKickTrajectory(state, group.cars, leg.steps, k, speed, startS);
  forecast.reached = kickFits(state, leg.steps, k, group.cars, forecast);
  return { steps: leg.steps, motion: { ...k, releaseS: startS }, forecast };
}

/** Validate on a private dispatch ledger. The actual train receives a task
 * only after a full grant and successful switch/track interlocking. */
export function requestKick(state: SimState, id: string, options: KickOptions) {
  const power = state.consists.find((c) => c.id === id);
  if (!power || power.kick || power.activeRoute || state.lockedRoutes.some((r) => r.consistId === id)) {
    return { ok: false, reason: '请先结束当前进路' };
  }
  const plan = planKick(state, power, options);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  const { motion, request, steps, pushForward } = plan;
  const net = getRailNetwork(state.map);
  const tracks = compileMapEdges(state.map);
  const geos = Object.fromEntries(state.consists.filter((v) => !v.dispatched)
    .map((v) => [v.id, evaluateConsistGeometry(v, tracks)]));
  syncRailOccupancy(state, geos);
  const ledger = railLedger(state);
  const draft = { ...ledger, reservations: [...ledger.reservations], intents: [...ledger.intents] };
  const result = requestPbsThroatPassage(net.graph, draft, request);
  if (!result.ok) return { ok: false, reason: dispatchReason(result.reason) };
  if (result.plan.sections.length !== steps.length || result.plan.sections.some((p, i) =>
    p.edgeId !== steps[i].edgeId || p.direction !== steps[i].dir)) {
    return { ok: false, reason: '预估进路暂时有车占用，请等原路径出清' };
  }
  const targetS = request.target.stopS!;
  const taskId = 'kick_' + state.nextId;
  const label = (motion.manual ? '手动溜放' : '自动溜放') + ' · ' + motion.count + ' 节';
  const task: ShuntTask = motion.contactId
    ? { id: taskId, type: 'couple', targetConsistId: motion.contactId, label }
    : { id: taskId, type: 'move', targetEdgeId: options.edgeId, targetS, label };
  const candidate: Consist = {
    ...power, kick: motion, tasks: [task], manualThrottle: motion.manual ? 0 : undefined,
    activeRoute: { currentLegIndex: 0, totalCost: result.plan.costSec, switchbackCount: 0, legs: [{
      directionMode: pushForward ? 'forward' : 'reverse', steps, stopEdgeId: options.edgeId,
      stopS: targetS, isSwitchbackLeg: false,
    }] },
  };
  const priority = priorityObstruction(state, candidate);
  if (priority) return { ok: false, reason: '待避高优客车 · ' + priority.trainNumber };
  const staged = { ...state, consists: state.consists.map((v) => v.id === id ? candidate : v) };
  const lock = setInterlockedRouteForConsist(staged, id, { geos, pbsSteps: steps, isARS: true });
  if (!lock.ok) return { ok: false, reason: lock.reason };
  state.nextId = staged.nextId;
  state.dispatch = draft;
  Object.assign(power, candidate);
  for (const v of kickCars(power, motion.count)!.cars) v.kickVented = true;
  power.pbs = { taskId, leg: 0, stage: 'locked', berthId: options.edgeId, interlocked: true };
  if (motion.skateS != null) (state.skates ??= {})[options.edgeId] = motion.skateS;
  syncRailOccupancy(state, geos);
  return { ok: true, reason: label + ' · 排风松闸，已锁闭溜放进路' };
}

export function transferKick(state: SimState, c: Consist, cut: Consist) {
  const r = railLedger(state).reservations.find((v) => v.agentId === c.id);
  if (!r || !c.pbs || !c.activeRoute || !c.kick) throw new Error('溜放预约缺失');
  r.agentId = cut.id;
  cut.pbs = c.pbs;
  cut.tasks = c.tasks;
  cut.activeRoute = c.activeRoute;
  cut.activeRoute.legs[0].directionMode = 'forward';
  cut.kick = { ...c.kick, phase: 'rolling', launchMps: cut.speed, releaseS: cut.headS };
  cut.aiState = 'moving';
  for (const lock of state.lockedRoutes) {
    if (lock.consistId !== c.id) continue;
    lock.consistId = cut.id;
    lock.label = cut.name + ' · 溜放防护';
  }
  for (const device of Object.values(state.derailers)) {
    if (device.trainId === c.id) device.trainId = cut.id;
  }
  c.tasks = [];
  c.activeRoute = null;
  c.kick = undefined;
  c.pbs = undefined;
  c.waitReason = '提钩完成 · 常用制动';
  if (c.manualThrottle != null) c.manualThrottle = 0;
  const tracks = compileMapEdges(state.map);
  syncRailOccupancy(state, Object.fromEntries(state.consists.filter((v) => !v.dispatched)
    .map((v) => [v.id, evaluateConsistGeometry(v, tracks)])));
}
