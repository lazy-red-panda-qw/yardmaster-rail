// Composable 4-primitive pure-math turnout geometry engine (ZERO Canvas / DOM imports).
// Single turnouts today are one instance of these 4 primitives; future 3-way turnouts,
// diamond crossings, and double-slip switches compose multiple frog/blade/timber assemblies
// through the shared RailCutoutRegistry and SleeperExclusionRegistry.

import { CompiledEdge, TrackNode, Vec2, YardMapData, sampleEdge } from '../core';
import {
  DETAIL_RAIL_WIDTH_M,
  FLANGEWAY_GAP_M,
  FROG_CENTER_OFFSET_M,
  GUARD_RAIL_WIDTH_M,
  STANDARD_GAUGE_M,
} from './palette';

export interface OutwardSample {
  d: number;
  x: number;
  y: number;
  angle: number; // outward tangent pointing away from switch toe
}

export interface SleeperLine {
  a: Vec2;
  b: Vec2;
}

export type Interval = [number, number];

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length <= 1) return intervals.map((iv) => [iv[0], iv[1]]);
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur[0] <= last[1] + 1e-4) {
      last[1] = Math.max(last[1], cur[1]);
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }
  return merged;
}

/**
 * Maps a branch-relative outward rail side & arc range `[d0, d1]`
 * into canonical edge coordinates `(edgeId, railSide ∈ {1, -1}, [s0, s1])`.
 * Canonical `railSide = +1` is the right-hand side of the edge's native `from -> to` tangent.
 */
export function toCanonicalRailSpan(
  comp: CompiledEdge,
  nodeId: string,
  outSide: 1 | -1,
  dStart: number,
  dEnd: number
): { railSide: 1 | -1; sStart: number; sEnd: number } {
  const fromStart = comp.edge.fromNodeId === nodeId;
  const lo = Math.max(0, Math.min(comp.length, Math.min(dStart, dEnd)));
  const hi = Math.max(0, Math.min(comp.length, Math.max(dStart, dEnd)));
  if (fromStart) {
    return { railSide: outSide, sStart: lo, sEnd: hi };
  }
  return {
    railSide: (outSide === 1 ? -1 : 1) as 1 | -1,
    sStart: comp.length - hi,
    sEnd: comp.length - lo,
  };
}

// ---------------------------------------------------------------------------
// Primitive 1: Rail Cutout & Sleeper Exclusion Registries
// ---------------------------------------------------------------------------

export class RailCutoutRegistry {
  private readonly cutouts = new Map<string, Interval[]>();

  private key(edgeId: string, railSide: 1 | -1): string {
    return `${edgeId}:${railSide}`;
  }

  addCutout(edgeId: string, railSide: 1 | -1, sStart: number, sEnd: number): void {
    const lo = Math.min(sStart, sEnd);
    const hi = Math.max(sStart, sEnd);
    if (hi - lo <= 1e-4) return;
    const k = this.key(edgeId, railSide);
    const arr = this.cutouts.get(k);
    if (arr) arr.push([lo, hi]);
    else this.cutouts.set(k, [[lo, hi]]);
  }

  getMergedCutouts(edgeId: string, railSide: 1 | -1): Interval[] {
    const raw = this.cutouts.get(this.key(edgeId, railSide));
    return raw ? mergeIntervals(raw) : [];
  }

  /** Returns the complement intervals where ordinary steel rails should be drawn (`lineCap='butt'`). */
  getVisibleSpans(edgeId: string, railSide: 1 | -1, edgeLength: number): Interval[] {
    const cuts = this.getMergedCutouts(edgeId, railSide);
    if (cuts.length === 0) return [[0, edgeLength]];
    const spans: Interval[] = [];
    let cursor = 0;
    for (const [c0, c1] of cuts) {
      if (c0 > cursor + 1e-3) {
        spans.push([cursor, Math.min(edgeLength, c0)]);
      }
      cursor = Math.max(cursor, c1);
    }
    if (cursor < edgeLength - 1e-3) {
      spans.push([cursor, edgeLength]);
    }
    return spans;
  }

  countCutoutsForEdge(edgeId: string): number {
    return (
      this.getMergedCutouts(edgeId, 1).length +
      this.getMergedCutouts(edgeId, -1).length
    );
  }
}

export class SleeperExclusionRegistry {
  private readonly zones = new Map<string, Interval[]>();

  addExclusion(edgeId: string, sStart: number, sEnd: number): void {
    const lo = Math.min(sStart, sEnd);
    const hi = Math.max(sStart, sEnd);
    if (hi - lo <= 1e-4) return;
    const arr = this.zones.get(edgeId);
    if (arr) arr.push([lo, hi]);
    else this.zones.set(edgeId, [[lo, hi]]);
  }

  getMergedExclusions(edgeId: string): Interval[] {
    const raw = this.zones.get(edgeId);
    return raw ? mergeIntervals(raw) : [];
  }

