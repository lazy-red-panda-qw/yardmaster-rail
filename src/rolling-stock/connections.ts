import type { Pose, Vehicle } from '../core/types';
import { couplerReach } from './geometry';

// Express the joint in this car's outward-facing end frame. On a curve
// the chord through a pair of bogies does not pass through the adjacent
// car's coupler. Split the actual gap in proportion to the two shanks.
export function connectionGeometry(car: Vehicle, pose: Pose, neighbor: Vehicle, other: Pose, step: -1 | 1) {
  const sign = -step;
  const x = (other.x - pose.x) * sign;
  const y = (other.y - pose.y) * sign;
  const cos = Math.cos(pose.angle), sin = Math.sin(pose.angle);
  const ux = Math.cos(other.angle - pose.angle), uy = Math.sin(other.angle - pose.angle);
  const gap = couplerReach(car);
  const weight = gap / (gap + couplerReach(neighbor));
  return {
    dx: (x * cos + y * sin - car.length / 2 - ux * neighbor.length / 2) * weight,
    dy: (y * cos - x * sin - uy * neighbor.length / 2) * weight,
    // Interpolate the end normals too, so both hoses meet opposite ports.
    nx: -uy * weight,
    ny: 1 + (ux - 1) * weight,
  };
}
