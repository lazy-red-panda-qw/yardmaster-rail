import { bogieInset } from '../rolling-stock/geometry';
import { findPath, type PassageRequest, type PoolTarget } from './dispatch';
import { compileMapEdges, computeConsistLength, getConsistEndpoints, walkBackwardAlongChain, COUPLER_GAP } from './geometry';
import { getEntryNodeId, getExitNodeId, getFoulingTopology, getNodeEntryFoulingDistance, getRouteLockedEdgeIds } from './topology';
import { getRailNetwork } from './railTopology';
import { coastCut, isPowered, isPreparing } from './brakes';
import { computeConsistPhysics, getVehicleMassTons } from './rollingStock';
import type { CompiledEdge, Consist, RouteStep, SimState, Vehicle, YardMapData } from './types';

export const MAX_KICK_MPS = 5;
export const SKATE_DECEL = 0.72;
export interface KickOptions {
  count: number;
  edgeId: string;
  targetS?: number;
  targetId?: string;
  manual?: boolean;
}
export interface KickMotion {
  phase: 'pushing' | 'rolling' | 'braking';
  count: number;
  manual: boolean;
  releaseS: number;
  launchMps: number;
  massTons: number;
  eventS: number;
  skateS?: number;
  contactId?: string;
  autoSkate?: boolean;
}
export interface KickForecast {
  edgeId: string;
  s: number;
  speed: number;
  impactMps?: number;
  mergedStopS?: number;
  distance: number;
  reached: boolean;
}
export interface KickOverlay {
  motion: KickMotion;
  steps: RouteStep[];
  forecast: KickForecast;
}
export interface KickPlan extends KickOverlay {
  pushForward: boolean;
  request: PassageRequest;
}

export function kickBerth(map: YardMapData, edgeId: string) {
  const b = getRailNetwork(map).berths.get(edgeId);
  if (!b || b.roles.includes('passenger_platform') ||
      !b.roles.some((r) => r === 'classification' || r === 'arrival_departure')) return;
  return b;
}

export function setTargetSkate(state: SimState, edgeId: string, s?: number) {
  const b = kickBerth(state.map, edgeId);
  if (!b || state.lockedRoutes.some((r) => getRouteLockedEdgeIds(r).includes(edgeId)) ||
      state.consists.some((c) => c.kick && c.activeRoute?.legs[0].stopEdgeId === edgeId)) return false;
  if (s == null) {
    if (state.skates) delete state.skates[edgeId];
    return true;
  }
  if (!Number.isFinite(s) || s < b.sMin + 1 || s > b.sMax - 1 ||
      state.consists.some((c) => !c.dispatched && c.chain.some((v) => v.edgeId === edgeId))) return false;
  (state.skates ??= {})[edgeId] = s;
  return true;
}

export function kickMass(state: SimState, cars: Vehicle[]) {
  return cars.reduce((m, v) => m + getVehicleMassTons(v, state), 0);
}

export function kickCars(c: Consist, count: number) {
  if (!Number.isInteger(count) || count < 1 || count >= c.vehicles.length || !isPowered(c)) return;
  const forward = !c.vehicles[0].isLocomotive;
  const cars = forward ? c.vehicles.slice(0, count) : c.vehicles.slice(-count).reverse();
  if (cars.some((v) => v.isLocomotive || v.kind === 'passenger_coach')) return;
  return { forward, cars };
}

// Both the live cut and the private prediction copy point A-end first.
// Resolve wheel / coupler crossings inside a tick instead of skipping a shoe.
export function kickStep(state: SimState, cut: Consist, tracks: Record<string, CompiledEdge>,
  targetEdgeId: string, dt: number) {
  const m = cut.kick!;
  const before = cut.speed;
  if (m.phase === 'braking') {
    const t = Math.min(dt, before / SKATE_DECEL);
    cut.speed = Math.max(0, before - SKATE_DECEL * dt);
    return { distance: (before + cut.speed) * t / 2, contact: false };
  }
  const distance = coastCut(state, cut, tracks, dt);
  const step = cut.chain[0];
  if (step.edgeId === targetEdgeId && (m.skateS != null || m.contactId)) {
    const toEvent = (m.eventS - cut.headS) * step.dir;
    if (toEvent >= -1e-6 && toEvent <= distance + 1e-8) {
      const fraction = distance > 0 ? Math.max(0, toEvent / distance) : 0;
      cut.speed = Math.sqrt(Math.max(0, before ** 2 + fraction * (cut.speed ** 2 - before ** 2)));
      if (!m.contactId) m.phase = 'braking';
      return { distance: Math.max(0, toEvent), contact: !!m.contactId };
    }
  }
  return { distance, contact: false };
}

/** Deterministic fixed-step dry run. Only the ghost's kinematics change.
 * Includes front wheel inset, grade by vehicle, curved routes and air drag. */