  isExcluded(edgeId: string, s: number): boolean {
    const raw = this.zones.get(edgeId);
    if (!raw) return false;
    for (let i = 0; i < raw.length; i++) {
      if (s >= raw[i][0] - 1e-4 && s <= raw[i][1] + 1e-4) return true;
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Sampling helpers
// ---------------------------------------------------------------------------

export function sampleBranchOutward(
  comp: CompiledEdge,
  nodeId: string,
  maxDist: number,
  step = 0.35
): OutwardSample[] {
  const fromStart = comp.edge.fromNodeId === nodeId;
  const limit = Math.min(comp.length, maxDist);
  const out: OutwardSample[] = [];
  for (let d = 0; d <= limit; d += step) {
    const s = fromStart ? d : comp.length - d;
    const p = sampleEdge(comp, s);
    out.push({
      d,
      x: p.x,
      y: p.y,
      angle: fromStart ? p.angle : p.angle + Math.PI,
    });
  }
  const lastD = out[out.length - 1]?.d ?? 0;
  if (limit - lastD > 0.04) {
    const s = fromStart ? limit : comp.length - limit;
    const p = sampleEdge(comp, s);
    out.push({
      d: limit,
      x: p.x,
      y: p.y,
      angle: fromStart ? p.angle : p.angle + Math.PI,
    });
  }
  return out;
}

export function offsetPoint(p: OutwardSample, normalOffset: number): Vec2 {
  const nx = -Math.sin(p.angle);
  const ny = Math.cos(p.angle);
  return { x: p.x + nx * normalOffset, y: p.y + ny * normalOffset };
}

export function sampleAtDist(samples: OutwardSample[], targetD: number): OutwardSample {
  if (samples.length === 0) return { d: 0, x: 0, y: 0, angle: 0 };
  if (targetD <= samples[0].d) return samples[0];
  const last = samples[samples.length - 1];
  if (targetD >= last.d) return last;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].d <= targetD) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const span = b.d - a.d || 1;
  const t = (targetD - a.d) / span;
  let diff = b.angle - a.angle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return {
    d: targetD,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    angle: a.angle + diff * t,
  };
}

export function segmentIntersection(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2
): { pt: Vec2; ta: number; tb: number } | null {
  const dax = a2.x - a1.x;
  const day = a2.y - a1.y;
  const dbx = b2.x - b1.x;
  const dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-8) return null;
  const qx = b1.x - a1.x;
  const qy = b1.y - a1.y;
  const ta = (qx * dby - qy * dbx) / denom;
  const tb = (qx * day - qy * dax) / denom;
  if (ta >= 0 && ta <= 1 && tb >= 0 && tb <= 1) {
    return { pt: { x: a1.x + ta * dax, y: a1.y + ta * day }, ta, tb };
  }
  return null;
}

function buildOffsetPolyline(
  samples: OutwardSample[],
  startD: number,
  endD: number,
  offsetFn: (t: number, d: number) => number,
  step = 0.4
): Vec2[] {
  const maxD = samples[samples.length - 1]?.d ?? 0;
  const s0 = Math.max(0, Math.min(maxD, startD));
  const s1 = Math.max(s0, Math.min(maxD, endD));
  const span = Math.max(1e-5, s1 - s0);
  const out: Vec2[] = [];
  for (let d = s0; d <= s1 + 1e-5; d += step) {
    const dc = Math.min(s1, d);
    const t = (dc - s0) / span;
    out.push(offsetPoint(sampleAtDist(samples, dc), offsetFn(t, dc)));
  }
  return out;
}

function makeOrientedRect(
  center: Vec2,
  angle: number,
  halfLen: number,
  halfWidth: number
): Vec2[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const lx = cos * halfLen;
  const ly = sin * halfLen;
  const wx = -sin * halfWidth;
  const wy = cos * halfWidth;
  return [
    { x: center.x - lx - wx, y: center.y - ly - wy },
    { x: center.x + lx - wx, y: center.y + ly - wy },
    { x: center.x + lx + wx, y: center.y + ly + wy },
    { x: center.x - lx + wx, y: center.y - ly + wy },
  ];
}

// ---------------------------------------------------------------------------
// Primitive 2: Generic Frog & Guard Rail Assembly
// ---------------------------------------------------------------------------

export type FrogKind = 'acute' | 'obtuse'; // 'obtuse' reserved for diamond / double-slip crossings

export interface GuardRailAssembly {
  rail: Vec2[];
  spacers: Vec2[][]; // small rectangular spacing blocks between stock rail and guard rail
}

export interface FrogAssembly {
  kind: FrogKind;
  frogValid: boolean;
  theoreticalTip: Vec2; // Gauge-face intersection (TPF)
  centerCrossPoint: Vec2; // Centerline intersection
  frogDistA: number; // centerline crossing distance on branch A (kept for timbering compat)
  frogDistB: number;
  centerCrossDistA: number;
  centerCrossDistB: number;
  tpfDistA: number; // gauge-face intersection (TPF) distance on branch A
  tpfDistB: number;
  apfDistA: number; // actual point of frog (APF) distance on branch A
  apfDistB: number;
  harmfulSpaceA: number; // apfDistA - throatDistA
  harmfulSpaceB: number; // apfDistB - throatDistB
  frogAngle: number;
  crossingAngle: number;
  throatDistA: number;
  heelDistA: number;
  throatDistB: number;
  heelDistB: number;
  /** Zero-intrusion sharp V-tip wedge polygon strictly between gauge faces from APF to centerCrossDist. */
  noseTipPolygon: Vec2[];
  /** Open-leg running centerlines from centerCrossDist to heelDist (exact DETAIL_RAIL_WIDTH_M = 0.12m). */
  frogLegA: Vec2[];
  frogLegB: Vec2[];
  /** Bent wing rails strictly parallel to the opposite frog leg (never cross!). */
  wingRailA: Vec2[];
  wingRailB: Vec2[];
  /** Guard rails opposite the frog on both outer stock rails + spacer blocks. */
  guardRailA: GuardRailAssembly;
  guardRailB: GuardRailAssembly;
}

