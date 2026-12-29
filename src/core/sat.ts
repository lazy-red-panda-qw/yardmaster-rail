import { OBB, Pose, Vec2, Vehicle } from './types';

import { OBB_LENGTH_SCALE, OBB_WIDTH_SCALE } from '../rolling-stock/geometry';
export { OBB_LENGTH_SCALE, OBB_WIDTH_SCALE } from '../rolling-stock/geometry';

export function createVehicleOBB(pose: Pose, vehicle: Vehicle): OBB {
  return {
    cx: pose.x,
    cy: pose.y,
    halfLength: (vehicle.length * OBB_LENGTH_SCALE) * 0.5,
    halfWidth: (vehicle.width * OBB_WIDTH_SCALE) * 0.5,
    angle: pose.angle,
  };
}

export function getOBBCorners(obb: OBB): [Vec2, Vec2, Vec2, Vec2] {
  const cos = Math.cos(obb.angle);
  const sin = Math.sin(obb.angle);
  const lx = cos * obb.halfLength;
  const ly = sin * obb.halfLength;
  const wx = -sin * obb.halfWidth;
  const wy = cos * obb.halfWidth;

  return [
    { x: obb.cx + lx + wx, y: obb.cy + ly + wy },
    { x: obb.cx + lx - wx, y: obb.cy + ly - wy },
    { x: obb.cx - lx - wx, y: obb.cy - ly - wy },
    { x: obb.cx - lx + wx, y: obb.cy - ly + wy },
  ];
}

export interface SATResult {
  overlapped: boolean;
  depth: number;
  contact: Vec2;
}

/**
 * 2D Separating Axis Theorem test between two Oriented Bounding Boxes.
 */
export function testOBBOverlap(a: OBB, b: OBB): SATResult {
  // Fast bounding-circle early-out
  const rA = Math.hypot(a.halfLength, a.halfWidth);
  const rB = Math.hypot(b.halfLength, b.halfWidth);
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  if (dx * dx + dy * dy > (rA + rB) * (rA + rB)) {
    return { overlapped: false, depth: 0, contact: { x: 0, y: 0 } };
  }

  const cornersA = getOBBCorners(a);
  const cornersB = getOBBCorners(b);

  const cosA = Math.cos(a.angle);
  const sinA = Math.sin(a.angle);
  const cosB = Math.cos(b.angle);
  const sinB = Math.sin(b.angle);

  const axes: Vec2[] = [
    { x: cosA, y: sinA },
    { x: -sinA, y: cosA },
    { x: cosB, y: sinB },
    { x: -sinB, y: cosB },
  ];

  let minOverlap = Infinity;

  for (let i = 0; i < 4; i++) {
    const ax = axes[i].x;
    const ay = axes[i].y;

    let minA = Infinity;
    let maxA = -Infinity;
    for (let j = 0; j < 4; j++) {
      const p = cornersA[j].x * ax + cornersA[j].y * ay;
      if (p < minA) minA = p;
      if (p > maxA) maxA = p;
    }

    let minB = Infinity;
    let maxB = -Infinity;
    for (let j = 0; j < 4; j++) {
      const p = cornersB[j].x * ax + cornersB[j].y * ay;
      if (p < minB) minB = p;
      if (p > maxB) maxB = p;
    }

    const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
    if (overlap <= 0) {
      return { overlapped: false, depth: 0, contact: { x: 0, y: 0 } };
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
    }
  }

  return {
    overlapped: true,
    depth: minOverlap,
    contact: { x: (a.cx + b.cx) * 0.5, y: (a.cy + b.cy) * 0.5 },
  };
}
