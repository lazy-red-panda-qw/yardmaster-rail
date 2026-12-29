import type { VehicleDimensions } from './scale';

// A legacy vehicle occupies its body and contributes 30 cm at a joint.
// A measured vehicle already occupies the full distance between couplers.
export const COUPLER_REACH = 0.3;
export const COUPLER_GAP = 2 * COUPLER_REACH;
export const OBB_LENGTH_SCALE = 0.94;
export const OBB_WIDTH_SCALE = 0.96;
type Body = { length: number; dimensions?: VehicleDimensions };

export function occupiedLength(v: Body) {
  return v.dimensions?.overCouplers ?? v.length;
}

export function couplerReach(v: Body) {
  return v.dimensions ? (v.dimensions.overCouplers - v.length) / 2 : COUPLER_REACH;
}

export function jointAllowance(a: Body, b: Body) {
  return (a.dimensions ? 0 : COUPLER_REACH) + (b.dimensions ? 0 : COUPLER_REACH);
}

export function bogieInset(v: Body) {
  return v.dimensions ? (v.length - v.dimensions.bogieCenters) / 2 : Math.min(v.length * 0.18, 2.2);
}

export function bodyOffsets(v: Body, cursor: number, following: Body = v) {
  const start = cursor + (v.dimensions ? couplerReach(v) : 0);
  const end = start + v.length;
  const inset = bogieInset(v);
  return {
    start, end, center: start + v.length / 2,
    frontBogie: start + inset, rearBogie: end - inset,
    next: cursor + (occupiedLength(v) + jointAllowance(v, following)),
  };
}

export function splitOffset(vehicles: readonly Body[], splitIndex: number) {
  let distance = 0;
  for (let i = 0; i < splitIndex; i++) {
    distance += occupiedLength(vehicles[i]);
    if (i + 1 < vehicles.length) distance += jointAllowance(vehicles[i], vehicles[i + 1]);
  }
  return distance;
}

export function computeConsistLength(vehicles: readonly Body[]): number {
  let total = 0;
  for (let i = 0; i < vehicles.length; i++) {
    total += occupiedLength(vehicles[i]);
    if (i > 0) total += jointAllowance(vehicles[i - 1], vehicles[i]);
  }
  return total;
}