export interface BuildFrogInput {
  kind?: FrogKind;
  nodeId: string;
  compA: CompiledEdge;
  compB: CompiledEdge;
  samplesA: OutwardSample[];
  samplesB: OutwardSample[];
  innerSideA: 1 | -1; // side of branch A where inner crossing rail sits
  innerSideB: 1 | -1; // side of branch B where inner crossing rail sits
  halfGauge?: number;
  minThroatStart?: number;
  cutouts: RailCutoutRegistry;
}

function buildGuardRailWithSpacers(
  samples: OutwardSample[],
  centerD: number,
  outerSide: 1 | -1,
  halfGauge: number
): GuardRailAssembly {
  const maxD = samples[samples.length - 1]?.d ?? 0;
  const halfLen = 1.65;
  const flareLen = 0.32;
  const startD = Math.max(0.45, centerD - halfLen);
  const endD = Math.min(maxD - 0.12, centerD + halfLen);
  if (endD - startD < 1.1) return { rail: [], spacers: [] };

  // Tightly seated next to outer stock rail with crisp FLANGEWAY_GAP_M (0.06m) check-rail channel
  const baseInset =
    halfGauge - (DETAIL_RAIL_WIDTH_M * 0.5 + FLANGEWAY_GAP_M + GUARD_RAIL_WIDTH_M * 0.5);
  const flareDepth = 0.07;
  const sampleDs = [startD, startD + flareLen, endD - flareLen, endD];
  const rail = sampleDs.map((d, i) => {
    const isEnd = i === 0 || i === 3;
    return offsetPoint(
      sampleAtDist(samples, d),
      outerSide * (baseInset - (isEnd ? flareDepth : 0))
    );
  });

  // 3 slim rectangular spacer blocks centered in the guard flangeway gap
  const spacerOffsets = [-0.72, 0, 0.72];
  const spacers: Vec2[][] = [];
  const gapCenterOff = outerSide * (halfGauge - DETAIL_RAIL_WIDTH_M * 0.5 - FLANGEWAY_GAP_M * 0.5);
  for (const off of spacerOffsets) {
    const sd = centerD + off;
    if (sd <= startD + flareLen + 0.1 || sd >= endD - flareLen - 0.1) continue;
    const sp = sampleAtDist(samples, sd);
    spacers.push(makeOrientedRect(offsetPoint(sp, gapCenterOff), sp.angle, 0.09, 0.05));
  }

  return { rail, spacers };
}

function findPolylineIntersection(
  polyA: Array<{ d: number; pt: Vec2 }>,
  polyB: Array<{ d: number; pt: Vec2 }>,
  minD = 0.8
): { pt: Vec2; dA: number; dB: number } | null {
  for (let i = 0; i < polyA.length - 1; i++) {
    if (polyA[i].d < minD) continue;
    for (let j = 0; j < polyB.length - 1; j++) {
      if (polyB[j].d < minD) continue;
      const hit = segmentIntersection(
        polyA[i].pt,
        polyA[i + 1].pt,
        polyB[j].pt,
        polyB[j + 1].pt
      );
      if (hit) {
        return {
          pt: hit.pt,
          dA: polyA[i].d + hit.ta * (polyA[i + 1].d - polyA[i].d),
          dB: polyB[j].d + hit.tb * (polyB[j + 1].d - polyB[j].d),
        };
      }
    }
  }
  return null;
}

