import type { CompiledEdge, Vec2 } from '../core';
import { offsetPoint, sampleAtDist, type OutwardSample } from './turnoutPrimitives';

export interface PointMachine {
  standPos: Vec2;
  standAngle: number;
  standSide: 1 | -1;
  /** Drawing scale. Zero denotes a drive within the bearer, with no lineside cabinet. */
  standScale: number;
  standAttachment: Vec2;
}

// Reserve the union of both upgrade states, including the electrical conduit,
// selected outline and full sweep of the weighted lever. Local +y faces out.
export const driveEnvelope = { halfLength: 1.36, inward: 0.73, outward: 1.39 };

type Segment = { a: Vec2; b: Vec2 };

// Separating axes for the segment and the padded, oriented equipment rectangle.
// Testing segments also catches a long chord with both endpoints outside.
function intrudes({ a, b }: Segment, box: PointMachine, clearance: number): boolean {
  const { standPos: p, standSide: side, standScale: scale, standAngle } = box;
  const cos = Math.cos(standAngle), sin = Math.sin(standAngle);
  const dx = (b.x-a.x)/2, dy = (b.y-a.y)/2;
  const mx = a.x + dx - p.x, my = a.y + dy - p.y;
  const { halfLength, inward, outward } = driveEnvelope;
  const x = mx*cos + my*sin;
  const y = side*(my*cos - mx*sin) - (outward-inward)*scale/2;
  const u = dx*cos + dy*sin, v = side*(dy*cos - dx*sin);
  const w = halfLength*scale + clearance;
  const h = (outward+inward)*scale/2 + clearance;
  return Math.abs(x) <= w + Math.abs(u) && Math.abs(y) <= h + Math.abs(v)
    && Math.abs(x*v-y*u) <= w*Math.abs(v) + h*Math.abs(u);
}

export function placePointMachine(
  straight: OutwardSample[], diverging: OutwardSample[], divSide: 1 | -1,
  compiled: Record<string, CompiledEdge>, halfWidth: number, halfGauge: number,
  obstacles: Vec2[],
): PointMachine {
  const toe = straight[0];
  const radius = 9 + 2*halfWidth;
  const near = (minX: number, minY: number, maxX: number, maxY: number) =>
    minX <= toe.x+radius && maxX >= toe.x-radius && minY <= toe.y+radius && maxY >= toe.y-radius;
  const segments: Segment[] = [];
  for (const { bbox, samples } of Object.values(compiled)) {
    if (!near(bbox.minX,bbox.minY,bbox.maxX,bbox.maxY)) continue;
    for (let i=1; i<samples.length; i++) {
      const a=samples[i-1], b=samples[i];
      if (near(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.max(a.x,b.x),Math.max(a.y,b.y))) segments.push({a,b});
    }
  }
  const fixed = obstacles.filter(p => near(p.x,p.y,p.x,p.y));
  const sides: (1 | -1)[] = [divSide === 1 ? -1 : 1, divSide];
  for (const scale of [1, 0.8, 0.62, 0.48, 0.38]) {
    for (const side of sides) {
      // Stay alongside the outside stock rail, even on a curved diverging lead.
      const branch = side === divSide ? diverging : straight;
      for (const d of [1.25, 0.65, 1.9, 0.1, 2.5]) {
        const sample = sampleAtDist(branch, d);
        for (const gap of [0.08, 0.2, 0.35]) {
          const distance = halfWidth + driveEnvelope.inward*scale + gap;
          const box: PointMachine = {
            standPos: offsetPoint(sample, side*distance), standAngle: sample.angle, standSide: side,
            standScale: scale, standAttachment: offsetPoint(sample, side*(halfGauge + 0.08)),
          };
          if (segments.some(line => intrudes(line,box,halfWidth + 0.04))) continue;
          if (fixed.some(p => intrudes({a:p,b:p},box,1.4))) continue;
          return box;
        }
      }
    }
  }
  // A very tight imported throat may have no usable shoulder on either side.
  return { standPos: toe, standAngle: toe.angle, standSide: sides[0], standScale: 0, standAttachment: toe };
}
