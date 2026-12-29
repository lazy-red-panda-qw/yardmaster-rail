import type { CompiledEdge, Consist, SimState } from './types';
import { bodyOffsets } from '../rolling-stock/geometry';
import { walkBackwardAlongChain } from './geometry';
import { getVehicleMassTons, resolveVehicleSpec, type ConsistPhysicsProfile } from './rollingStock';
import { buildMapLookups, getEdgeMinCurveRadiusM, getEntryNodeId } from './topology';
import { transitionRoute } from './trackwork';
import { postLedger } from './economy';

export const PIPE_KPA = 500;
export const AIR_HOLD_SEC = 35;
export const CUT_SEC = 3;
export const ROLLAWAY_MPS = 0.2;
export const isPowered = (c: Consist) => c.vehicles.some((v) => v.isLocomotive);
export const isPreparing = (c: Consist) =>
  !!c.pendingCut || c.brakePrepState === 'charging' || (c.securementState === 'chocked' && isPowered(c));

export function hydrateBrakes(c: Consist) {
  if (isPowered(c)) {
    c.brakePrepState ??= 'ready';
    c.pipePressureKpa ??= PIPE_KPA;
  } else {
    c.securementState ??= Math.abs(c.speed) > 0.01 ? 'unsecured' : 'chocked';
    if (c.securementState === 'air_holding' && c.airUntilSec === undefined) c.securementState = 'chocked';
  }
}

export function chargeDuration(cars: number, mainline: boolean, powerKw: number) {
  const seconds = mainline ? Math.min(32, 12 + 1.2 * cars) : Math.min(18, 5 + cars);
  return seconds / (powerKw >= 2000 ? 1.25 : 1);
}

export function connectAir(state: SimState, c: Consist, attached: Consist) {
  const pump = c.vehicles.filter((v) => v.isLocomotive).reduce((max, v) =>
    Math.max(max, v.powerKw ?? resolveVehicleSpec(v, state).powerKw ?? 0), 0);
  const mainline = c.externalMission?.kind === 'outbound_pickup';
  const count = (mainline ? c : attached).vehicles.filter((v) => !v.isLocomotive).length;
  const seconds = chargeDuration(count, mainline, pump);
  // Initial equalisation model: each newly connected vehicle adds one empty pipe volume.
  const existing = c.vehicles.length - attached.vehicles.length;
  const initialKpa = (c.pipePressureKpa ?? PIPE_KPA) * existing / c.vehicles.length;
  c.brakePrepState = 'charging';
  c.pipePressureKpa = initialKpa;
  c.charging = { start: state.simTimeSec, seconds, initialKpa };
  if (attached.securementState === 'chocked' ||
      (!attached.securementState && !isPowered(attached))) c.securementState = 'chocked';
  if (c.manualThrottle !== undefined) c.manualThrottle = 0;
}

export function stepCharge(state: SimState, c: Consist) {
  const prep = c.charging;
  if (!prep) return;
  const fraction = Math.min(1, Math.max(0, (state.simTimeSec - prep.start) / prep.seconds));
  c.pipePressureKpa = prep.initialKpa + fraction * (PIPE_KPA - prep.initialKpa);
  if (fraction < 1 - 1e-9) return;
  c.pipePressureKpa = PIPE_KPA;
  c.brakePrepState = 'ready';
  if (!prep.keepChocks) c.securementState = undefined;
  c.charging = undefined;
  c.waitReason = undefined;
  state.dispatchTick = undefined;
}

export function isRollingAway(c: Consist) {
  return !c.kick && !c.derailed && !c.dispatched && !isPowered(c) && c.securementState === 'unsecured' &&
    Math.abs(c.speed) > ROLLAWAY_MPS;
}

export function setSecurement(state: SimState, c: Consist, action: 'chock' | 'remove' | 'vent' | 'retain') {
  if (state.consists.some((v) => v.kick?.contactId === c.id)) return false;
  if (c.kick || c.derailed || c.dispatched || c.pendingCut || c.manualThrottle || Math.abs(c.speed) > 0.001) return false;
  if (isPowered(c)) {
    if (c.controlMode === 'external_ai' || c.securementState !== 'chocked') return false;
    if (action === 'retain' && c.charging) c.charging.keepChocks = true;
    else if (action === 'remove') c.securementState = undefined;
    else return false;
    return true;
  }
  c.speed = 0;
  if (action === 'chock') {
    c.securementState = 'chocked';
  } else if (action === 'remove' && c.securementState === 'chocked') {
    c.securementState = 'air_holding';
    c.airUntilSec = state.simTimeSec + AIR_HOLD_SEC;
  } else if (action === 'vent' && c.securementState === 'air_holding') {
    c.securementState = 'unsecured';
  } else return false;
  if (c.securementState !== 'air_holding') c.airUntilSec = undefined;
  return true;
}