export function buildFrogAssembly(input: BuildFrogInput): FrogAssembly {
  const halfGauge = input.halfGauge ?? STANDARD_GAUGE_M * 0.5;
  const W = DETAIL_RAIL_WIDTH_M;
  const kind: FrogKind = input.kind ?? 'acute';

  const railA = input.samplesA.map((s) => ({
    d: s.d,
    pt: offsetPoint(s, input.innerSideA * halfGauge),
  }));
  const railB = input.samplesB.map((s) => ({
    d: s.d,
    pt: offsetPoint(s, input.innerSideB * halfGauge),
  }));

  // 1. Centerline intersection
  const centerHit = findPolylineIntersection(railA, railB, 0.8);
  let frogValid = Boolean(centerHit);
  let centerCrossDistA = centerHit ? centerHit.dA : Math.min(9.5, input.compA.length * 0.42);
  let centerCrossDistB = centerHit ? centerHit.dB : Math.min(9.5, input.compB.length * 0.42);
  let centerCrossPoint: Vec2 = centerHit
    ? centerHit.pt
    : offsetPoint(sampleAtDist(input.samplesA, centerCrossDistA), input.innerSideA * halfGauge * 0.5);

  const aAng = sampleAtDist(input.samplesA, centerCrossDistA).angle;
  const bAng = sampleAtDist(input.samplesB, centerCrossDistB).angle;
  let angDiff = bAng - aAng;
  while (angDiff > Math.PI) angDiff -= Math.PI * 2;
  while (angDiff < -Math.PI) angDiff += Math.PI * 2;
  const crossingAngle = Math.max(0.05, Math.abs(angDiff));
  const frogAngle = aAng + angDiff * 0.5;

  // 2. Gauge Face intersection (TPF — Theoretical Point of Frog), strictly upstream of centerline crossing
  const gaugeFaceOffsetA = input.innerSideA * (halfGauge - W * 0.5);
  const gaugeFaceOffsetB = input.innerSideB * (halfGauge - W * 0.5);
  const gaugeA = input.samplesA.map((s) => ({
    d: s.d,
    pt: offsetPoint(s, gaugeFaceOffsetA),
  }));
  const gaugeB = input.samplesB.map((s) => ({
    d: s.d,
    pt: offsetPoint(s, gaugeFaceOffsetB),
  }));
  const tpfHit = findPolylineIntersection(gaugeA, gaugeB, 0.8);
  const sinCross = Math.max(0.08, Math.sin(crossingAngle));
  const tpfDistA = tpfHit ? tpfHit.dA : Math.max(1.5, centerCrossDistA - W / sinCross);
  const tpfDistB = tpfHit ? tpfHit.dB : Math.max(1.5, centerCrossDistB - W / sinCross);
  const theoreticalTip: Vec2 = tpfHit ? tpfHit.pt : centerCrossPoint;

  // 3. Throat: scan upstream from TPF until inner rail centerlines separate by FROG_CENTER_OFFSET_M (0.18m)
  const minThroat = input.minThroatStart ?? 3.2;
  let throatDistA = Math.max(minThroat, tpfDistA - 0.5);
  let throatDistB = Math.max(minThroat, tpfDistB - 0.5);

  const railBUp: Array<{ d: number; pt: Vec2 }> = [];
  for (let d = minThroat; d <= centerCrossDistB; d += 0.04) {
    railBUp.push({
      d,
      pt: offsetPoint(sampleAtDist(input.samplesB, d), input.innerSideB * halfGauge),
    });
  }
  for (let dA = tpfDistA; dA >= minThroat; dA -= 0.04) {
    const pA = offsetPoint(sampleAtDist(input.samplesA, dA), input.innerSideA * halfGauge);
    let bestD = Infinity;
    let bestDB = throatDistB;
    for (let k = 0; k < railBUp.length; k++) {
      const dd = Math.hypot(railBUp[k].pt.x - pA.x, railBUp[k].pt.y - pA.y);
      if (dd < bestD) {
        bestD = dd;
        bestDB = railBUp[k].d;
      }
    }
    if (bestD >= FROG_CENTER_OFFSET_M) {
      throatDistA = dA;
      throatDistB = bestDB;
      break;
    }
  }

  // 4. Actual Point of Frog (APF): blunt offset just downstream of TPF
  const bluntOffset = Math.max(0.06, Math.min(0.14, 0.02 / sinCross));
  const apfDistA = Math.min(centerCrossDistA - 0.04, tpfDistA + bluntOffset);
  const apfDistB = Math.min(centerCrossDistB - 0.04, tpfDistB + bluntOffset);
  const harmfulSpaceA = apfDistA - throatDistA;
  const harmfulSpaceB = apfDistB - throatDistB;

  const heelDistA = Math.min(input.compA.length - 0.15, centerCrossDistA + 1.65);
  const heelDistB = Math.min(input.compB.length - 0.15, centerCrossDistB + 1.65);

  // Register true rail cutouts [throatDist, heelDist] on BOTH intersecting inner rails
  const cutA = toCanonicalRailSpan(
    input.compA,
    input.nodeId,
    input.innerSideA,
    throatDistA,
    heelDistA
  );
  input.cutouts.addCutout(input.compA.edge.id, cutA.railSide, cutA.sStart, cutA.sEnd);

  const cutB = toCanonicalRailSpan(
    input.compB,
    input.nodeId,
    input.innerSideB,
    throatDistB,
    heelDistB
  );
  input.cutouts.addCutout(input.compB.edge.id, cutB.railSide, cutB.sStart, cutB.sEnd);

  // 5. Zero-intrusion V-nose polygon STRICTLY between gauge faces from APF to centerCrossDist + 0.05
  const noseEndA = Math.min(heelDistA, centerCrossDistA + 0.05);
  const noseEndB = Math.min(heelDistB, centerCrossDistB + 0.05);
  const noseEdgeA = buildOffsetPolyline(
    input.samplesA,
    apfDistA,
    noseEndA,
    () => gaugeFaceOffsetA,
    0.12
  );
  const noseEdgeB = buildOffsetPolyline(
    input.samplesB,
    apfDistB,
    noseEndB,
    () => gaugeFaceOffsetB,
    0.12
  );
  const noseTipPolygon: Vec2[] = [...noseEdgeA, ...[...noseEdgeB].reverse()];

  // 6. Seamless heel frog legs STRICTLY starting at centerCrossDist (zero intrusion into opposite flangeway!)
  const frogLegA = buildOffsetPolyline(
    input.samplesA,
    centerCrossDistA,
    heelDistA,
    () => input.innerSideA * halfGauge,
    0.3
  );
  const frogLegB = buildOffsetPolyline(
    input.samplesB,
    centerCrossDistB,
    heelDistB,
    () => input.innerSideB * halfGauge,
    0.3
  );
  frogLegA[frogLegA.length - 1] = offsetPoint(
    sampleAtDist(input.samplesA, heelDistA),
    input.innerSideA * halfGauge
  );
  frogLegB[frogLegB.length - 1] = offsetPoint(
    sampleAtDist(input.samplesB, heelDistB),
    input.innerSideB * halfGauge
  );

  // 7. Non-crossing parallel Wing Rails (0.18m center offset = crisp 0.06m open flangeway!)
  const wingOffsetB = input.innerSideB * (halfGauge - FROG_CENTER_OFFSET_M);
  const wingEndB = Math.min(input.compB.length - 0.2, centerCrossDistB + 0.45);
  const wingFlareEndB = Math.min(input.compB.length - 0.1, wingEndB + 0.32);
  const wingRailA: Vec2[] = [
    offsetPoint(sampleAtDist(input.samplesA, throatDistA), input.innerSideA * halfGauge),
  ];
  for (let d = throatDistB + 0.12; d <= wingEndB + 1e-4; d += 0.22) {
    wingRailA.push(offsetPoint(sampleAtDist(input.samplesB, Math.min(wingEndB, d)), wingOffsetB));
  }
  wingRailA.push(
    offsetPoint(
      sampleAtDist(input.samplesB, wingFlareEndB),
      input.innerSideB * (halfGauge - FROG_CENTER_OFFSET_M - 0.08)
    )
  );

  const wingOffsetA = input.innerSideA * (halfGauge - FROG_CENTER_OFFSET_M);
  const wingEndA = Math.min(input.compA.length - 0.2, centerCrossDistA + 0.45);
  const wingFlareEndA = Math.min(input.compA.length - 0.1, wingEndA + 0.32);
  const wingRailB: Vec2[] = [
    offsetPoint(sampleAtDist(input.samplesB, throatDistB), input.innerSideB * halfGauge),
  ];
  for (let d = throatDistA + 0.12; d <= wingEndA + 1e-4; d += 0.22) {
    wingRailB.push(offsetPoint(sampleAtDist(input.samplesA, Math.min(wingEndA, d)), wingOffsetA));
  }
  wingRailB.push(
    offsetPoint(
      sampleAtDist(input.samplesA, wingFlareEndA),
      input.innerSideA * (halfGauge - FROG_CENTER_OFFSET_M - 0.08)
    )
  );

  // 8. Guard rails centered on harmful space midpoint (throatDist + apfDist) * 0.5
  const guardCenterA = (throatDistA + apfDistA) * 0.5;
  const guardCenterB = (throatDistB + apfDistB) * 0.5;
  const guardRailA = buildGuardRailWithSpacers(
    input.samplesA,
    guardCenterA,
    (input.innerSideA === 1 ? -1 : 1) as 1 | -1,
    halfGauge
  );
  const guardRailB = buildGuardRailWithSpacers(
    input.samplesB,
    guardCenterB,
    (input.innerSideB === 1 ? -1 : 1) as 1 | -1,
    halfGauge
  );

  return {
    kind,
    frogValid,
    theoreticalTip,
    centerCrossPoint,
    frogDistA: centerCrossDistA,
    frogDistB: centerCrossDistB,
    centerCrossDistA,
    centerCrossDistB,
    tpfDistA,
    tpfDistB,
    apfDistA,
    apfDistB,
    harmfulSpaceA,
    harmfulSpaceB,
    frogAngle,
    crossingAngle,
    throatDistA,
    heelDistA,
    throatDistB,
    heelDistB,
    noseTipPolygon,
    frogLegA,
    frogLegB,
    wingRailA,
    wingRailB,
    guardRailA,
    guardRailB,
  };
}