export function predictKickTrajectory(state: SimState, cars: Vehicle[], steps: RouteStep[], motion: KickMotion,
  speed = motion.launchMps, startS = motion.releaseS): KickForecast {
  const tracks = compileMapEdges(state.map);
  const length = computeConsistLength(cars);
  const ghost: Consist = {
    id: 'prediction', name: '', vehicles: cars, chain: [steps[0]], headS: startS, speed,
    kick: { ...motion, phase: 'rolling' }, securementState: 'unsecured', activeRoute: null,
    tasks: [], reversingTimerSec: 0, aiState: 'idle', maxSpeedMps: MAX_KICK_MPS, accelMps2: 0,
    decelMps2: 0, derailed: false,
  };
  let index = 0, distance = 0;
  const end = steps.at(-1)!.edgeId;
  const result = (reached: boolean, impactMps?: number): KickForecast => ({
    edgeId: ghost.chain[0].edgeId, s: ghost.headS, speed: ghost.speed, distance, reached, impactMps,
  });
  for (let i = 0; i < 24_000 && ghost.speed > 1e-8; i++) {
    const move = kickStep(state, ghost, tracks, end, 0.05);
    if (move.distance < 0) return result(false);
    distance += move.distance;
    let remaining = move.distance;
    while (remaining > 1e-7) {
      const seg = steps[index], track = tracks[seg.edgeId];
      const avail = seg.dir > 0 ? track.length - ghost.headS : ghost.headS;
      ghost.headS += seg.dir * Math.min(avail, remaining);
      if (remaining <= avail) break;
      if (++index === steps.length) return result(false);
      remaining -= avail;
      const next = steps[index];
      ghost.chain.unshift(next);
      ghost.headS = next.dir > 0 ? 0 : tracks[next.edgeId].length;
    }
    if (ghost.chain.length > 1) {
      const tail = walkBackwardAlongChain(ghost.chain, ghost.headS, length, tracks);
      ghost.chain.length = tail.chainIndex + 1;
    }
    if (move.contact) return result(true, ghost.speed);
  }
  return result(ghost.kick!.phase === 'braking' && ghost.speed < 1e-8);
}

// Check the far end as well as the incoming coupler. An unbraked target
// must have enough free track for both cuts to run out their momentum.
export function kickFits(state: SimState, steps: RouteStep[], motion: KickMotion,
  cars: Vehicle[], forecast: KickForecast) {
  const last = steps.at(-1)!;
  const b = kickBerth(state.map, last.edgeId);
  if (!b || !forecast.reached || forecast.edgeId !== last.edgeId) return false;
  const rear = forecast.s - last.dir * computeConsistLength(cars);
  if (Math.min(rear, forecast.s) < b.sMin || Math.max(rear, forecast.s) > b.sMax) return false;
  if (!motion.contactId) return true;
  const target = state.consists.find((v) => v.id === motion.contactId && !v.dispatched);
  if (!target || target.derailed || Math.abs(target.speed) > 0.001 || forecast.impactMps == null) return false;
  const ends = getConsistEndpoints(target, compileMapEdges(state.map));
  const flip = ends.aEnd.dir === -last.dir;
  const near = flip ? ends.aEnd : ends.bEnd;
  const far = flip ? ends.bEnd : ends.aEnd;
  if (near.edgeId !== last.edgeId || far.edgeId !== last.edgeId ||
      Math.abs(near.s - last.dir * COUPLER_GAP - motion.eventS) > 0.01) return false;
  if (forecast.impactMps > 4) return true; // live collision branch stops both groups
  const total = motion.massTons + kickMass(state, target.vehicles);
  const v = forecast.impactMps * motion.massTons / total;
  const merged = [...(flip ? [...target.vehicles].reverse() : target.vehicles), ...cars];
  if (target.securementState === 'unsecured') {
    const end = predictKickTrajectory(state, merged, [last],
      { ...motion, massTons: total, contactId: undefined, skateS: undefined }, v, far.s);
    if (end.speed > 1e-6) return false;
    forecast.mergedStopS = end.s;
  } else forecast.mergedStopS = far.s + last.dir * v * v / (2 * SKATE_DECEL);
  return forecast.mergedStopS >= b.sMin + 0.1 && forecast.mergedStopS <= b.sMax - 0.1;
}