export function setManualThrottle(c: Consist, percent: number | undefined) {
  if (c.controlMode === 'external_ai' || !isPowered(c) || c.derailed || c.dispatched || c.pendingCut) return false;
  if (c.kick && (!c.kick.manual || percent === undefined)) return false;
  if (percent !== undefined && (!Number.isFinite(percent) || percent < 0 || percent > 100)) return false;
  if (percent && (!c.activeRoute || c.holdSignal)) return false;
  c.manualThrottle = percent;
  if (!percent) c.dragWarning = undefined;
  return true;
}

/** Positive grade is uphill towards the A coupler. Weight each vehicle at
 * its centre, including the edge orientation after a reverse traversal. */
export function consistGrade(state: SimState, c: Consist, tracks: Record<string, CompiledEdge>) {
  const first = c.chain[0];
  const edge = tracks[first.edgeId].edge;
  if (c.chain.length === 1 && edge.gradeStartS == null && edge.gradeEndS == null) {
    return first.dir * (edge.gradePermille ?? 0);
  }
  if (!c.chain.some((e) => tracks[e.edgeId].edge.gradePermille)) return 0;
  let offset = 0, tons = 0, weighted = 0;
  for (const [i, v] of c.vehicles.entries()) {
    const car = bodyOffsets(v, offset, c.vehicles[i + 1]);
    const p = walkBackwardAlongChain(c.chain, c.headS, car.center, tracks);
    const mass = getVehicleMassTons(v, state);
    const e = tracks[p.edgeId].edge;
    if (p.s >= (e.gradeStartS ?? 0) && p.s <= (e.gradeEndS ?? Infinity)) {
      weighted += mass * p.dir * (e.gradePermille ?? 0);
    }
    tons += mass;
    offset = car.next;
  }
  return weighted / tons;
}

function curveGrade(state: SimState, c: Consist, tracks: Record<string, CompiledEdge>) {
  let curve = 0;
  for (const [i, seg] of c.chain.entries()) {
    const track = tracks[seg.edgeId];
    curve = Math.max(curve, 600 / Math.max(50, getEdgeMinCurveRadiusM(track)));
    const next = c.chain[i + 1];
    if (!next) break;
    const node = buildMapLookups(state.map).nodeMap.get(getEntryNodeId(track.edge, seg.dir));
    if (node?.kind !== 'switch') continue;
    const route = transitionRoute(node, next.edgeId, seg.edgeId);
    if (route) {
      // Factor multiplies curve resistance; an idealised straight chord
      // still carries the extra resistance of its diverging switch.
      curve += Math.max(1, curve) * Math.max(0, route.curveResistanceFactor - 1);
    }
  }
  return curve;
}

/** Return signed displacement. Static friction holds until the starting
 * threshold is exceeded. Rolling resistance can stop but never reverse a cut. */
export function coastCut(state: SimState, c: Consist, tracks: Record<string, CompiledEdge>, dt: number) {
  if (c.securementState === 'air_holding' && state.simTimeSec + 1e-8 >= c.airUntilSec!) {
    c.securementState = 'unsecured';
    dt = Math.max(0, Math.min(dt, state.simTimeSec - c.airUntilSec!));
    c.airUntilSec = undefined;
  }
  if (c.securementState !== 'unsecured') {
    c.speed = 0;
    return 0;
  }
  const downhill = -consistGrade(state, c, tracks);
  if (!c.speed && Math.abs(downhill) <= 1.8) return 0;
  const curve = curveGrade(state, c, tracks);
  if (!c.speed && Math.abs(downhill) <= 1.8 + curve) return 0;
  const v = c.speed;
  const sign = Math.sign(v || downhill);
  const wind = c.kick ? 0.0005 * v * v / c.kick.massTons : 0;
  const acceleration = 0.00981 * (downhill - sign * (1.5 + curve + 0.025 * Math.abs(v))) - sign * wind;
  const next = v + acceleration * dt;
  if (next * sign <= 0) {
    c.speed = 0;
    return acceleration ? -v * v / (2 * acceleration) : 0;
  }
  c.speed = next;
  return (v + next) * dt / 2;
}

// Drag load in kN. Wear is booked only on actual wheel travel (kN m = kJ).
export function dragForce(c: Consist, physics: ConsistPhysicsProfile) {
  if (!c.manualThrottle) return 0;
  const shoe = c.securementState === 'chocked' ? 0.72 : 0;
  const brake = c.charging ? 0.62 * (1 - (c.pipePressureKpa ?? 0) / PIPE_KPA) + 0.15 : 0;
  const adhesionKn = 0.9 * physics.totalMassTons - 0.32 * physics.payloadTons;
  return Math.min(physics.maxTractiveEffortKn, adhesionKn) * Math.min(0.96, shoe + brake);
}

export function bookDrag(state: SimState, c: Consist, force: number, moved: number) {
  if (force && moved) postLedger(state, 'wheelWearCost', -Math.abs(moved) * force * 0.24,
    c.name + (c.securementState === 'chocked' ? ' 带鞋擦伤' : ' 带闸擦伤'));
}