// ---------------------------------------------------------------------------
// Primitive 3: Tapered Switch Blade Assembly (Static cache + Dynamic eval)
// ---------------------------------------------------------------------------

export interface BladeWindow {
  bladeStart: number;
  planedEnd: number;
  bladeEnd: number;
}

// Longitudinal distance is measured from the actual branch origin. A
// monotone envelope discards small backwards excursions in surveyed splines.
export function solveBladeWindow(
  a: OutwardSample[], b: OutwardSample[], limit: number, tip: number, head: number, heel: number
): BladeWindow {
  const end = Math.min(limit, a[a.length - 1].d, b[b.length - 1].d);
  if (!(end > 0)) throw new Error('道岔尖轨的可用长度必须为正');
  const offset = (d: number) => {
    const p = sampleAtDist(a, d);
    const q = sampleAtDist(b, d);
    return Math.abs((q.y - p.y) * Math.cos(p.angle) - (q.x - p.x) * Math.sin(p.angle));
  };
  const inverse = (threshold: number) => {
    let lo = 0;
    for (let s = 0.05; ; s += 0.05) {
      let hi = Math.min(s, end);
      if (offset(hi) >= threshold) {
        for (let j = 0; j < 16; j++) {
          const mid = (lo + hi) / 2;
          if (offset(mid) >= threshold) hi = mid;
          else lo = mid;
        }
        return hi;
      }
      if (hi === end) return end;
      lo = hi;
    }
  };
  const bladeEnd = inverse(heel);
  const bladeStart = inverse(tip);
  if (bladeStart >= bladeEnd) throw new Error('道岔分支在咽喉前未达到尖端偏距');
  const planedEnd = Math.min(inverse(head), bladeEnd);
  return { bladeStart, bladeEnd, planedEnd };
}

