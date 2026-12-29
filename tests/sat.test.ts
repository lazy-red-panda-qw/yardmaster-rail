import { describe, expect, it } from 'vitest';
import {
  OBB_LENGTH_SCALE,
  createVehicleOBB,
  testOBBOverlap,
  Vehicle,
} from '../src/core';

const car: Vehicle = {
  id: 'V1',
  code: 'G-1',
  kind: 'gondola',
  length: 14,
  width: 3,
  color: '#5f6e57',
  cargoType: 'coal',
  cargoLoaded: true,
  isLocomotive: false,
  flipped: false,
};

describe('SAT OBB collision detection', () => {
  it('shrinks OBB length by 6% for curve coupler allowance', () => {
    const obb = createVehicleOBB({ x: 0, y: 0, angle: 0 }, car);
    expect(obb.halfLength * 2).toBeCloseTo(14 * OBB_LENGTH_SCALE, 5);
  });

  it('detects overlap on same track and clears separated parallel tracks', () => {
    const a = createVehicleOBB({ x: 0, y: 0, angle: 0 }, car);
    const bHit = createVehicleOBB({ x: 10, y: 0, angle: 0 }, car);
    const bClear = createVehicleOBB({ x: 0, y: 8, angle: 0 }, car);

    expect(testOBBOverlap(a, bHit).overlapped).toBe(true);
    expect(testOBBOverlap(a, bClear).overlapped).toBe(false);
  });

  it('detects fouling sideswipe overlap on converging turnout angle', () => {
    const a = createVehicleOBB({ x: 0, y: 0, angle: 0 }, car);
    const bFouling = createVehicleOBB(
      { x: 4, y: 2.3, angle: (18 * Math.PI) / 180 },
      car
    );
    const res = testOBBOverlap(a, bFouling);
    expect(res.overlapped).toBe(true);
    expect(res.depth).toBeGreaterThan(0);
  });
});