export function planKick(state: SimState, power: Consist, options: KickOptions): KickPlan | string {
  const { edgeId, count, targetId } = options;
  const b = kickBerth(state.map, edgeId);
  if (!b) return '请选择编组线或货运到发线';
  const group = kickCars(power, count);
  if (!group || power.controlMode === 'external_ai' || power.derailed || power.dispatched ||
      power.holdSignal || isPreparing(power) || power.tasks.length || Math.abs(power.speed) > 0.01) {
    return '请先停稳、完成试风并选择机车外端的货车';
  }
  const { cars, forward } = group;
  const tracks = compileMapEdges(state.map);
  const ends = getConsistEndpoints(power, tracks);
  const lead = forward ? ends.aEnd : ends.bEnd;
  const approach = tracks[lead.edgeId];
  const massTons = kickMass(state, cars);
  const length = computeConsistLength(cars);
  const occupant = targetId ? state.consists.find((v) => v.id === targetId && !v.dispatched) : undefined;
  if (targetId && (!occupant || isPowered(occupant) || occupant.kick || occupant.derailed ||
      Math.abs(occupant.speed) > 0.001 || occupant.chain.some((step) => step.edgeId !== edgeId))) return '目标须为股道内已停稳的无动力车组';
  const net = getRailNetwork(state.map);
  const start = { firstEdgeId: lead.edgeId, s: lead.s, nodeId: getEntryNodeId(approach.edge, lead.dir) };
  const target: PoolTarget = { poolId: b.poolId, entries: b.entryDirections.map((direction) => ({ berthId: edgeId, direction })) };
  const request: PassageRequest = { agentId: power.id, agentLengthM: length, start, target, speedMps: MAX_KICK_MPS };
  const path = findPath(net.graph, { ...request, atomic: true });
  if (!path || path.sections.some((v) => v.reversal)) return '须在牵出线重新定位，使货车端可直接推进至目标股道';
  const steps = path.sections.map((v) => ({ edgeId: v.edgeId, dir: v.direction }));
  if (steps[0].dir !== lead.dir || new Set(steps.map((x) => x.edgeId)).size !== steps.length ||
      steps.some((p) => net.boundary.has(p.edgeId))) return '溜放路径不能折返或经过边界';
  const dir = steps.at(-1)!.dir;
  target.entries = [{ berthId: edgeId, direction: dir }];
  const existing = state.skates?.[edgeId];
  if (targetId && existing != null) return '请先撤掉目标股道的制动铁鞋';
  const inset = bogieInset(cars[0]);
  const brakeDistance = 1 / (2 * SKATE_DECEL);
  const nominal = options.targetS ?? (b.sMin + b.sMax + dir * length) / 2;
  const skateS = occupant ? undefined : existing ?? nominal - dir * (inset + brakeDistance);
  let eventS = (skateS ?? 0) + dir * inset;
  if (occupant) {
    const ends = getConsistEndpoints(occupant, tracks);
    const at = ends.aEnd.dir === -dir ? ends.aEnd : ends.bEnd;
    eventS = at.s - dir * COUPLER_GAP;
    target.contact = { berthId: edgeId, direction: dir, occupantId: occupant.id };
  }
  const stopS = occupant ? eventS : eventS + dir * brakeDistance;
  if (!Number.isFinite(stopS) || Math.min(stopS, stopS - dir * length) < b.sMin ||
      Math.max(stopS, stopS - dir * length) > b.sMax ||
      (skateS != null && (skateS < b.sMin || skateS > b.sMax))) return '停车点或车尾超出警冲标内方，请调整落点';
  target.stopS = stopS;
  const junction = getExitNodeId(approach.edge, lead.dir);
  const foul = getNodeEntryFoulingDistance(getFoulingTopology(state.map, tracks), lead.edgeId, junction);
  const retained = forward ? power.vehicles.slice(count) : power.vehicles.slice(0, -count);
  const brake = computeConsistPhysics(retained, state).serviceDecelMps2;
  const margin = Math.max(4, foul + 3 + MAX_KICK_MPS ** 2 / (2 * brake) - length);
  const available = steps.length === 1 ? (eventS - lead.s) * dir : lead.dir > 0 ? approach.length - lead.s : lead.s;
  const push = steps.length === 1 ? Math.min(32, available * 0.4) : available - margin;
  if (push < 1) return '推进距离不足，请退回牵出线';
  const releaseS = lead.s + lead.dir * push;
  const motion: KickMotion = { phase: 'pushing', count, manual: !!options.manual, releaseS, launchMps: 0,
    massTons, eventS, contactId: targetId, skateS, autoSkate: !occupant && existing == null };
  // Aim for 1 m/s at either the stationary coupler or the first wheel
  // touching the shoe. Both cases have monotone impact speed vs launch speed.
  const aim: KickMotion = { ...motion, contactId: targetId ?? 'skate' };
  let lo = 0, hi = MAX_KICK_MPS;
  for (let i = 0; i < 14; i++) {
    const speed = (lo + hi) / 2;
    const trial = predictKickTrajectory(state, cars, steps, aim, speed);
    if (trial.impactMps == null || trial.impactMps < 1) lo = speed;
    else hi = speed;
  }
  motion.launchMps = hi;
  const forecast = predictKickTrajectory(state, cars, steps, motion);
  if (!kickFits(state, steps, motion, cars, forecast) || (forecast.impactMps ?? 0) > 1.4) {
    return '18 km/h 内无法安全到达，请缩短溜放距离或另选股道';
  }
  return { motion, pushForward: forward, steps, request, forecast };
}