export interface BladeSection {
  stock: Vec2;
  outer: Vec2;
  inner: Vec2;
  shift: Vec2;
  supportShift?: Vec2;
  width: number;
  s: number;
}

export interface BladeLeaf {
  side: 1 | -1;
  sections: BladeSection[];
}

export const smoothStep = (t: number) => t * t * (3 - 2 * t);

export function formBlade(
  own: OutwardSample[], stock: OutwardSample[], side: 1 | -1, window: BladeWindow,
  halfSpacing: number, head: number, travel: number
): BladeLeaf {
  const { bladeStart: start, bladeEnd: end, planedEnd } = window;
  const sections: BladeSection[] = [];
  const steps = Math.max(24, Math.ceil((end - start) / 0.075));
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const s = start + u * (end - start);
    const p = sampleAtDist(own, s);
    const q = sampleAtDist(stock, s);
    const taper = smoothStep(Math.min(1, (s - start) / (planedEnd - start)));
    const nominal = 0.001 + (head - 0.001) * taper;
    const contact = offsetPoint(q, side * (halfSpacing - head / 2));
    const target = offsetPoint(p, side * (halfSpacing + head / 2));
    const nx = side * Math.sin(q.angle);
    const ny = -side * Math.cos(q.angle);
    const dx = target.x - contact.x;
    const dy = target.y - contact.y;
    const correction = Math.max(0, -(dx * nx + dy * ny));
    const outer = taper === 1 && correction === 0 ? target : {
      x: contact.x + (dx + correction * nx) * taper,
      y: contact.y + (dy + correction * ny) * taper,
    };
    // Plane the gauge side to fit the curved stock face. Measuring from the
    // full-width target keeps the heel exactly constant at large map coordinates.
    const room = head + side * ((outer.y - target.y) * Math.cos(p.angle)
      - (outer.x - target.x) * Math.sin(p.angle));
    const width = Math.max(0.001, Math.min(nominal, room));
    const inner = { x: outer.x + side * Math.sin(p.angle) * width, y: outer.y - side * Math.cos(p.angle) * width };
    const gap = travel * (1 - smoothStep(u));
    sections.push({ stock: contact, outer, inner, width, s, shift: { x: nx * gap, y: ny * gap } });
  }
  return { side, sections };
}

export function bladeShape(leaf: BladeLeaf, open: number) {
  const outer: Vec2[] = [];
  const inner: Vec2[] = [];
  const center: Vec2[] = [];
  for (const section of leaf.sections) {
    const dx = section.shift.x * open;
    const dy = section.shift.y * open;
    outer.push({ x: section.outer.x + dx, y: section.outer.y + dy });
    inner.push({ x: section.inner.x + dx, y: section.inner.y + dy });
    center.push({ x: (section.inner.x + section.outer.x) / 2 + dx, y: (section.inner.y + section.outer.y) / 2 + dy });
  }
  return { polygon: outer.concat([...inner].reverse()), center, inner, outer };
}

export interface StaticBladeAssembly extends BladeWindow {
  straight: BladeLeaf;
  diverging: BladeLeaf;
  divSide: 1 | -1;
  halfGauge: number;
  flangeGap: number;
  divSamplesSlice: OutwardSample[];
  strSamplesSlice: OutwardSample[];
  standPos: Vec2;
  standAngle: number;
  standAttachment: Vec2;
  slidePlates: Vec2[][];
}

export interface DynamicBladeAssembly {
  divergingBladePoly: Vec2[];
  straightBladePoly: Vec2[];
  divergingBladeCenterline: Vec2[];
  straightBladeCenterline: Vec2[];
  divergingBladeEdge: Vec2[];
  straightBladeEdge: Vec2[];
  stretcherBar: SleeperLine;
  throwRod: SleeperLine;
  heelWidth: number;
}

export function buildBladeAssemblyStatic(
  nodeId: string,
  straightComp: CompiledEdge,
  divergingComp: CompiledEdge,
  strSamples: OutwardSample[],
  divSamples: OutwardSample[],
  divSide: 1 | -1,
  frogDistStraight: number,
  cutouts: RailCutoutRegistry,
  halfGauge = STANDARD_GAUGE_M * 0.5,
  throatDistStraight?: number
): StaticBladeAssembly {
  const maxBeforeThroat = (throatDistStraight ?? frogDistStraight) - 0.25;
  const window = solveBladeWindow(strSamples, divSamples, maxBeforeThroat, 0.012, DETAIL_RAIL_WIDTH_M, 0.23);
  const { bladeStart, bladeEnd } = window;
  const flangeGap = 0.15;
  const straight = formBlade(strSamples, divSamples, divSide, window, halfGauge, DETAIL_RAIL_WIDTH_M, flangeGap);
  const diverging = formBlade(divSamples, strSamples, divSide === 1 ? -1 : 1, window, halfGauge, DETAIL_RAIL_WIDTH_M, flangeGap);

  // Register cutouts on BOTH inner lead rails under moving blades (no double-layer overlap!)
  const cutStrLead = toCanonicalRailSpan(
    straightComp,
    nodeId,
    divSide,
    0,
    bladeEnd
  );
  cutouts.addCutout(straightComp.edge.id, cutStrLead.railSide, cutStrLead.sStart, cutStrLead.sEnd);

  const cutDivLead = toCanonicalRailSpan(
    divergingComp,
    nodeId,
    (divSide === 1 ? -1 : 1) as 1 | -1,
    0,
    bladeEnd
  );
  cutouts.addCutout(divergingComp.edge.id, cutDivLead.railSide, cutDivLead.sStart, cutDivLead.sEnd);

  // Slimmer slide plates scaled to 1:1 rail width, tucked strictly inside timber top width
  const slidePlates: Vec2[][] = [];
  for (let d = 0.65; d <= bladeEnd - 0.25; d += 0.72) {
    const sPt = sampleAtDist(strSamples, d);
    const leftPlateCenter = offsetPoint(sPt, -divSide * (halfGauge - 0.09));
    const rightPlateCenter = offsetPoint(sPt, divSide * (halfGauge - 0.09));
    slidePlates.push(makeOrientedRect(leftPlateCenter, sPt.angle, 0.11, 0.20));
    slidePlates.push(makeOrientedRect(rightPlateCenter, sPt.angle, 0.11, 0.20));
  }

  const standSample = sampleAtDist(strSamples, 1.25);
  const standPos = offsetPoint(standSample, -divSide * 2.25);
  const standAttachment = offsetPoint(standSample, -divSide * (halfGauge + 0.08));

  const sliceRange = (arr: OutwardSample[]) =>
    arr.filter((s) => s.d <= bladeEnd + 1.0);

  return {
    divSide,
    halfGauge,
    bladeStart,
    bladeEnd,
    planedEnd: window.planedEnd,
    straight, diverging,
    flangeGap,
    divSamplesSlice: sliceRange(divSamples),
    strSamplesSlice: sliceRange(strSamples),
    standPos,
    standAngle: standSample.angle,
    standAttachment,
    slidePlates,
  };
}

export function evaluateBladeAssembly(blades: StaticBladeAssembly, throwT: number): DynamicBladeAssembly {
  const t = Math.min(1, Math.max(0, throwT));
  const a = bladeShape(blades.straight, t);
  const b = bladeShape(blades.diverging, 1 - t);
  return {
    divergingBladePoly: b.polygon, straightBladePoly: a.polygon,
    divergingBladeCenterline: b.center, straightBladeCenterline: a.center,
    divergingBladeEdge: b.inner, straightBladeEdge: a.inner,
    stretcherBar: { a: b.center[0], b: a.center[0] },
    throwRod: { a: blades.standPos, b: b.center[0] },
    heelWidth: DETAIL_RAIL_WIDTH_M,
  };
}

// ---------------------------------------------------------------------------
// Primitive 4: Mutual-Exclusion Unified Turnout Timbering Solver
// ---------------------------------------------------------------------------

export interface TimberingLayout {
  clearDistStraight: number;
  clearDistDiverging: number;
  timbers: SleeperLine[];
}

export function buildTimberingLayout(
  node: TrackNode,
  map: YardMapData,
  compiled: Record<string, CompiledEdge>,
  straightComp: CompiledEdge,
  divergingComp: CompiledEdge,
  facingComp: CompiledEdge | undefined,
  strSamples: OutwardSample[],
  divSamples: OutwardSample[],
  divSide: 1 | -1,
  frogDistStraight: number,
  exclusions: SleeperExclusionRegistry
): TimberingLayout {
  const STD_TIE_LEN = 2.55;
  const CLEARANCE_GAP = 0.35; // 2.90m center-to-center before ordinary short sleepers resume
  const REQUIRED_DIST = STD_TIE_LEN + CLEARANCE_GAP;
  const TIE_EXT = 1.26;
  const SPACING = 0.72;

  const nodeMap = new Map(map.nodes.map((n) => [n.id, n]));
  const farNodeStr = nodeMap.get(
    straightComp.edge.fromNodeId === node.id
      ? straightComp.edge.toNodeId
      : straightComp.edge.fromNodeId
  );
  const farNodeDiv = nodeMap.get(
    divergingComp.edge.fromNodeId === node.id
      ? divergingComp.edge.toNodeId
      : divergingComp.edge.fromNodeId
  );

  // Step 1: find sClear where centerline separation >= 2.90m AND past frog
  let sClear = Math.min(straightComp.length - 0.5, frogDistStraight + 2.3);
  const maxScan = Math.min(straightComp.length - 0.4, 24);
  for (let d = frogDistStraight + 1.5; d <= maxScan; d += 0.35) {
    const sp = sampleAtDist(strSamples, d);
    // Find nearest diverging sample
    let minD = Infinity;
    for (let j = 0; j < divSamples.length; j++) {
      const dd = Math.hypot(divSamples[j].x - sp.x, divSamples[j].y - sp.y);
      if (dd < minD) minD = dd;
    }
    if (minD >= REQUIRED_DIST) {
      sClear = d;
      break;
    }
  }

  // Respect far-end switch midpoint so compact crossovers / ladder throttles NEVER overlap timbers
  if (farNodeStr?.kind === 'switch') {
    sClear = Math.min(sClear, straightComp.length * 0.48);
  }
  let sClearDiv = sClear;
  if (farNodeDiv?.kind === 'switch') {
    sClearDiv = Math.min(sClearDiv, divergingComp.length * 0.48);
  }
  sClear = Math.max(frogDistStraight + 0.6, Math.min(sClear, straightComp.length - 0.4));
  sClearDiv = Math.max(2.0, Math.min(sClearDiv, divergingComp.length - 0.4));

  // Step 2: Register ordinary short-sleeper exclusion zones
  const regExcl = (comp: CompiledEdge, dEnd: number) => {
    const fromStart = comp.edge.fromNodeId === node.id;
    const s0 = fromStart ? 0 : comp.length - dEnd;
    const s1 = fromStart ? dEnd : comp.length;
    exclusions.addExclusion(comp.edge.id, s0, s1);
  };
  regExcl(straightComp, sClear);
  regExcl(divergingComp, sClearDiv);
  if (facingComp) {
    const farFacing = nodeMap.get(
      facingComp.edge.fromNodeId === node.id
        ? facingComp.edge.toNodeId
        : facingComp.edge.fromNodeId
    );
    const fPad = farFacing?.kind === 'switch' ? Math.min(0.45, facingComp.length * 0.1) : 0.45;
    regExcl(facingComp, fPad);
  }

  // Collect non-participating tracks for parallel-track clipping
  const participantIds = new Set<string>([straightComp.edge.id, divergingComp.edge.id]);
  if (facingComp) participantIds.add(facingComp.edge.id);
  const otherEdges = map.edges.filter((e) => !participantIds.has(e.id));

  // Step 3: Generate ONE unified set of long timbers strictly perpendicular to straight reference
  const timbers: SleeperLine[] = [];
  const timberEnd = Math.min(sClear, sClearDiv + 1.2);
  for (let d = 0.35; d <= timberEnd; d += SPACING) {
    const sPt = sampleAtDist(strSamples, d);
    const nSx = -Math.sin(sPt.angle);
    const nSy = Math.cos(sPt.angle);
    const tSx = Math.cos(sPt.angle);
    const tSy = Math.sin(sPt.angle);

    // Project diverging branch onto straight perpendicular line at d
    let bestLat = 0;
    let bestAlongErr = Infinity;
    for (let j = 0; j < divSamples.length; j++) {
      const dp = divSamples[j];
      const dx = dp.x - sPt.x;
      const dy = dp.y - sPt.y;
      const along = Math.abs(dx * tSx + dy * tSy);
      if (along < bestAlongErr) {
        bestAlongErr = along;
        bestLat = dx * nSx + dy * nSy;
      }
    }

    // Envelope covering both straight ([-TIE_EXT, +TIE_EXT]) and diverging ([bestLat-TIE_EXT, bestLat+TIE_EXT])
    let minOff = -TIE_EXT;
    let maxOff = TIE_EXT;
    if (bestAlongErr < 1.2 && Math.abs(bestLat) < REQUIRED_DIST + 1.4) {
      minOff = Math.min(minOff, bestLat - TIE_EXT);
      maxOff = Math.max(maxOff, bestLat + TIE_EXT);
    }

    // Step 4: Clip extended tips against ANY nearby non-participating track centerline (safe midpoint!)
    for (const oe of otherEdges) {
      const oComp = compiled[oe.id];
      for (let k = 0; k < oComp.samples.length; k += 2) {
        const op = oComp.samples[k];
        const dx = op.x - sPt.x;
        const dy = op.y - sPt.y;
        const along = Math.abs(dx * tSx + dy * tSy);
        if (along > 1.8) continue;
        const lat = dx * nSx + dy * nSy;
        // Skip tracks far away or directly on top of straight
        if (Math.abs(lat) < 2.1 || Math.abs(lat) > 12) continue;
        if (lat > 0 && maxOff > lat * 0.5) {
          maxOff = Math.min(maxOff, Math.max(TIE_EXT, lat - 1.35));
        } else if (lat < 0 && minOff < lat * 0.5) {
          minOff = Math.max(minOff, Math.min(-TIE_EXT, lat + 1.35));
        }
      }
    }

    timbers.push({
      a: { x: sPt.x + nSx * minOff, y: sPt.y + nSy * minOff },
      b: { x: sPt.x + nSx * maxOff, y: sPt.y + nSy * maxOff },
    });
  }

  void divSide;
  return {
    clearDistStraight: sClear,
    clearDistDiverging: sClearDiv,
    timbers,
  };
}
