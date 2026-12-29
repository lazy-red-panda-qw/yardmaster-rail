// All distances are in map metres. This module never touches a canvas.
import type { CompiledEdge, MapBounds, SwitchRuntimeState, TrackNode, TrackworkDimensions, Vec2, YardMapData } from '../core';
import { nodeRoutes, routeWeight } from '../core/trackwork';
import { createMapCache } from '../core/mapCache';
import { trackDimensions } from './trackStandards';
import {
  BladeLeaf, BladeWindow, OutwardSample, RailCutoutRegistry, SleeperExclusionRegistry, SleeperLine,
  formBlade, offsetPoint, sampleAtDist, segmentIntersection, smoothStep, solveBladeWindow,
} from './turnoutPrimitives';

type Side = -1 | 1;
const sides = [-1, 1] as const;
const opposite = (side: Side): Side => side === 1 ? -1 : 1;
const endOf = (pts: OutwardSample[]) => pts[pts.length - 1].d;

export interface SteelLine {
  points: Vec2[];
  bbox: MapBounds;
}

export interface Channel extends SteelLine {
  head: Vec2[];
  gap: number;
  route?: number;
  nodeId?: string;
  kind: 'guard' | 'crossing' | 'blade' | 'movingK';
}

export interface BladePair extends BladeWindow {
  nodeId: string;
  origin: Vec2;
  dimensions: TrackworkDimensions;
  straight: BladeLeaf;
  diverging: BladeLeaf;
  branchRoutes: number[];
  straightRoutes: number[];
  supportRoute?: number;
  channels: [Channel, Channel];
}

export interface MovingK {
  nodeId: string;
  route: number;
  pivot: Vec2;
  swing: number;
  face: Vec2[];
  back: Vec2[];
  closed: Vec2[];
  open: Vec2[];
}

export interface RailCrossing {
  nodeId: string;
  kind: 'V' | 'K' | 'movingK' | 'block';
  casting?: { outline: Vec2[]; bolts: Vec2[] };
  center: Vec2;
  angle: number;
  nose: Vec2[];
  channels: Channel[];
}

export interface TrackworkCluster {
  id: string;
  members: string[];
  bbox: MapBounds;
  bearers: SleeperLine[];
  seats: Vec2[];
  blades: BladePair[];
  crossings: RailCrossing[];
  hearts: MovingK[];
  guards: SteelLine[];
  wings: SteelLine[];
  channels: Channel[];
}

export interface TrackDetail {
  dimensions: TrackworkDimensions;
  clusters: TrackworkCluster[];
  rails: SteelLine[];
  exclusions: SleeperExclusionRegistry;
  guides: Record<string, Record<number, Vec2[]>>;
}

interface Way {
  id: string;
  owner?: string;
  pts: OutwardSample[];
}
interface Arm {
  way: Way;
  start: number;
  dir: Side;
  pts: OutwardSample[];
}
interface Window {
  independent?: boolean;
  way: Way;
  lo: number;
  hi: number;
}
interface Check {
  kind: 'guard' | 'wing';
  owner: string;
  mate?: string;
  clearance: number;
  points: Vec2[];
}
interface Work extends TrackworkCluster {
  ranges: Window[];
  checks: Check[];
}

function bounds(points: Vec2[], pad = 0): MapBounds {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

function sample(way: Way, d: number, dir: Side = 1): OutwardSample {
  const p = sampleAtDist(way.pts, d);
  return { x: p.x, y: p.y, angle: p.angle + (dir < 0 ? Math.PI : 0), d };
}

function arm(way: Way, start: number, dir: Side, length: number): Arm {
  const len = Math.min(length, dir === 1 ? endOf(way.pts) - start : start);
  const n = Math.max(2, Math.ceil(len / 0.2));
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const d = len * i / n;
    return { ...sample(way, start + d * dir, dir), d };
  });
  return { way, start, dir, pts };
}

function wayFromPoints(id: string, line: Vec2[]): Way {
  let d = 0;
  const pts = line.map((p, i) => {
    const a = line[Math.max(i - 1, 0)];
    const b = line[Math.min(i + 1, line.length - 1)];
    d += Math.hypot(p.x - a.x, p.y - a.y);
    return { x: p.x, y: p.y, d, angle: Math.atan2(b.y - a.y, b.x - a.x) };
  });
  return { id, pts };
}

function slice(way: Way, lo: number, hi: number) {
  const start = Math.max(0, lo);
  const end = Math.min(endOf(way.pts), hi);
  return [
    sample(way, start),
    ...way.pts.filter((p) => p.d > start + 1e-6 && p.d < end - 1e-6),
    sample(way, end),
  ];
}

function work(id: string): Work {
  return {
    id, members: [id], bbox: bounds([]), ranges: [], checks: [], bearers: [], seats: [],
    blades: [], crossings: [], hearts: [], guards: [], wings: [], channels: [],
  };
}

function cover(w: Work, a: Arm, length: number) {
  const end = a.start + a.dir * Math.min(endOf(a.pts), length);
  w.ranges.push({ way: a.way, lo: Math.min(a.start, end), hi: Math.max(a.start, end) });
}

function cut(cuts: RailCutoutRegistry, a: Arm, side: Side, lo: number, hi: number) {
  cuts.addCutout(a.way.id, a.dir === 1 ? side : opposite(side), a.start + a.dir * lo, a.start + a.dir * hi);
}

function passage(
  path: OutwardSample[], side: Side, gap: number, dims: TrackworkDimensions,
  kind: Channel['kind'], nodeId?: string, route?: number
): Channel {
  const points = path.map((p) => offsetPoint(p, side * (dims.gauge - gap) / 2));
  const head = path.map((p) => offsetPoint(p, side * (dims.gauge + dims.railHead) / 2));
  return { points, head, gap, bbox: bounds(points, 1), kind, nodeId, route };
}

function bladePassage(leaf: BladeLeaf, d: TrackworkDimensions, nodeId: string): Channel {
  const points = leaf.sections.map((s) => ({
    x: s.inner.x + (s.inner.x - s.outer.x) * d.switchGap / (2 * s.width),
    y: s.inner.y + (s.inner.y - s.outer.y) * d.switchGap / (2 * s.width),
  }));
  const head = leaf.sections.map((s) => ({ x: (s.outer.x + s.inner.x) / 2, y: (s.outer.y + s.inner.y) / 2 }));
  return { points, head, gap: d.switchGap, bbox: bounds(points, 1), kind: 'blade', nodeId };
}

export function bladeThrow(pair: BladePair, sw: SwitchRuntimeState) {
  let open = 0;
  for (const i of pair.branchRoutes) open += routeWeight(sw, i);
  return Math.max(0, Math.min(1, open));
}

function pairBlades(
  w: Work, a: Arm, b: Arm, routes: number[], d: TrackworkDimensions, cuts: RailCutoutRegistry,
  straightRoutes: number[], limit = Infinity
) {
  const reach = Math.min(endOf(a.pts), endOf(b.pts), limit);
  const probe = Math.min(6, reach);
  const p = sampleAtDist(a.pts, probe);
  const q = sampleAtDist(b.pts, probe);
  const side = (q.y - p.y) * Math.cos(p.angle) - (q.x - p.x) * Math.sin(p.angle) >= 0 ? 1 : -1;
  const window = solveBladeWindow(a.pts, b.pts, reach, d.tipOffset, d.railHead, d.heelOffset);
  const half = (d.gauge + d.railHead) / 2;
  // The closed tip must seat on the surviving stock rail past the mitre.
  // Keep the heel and the original planing limit for short switch tongues.
  const inset = half * Math.abs(Math.tan((a.pts[0].angle - b.pts[0].angle) / 2));
  if (inset > window.bladeStart && inset < window.planedEnd) window.bladeStart = inset;
  const straight = formBlade(a.pts, b.pts, side, window, half, d.railHead, d.throw);
  const diverging = formBlade(b.pts, a.pts, opposite(side), window, half, d.railHead, d.throw);
  cut(cuts, a, side, 0, window.bladeEnd);
  cut(cuts, b, opposite(side), 0, window.bladeEnd);
  w.blades.push({
    ...window, nodeId: w.id, origin: a.pts[0], straight, diverging, dimensions: d, branchRoutes: routes, straightRoutes,
    channels: [bladePassage(straight, d, w.id), bladePassage(diverging, d, w.id)],
  });
}

// Each inner tongue of a symmetrical three-way bears against the working
// face of the opposite centre tongue. Carry its stock displacement through
// the taper so the nested tongues do not cross while the outer pair moves.
function nestBlades(pairs: BladePair[]) {
  for (const [i, pair] of pairs.entries()) {
    const other = pairs[1 - i];
    pair.supportRoute = other.branchRoutes[0];
    const backing = other.straight.sections;
    let j = 1;
    for (const p of pair.diverging.sections) {
      if (p.s >= pair.planedEnd) break;
      while (j < backing.length - 1 && backing[j].s < p.s) j++;
      const a = backing[j - 1], b = backing[j];
      const t = Math.max(0, Math.min(1, (p.s - a.s) / (b.s - a.s)));
      const k = 1 - smoothStep((p.s - pair.bladeStart) / (pair.planedEnd - pair.bladeStart));
      p.supportShift = { x: 0, y: 0 };
      for (const axis of ['x', 'y'] as const) {
        p.supportShift[axis] = k * (a.shift[axis] + t * (b.shift[axis] - a.shift[axis]));
        const stock = a.inner[axis] + t * (b.inner[axis] - a.inner[axis]);
        const dx = (stock - p.stock[axis]) * k;
        p.outer[axis] += dx;
        p.inner[axis] += dx;
        p.stock[axis] = stock;
      }
    }
    pair.channels[1] = bladePassage(pair.diverging, pair.dimensions, pair.nodeId);
  }
}

function checkRail(
  w: Work, a: Arm, side: Side, center: number, length: number, d: TrackworkDimensions
) {
  const lo = Math.max(0, center - length);
  const hi = Math.min(endOf(a.pts), center + length);
  if (hi - lo < 0.25) return;
  const gap = d.guardGap;
  const path = arm(a.way, a.start + a.dir * lo, a.dir, hi - lo).pts;
  const points = path.map((p) => {
    const fromEnd = Math.min(p.d, hi - lo - p.d);
    const flare = (d.flareGap - gap) * (1 - smoothStep(Math.min(1, fromEnd / 0.35)));
    return offsetPoint(p, side * ((d.gauge - d.railHead) / 2 - gap - flare));
  });
  const ownerSide = a.dir * side;
  w.checks.push({ kind: 'guard', points, owner: (a.way.owner ?? a.way.id) + ':' + ownerSide, clearance: d.railHead + 2 * gap });
  w.channels.push(passage(path, side, gap, d, 'guard'));
}

// Bend the inside check round each obtuse corner. The two legs share a
// mitred vertex at the intersection of the offset working faces. They run
// towards the V wings until the spatial index meets another track or check.
function insideCheck(
  w: Work, a: Arm, b: Arm, side: Side, da: number, db: number,
  center: Vec2, d: TrackworkDimensions
) {
  const pa = sampleAtDist(a.pts, da);
  const pb = sampleAtDist(b.pts, db);
  const turn = Math.sin(pb.angle - pa.angle);
  const factor = side * (d.railHead + d.guardGap) / (1 + Math.cos(pb.angle - pa.angle));
  const vertex = {
    x: center.x + factor * (Math.sin(pa.angle) + Math.sin(pb.angle)),
    y: center.y - factor * (Math.cos(pa.angle) + Math.cos(pb.angle)),
  };
  const length = (d.gauge + d.railHead) / Math.max(0.035, Math.abs(turn));
  const towards = side * turn > 0 ? 1 : -1;
  const leg = (ref: Arm, start: number, dir: number) => {
    const reach = Math.min(length, dir > 0 ? endOf(ref.pts) - start : start);
    const count = Math.ceil(reach / 0.12);
    return Array.from({ length: count }, (_, i) => {
      const s = sampleAtDist(ref.pts, start + dir * reach * (i + 1) / count);
      return offsetPoint(s, side * ((d.gauge - d.railHead) / 2 - d.guardGap));
    });
  };
  w.checks.push({
    kind: 'guard', owner: a.way.id + ':' + (a.dir * side), mate: b.way.id + ':' + (b.dir * side),
    points: [...leg(a, da, towards).reverse(), vertex, ...leg(b, db, -towards)],
    clearance: d.railHead + 2 * d.guardGap,
  });
}

// Before a slip blade starts, its running rail is shared with the straight
// track. Shape the opposite K guard to the tighter of the two gauge faces.
// The normal projections are local to the toe. The usual steel clipping
// still checks the shaped guard against adjacent blades, wings and guards.
function fitSlipGuard(w: Work, approach: Arm, slip: Arm, blade: BladePair) {
  const side = opposite(blade.straight.side);
  const owner = approach.way.id + ':' + approach.dir * side;
  const { gauge, railHead, guardGap } = blade.dimensions;
  const radius = (gauge - railHead) / 2 - guardGap;
  const toe = slip.pts[0];
  const tx = Math.cos(toe.angle), ty = Math.sin(toe.angle);
  for (const check of w.checks) {
    if (check.kind !== 'guard' || !check.mate || (check.owner !== owner && check.mate !== owner)) continue;
    for (const p of check.points) {
      // Start with a tangent station and refine in the local curve frame.
      let s = (p.x - toe.x) * tx + (p.y - toe.y) * ty;
      if (s < 0 || s > blade.bladeEnd) continue;
      for (let i = 0; i < 2; i++) {
        const q = sampleAtDist(slip.pts, s);
        s += (p.x - q.x) * Math.cos(q.angle) + (p.y - q.y) * Math.sin(q.angle);
      }
      const q = sampleAtDist(slip.pts, Math.min(s, blade.bladeStart));
      const nx = -side * Math.sin(q.angle), ny = side * Math.cos(q.angle);
      const excess = (p.x - q.x) * nx + (p.y - q.y) * ny - radius;
      if (excess > 0) {
        p.x -= excess * nx;
        p.y -= excess * ny;
      }
    }
  }
}

// One tapered tongue per leg. Only the inward half of the K is a moving part.
// The facing stock rail on the opposite leg remains fixed through the vertex.
function addTongue(w: Work, member: Arm, side: Side, distance: number, route: number,
  heading: number, otherHeading: number, reach: number, d: TrackworkDimensions,
  cuts: RailCutoutRegistry) {
  const spread = Math.abs(Math.sin(otherHeading - heading));
  const direction = side * Math.sin(otherHeading - heading) > 0 ? 1 : -1;
  const length = Math.min(reach, direction > 0 ? endOf(member.pts) - distance : distance);
  const setback = Math.min(.20, .30 * d.railHead / spread);
  if (length <= setback + d.throw) throw new RangeError('可动心轨的跟端空间不足');
  cut(cuts, member, side, distance, distance + length * direction);
  const closed: Vec2[] = [], face: Vec2[] = [], back: Vec2[] = [];
  const count = Math.max(24, Math.ceil(length / .045));
  for (let i = 0; i <= count; i++) {
    const s = length - (length - setback) * i / count;
    const p = sampleAtDist(member.pts, distance + s * direction);
    const width = Math.min(d.railHead, s * spread);
    const running = side * d.gauge / 2;
    closed.push(offsetPoint(p, running + side * d.railHead / 2));
    face.push(offsetPoint(p, running));
    back.push(offsetPoint(p, running + side * width));
  }
  const pivot = closed[0], tip = closed.at(-1)!;
  const radius = Math.hypot(tip.x - pivot.x, tip.y - pivot.y);
  if (radius <= d.throw) throw new RangeError('可动心轨转动半径不足');
  // The heel-to-tip vector points against direction. The open tip moves
  // towards the track centre, away from the fixed outer stock rail.
  const swing = side * direction * Math.asin(d.throw / radius);
  const open = closed.map(p => rotateAbout(p, pivot, swing));
  w.hearts.push({ nodeId: w.id, route, pivot, swing, face, back, closed, open });
}

function rotateAbout(p: Vec2, pivot: Vec2, theta: number): Vec2 {
  const c = Math.cos(theta), s = Math.sin(theta);
  const dx = p.x - pivot.x, dy = p.y - pivot.y;
  return { x: pivot.x + dx * c - dy * s, y: pivot.y + dx * s + dy * c };
}

/** A single rigid transform for the whole tongue, including during reversal. */
export function heartPose(heart: MovingK, sw: SwitchRuntimeState) {
  const angle = heart.swing * (1 - routeWeight(sw, heart.route));
  const transform = (p: Vec2) => rotateAbout(p, heart.pivot, angle);
  return { angle, face: heart.face.map(transform), back: heart.back.map(transform),
    center: heart.closed.map(transform) };
}

// The two coordinates are signed distances inward from the crossing rail heads.
// Cutting both flangeways through a single casting leaves four equivalent corners.
function blockCasting(center: Vec2, a: number, b: number, sa: Side, sb: Side, d: TrackworkDimensions) {
  const ax = sa * Math.sin(a), ay = -sa * Math.cos(a);
  const bx = sb * Math.sin(b), by = -sb * Math.cos(b);
  const det = ax * by - ay * bx;
  if (Math.abs(det) < .1) throw new Error('大角度辙叉处的两条钢轨趋于重合，请调整曲线');
  function local(x: number, y: number) {
    return { x: center.x + (by*x - ay*y) / det, y: center.y + (ax*y - bx*x) / det };
  }
  const outer = -.155, inner = d.railHead + d.crossingGap + .145, bevel = .046;
  const corners = [outer + bevel, inner - bevel];
  const outline = [
    local(corners[0], outer), local(corners[1], outer),
    local(inner, corners[0]), local(inner, corners[1]),
    local(corners[1], inner), local(corners[0], inner),
    local(outer, corners[1]), local(outer, corners[0]),
  ];
  const bolts = [outer + .054, inner - .054].flatMap(x =>
    [outer + .054, inner - .054].map(y => local(x, y)));
  return { outline, bolts };
}

interface CrossingChord { span: Arm; center: number }

// A near-square crossing has no useful mean sleeper direction. Set the central
// support along one through route, with separate transverse ties on the other.
function squarePanel(w: Work, chords: CrossingChord[], d: TrackworkDimensions) {
  const [a,b] = chords.map(c => sampleAtDist(c.span.pts,c.center));
  const sine = Math.abs(Math.sin(a.angle - b.angle));
  const cosine = Math.abs(Math.cos(a.angle - b.angle));
  const half = (d.gauge + d.railHead) / 2;
  const end = half + d.railHead / 2 + d.bearerEnd;
  const setback = (end + end * cosine + .20) / Math.max(sine,.5);
  const length = half * (1 + cosine) / Math.max(sine,.5) + 1.50;
  for (const [i,{span,center}] of chords.entries()) {
    const reach = Math.min(center, endOf(span.pts)-center);
    w.ranges.push({way:span.way, lo:0, hi:endOf(span.pts), independent:true});
    const count=Math.max(1,Math.round((reach-.16)/d.bearerPitch));
    const pitch = (reach-.16)/count;
    if (pitch<=0) continue;
    for (let k = -count; k <= count; k++) {
      const offset = k*pitch;
      if (i === 1 && Math.abs(offset) < setback) continue;
      const p = sampleAtDist(span.pts,center+offset);
      w.bearers.push({a:offsetPoint(p,-end), b:offsetPoint(p,end)});
      for (const s of sides) w.seats.push(offsetPoint(p,half*s));
    }
    const run = Math.min(length,reach);
    const samples = arm(span.way,center-run,1,run*2).pts;
    for (const s of sides) {
      const points = samples.map(p => {
        const endDistance = Math.min(p.d,run*2-p.d);
        const flare = (d.flareGap-d.crossingGap) * (1-smoothStep(Math.min(1,endDistance/.36)));
        return offsetPoint(p,s * (half-d.railHead-d.crossingGap-flare));
      });
      w.guards.push({points,bbox:bounds(points,.25)});
      w.channels.push(passage(samples,s,d.crossingGap,d,'crossing',w.id));
    }
  }
}

function addCrossing(
  w: Work, a: Arm, b: Arm, sa: Side, sb: Side,
  da: number, db: number, center: Vec2, kind: RailCrossing['kind'],
  dims: TrackworkDimensions, cuts: RailCutoutRegistry
) {
  const pa = sampleAtDist(a.pts, da);
  const pb = sampleAtDist(b.pts, db);
  const angle = Math.acos(Math.min(1, Math.abs(Math.cos(pa.angle - pb.angle))));
  const half = (dims.gauge + dims.railHead) / 2;
  const throat = (dims.railHead + dims.crossingGap) / Math.max(0.045, Math.sin(angle));
  const reach = Math.min(4.8, Math.max(1.45, throat + 0.85));
  const crossing: RailCrossing = { nodeId: w.id, center, angle, kind, channels: [], nose: [] };
  w.crossings.push(crossing);
  if (kind === 'block') {
    crossing.casting = blockCasting(center, pa.angle, pb.angle, sa, sb, dims);
    for (const [ref, side, s] of [[a,sa,da], [b,sb,db]] as const) {
      const lo = Math.max(0,s-.38), hi = Math.min(endOf(ref.pts),s+.38);
      const points = arm(ref.way, ref.start+ref.dir*lo, ref.dir, hi-lo).pts;
      crossing.channels.push(passage(points, side, dims.crossingGap, dims, 'crossing', w.id));
    }
    return;
  }
  // Two inside-face cuts carve the theoretical point directly from the rail
  // intersection. A tapered web follows the bisector below the running faces.
  const sign = Math.cos(pa.angle - pb.angle) > 0 ? 1 : -1;
  const dx = Math.cos(pa.angle) + sign * Math.cos(pb.angle);
  const dy = Math.sin(pa.angle) + sign * Math.sin(pb.angle);
  const dir = Math.atan2(dy, dx);
  const point = (x: number, y: number) => ({
    x: center.x + x * Math.cos(dir) - y * Math.sin(dir),
    y: center.y + x * Math.sin(dir) + y * Math.cos(dir),
  });
  const noseLength = Math.min(1.6, dims.railHead * 0.48 / Math.tan(angle / 2));
  if (kind === 'V') {
    const hand = sa * Math.sin(pb.angle - pa.angle) * sign >= 0 ? 1 : -1;
    crossing.nose = [point(-hand * noseLength, 0), point(0, dims.railHead / 2),
      point(hand * noseLength, 0), point(0, -dims.railHead / 2)];
  }
  if (kind === 'K') insideCheck(w, a, b, sa, da, db, center, dims);
  for (const [armRef, side, distance, route] of [[a, sa, da, 0], [b, sb, db, 1]] as const) {
    const lo = Math.max(0, distance - reach);
    const hi = Math.min(endOf(armRef.pts), distance + reach);
    const path = arm(armRef.way, armRef.start + armRef.dir * lo, armRef.dir, hi - lo).pts;
    const channel = kind === 'movingK'
      ? passage(path, side, dims.crossingGap, dims, kind, w.id, route)
      : passage(path, side, dims.crossingGap, dims, 'crossing');
    crossing.channels.push(channel);
    w.channels.push(channel);
    if (kind === 'movingK') {
      addTongue(w, armRef, side, distance, route, route ? pb.angle : pa.angle,
        route ? pa.angle : pb.angle, reach, dims, cuts);
    } else if (kind === 'V') {
      checkRail(w, armRef, opposite(side), distance, reach + 0.35, dims);
      // The wing bends away from its own incoming rail and then runs
      // parallel to the opposite leg. Both physical mates are intentional.
      const mate = armRef === a ? b : a;
      const mateSide = armRef === a ? sb : sa;
      const mateD = armRef === a ? db : da;
      const beta = armRef === a ? pb.angle - pa.angle : pa.angle - pb.angle;
      const hand = Math.sign(-side / Math.tan(beta)) || 1;
      const points: Vec2[] = [];
      const knuckle = mateD + hand * sign * throat;
      for (const back of [0.4, 0.18, 0]) {
        const p = sampleAtDist(mate.pts, knuckle + sign * hand * back);
        points.push(offsetPoint(p, mateSide * half));
      }
      const length = throat * Math.cos(angle) + 0.95;
      const steps = Math.ceil(length / 0.1);
      for (let j = 1; j <= steps; j++) {
        const travel = length * j / steps;
        const p = sampleAtDist(armRef.pts, distance + hand * (length - 0.95 - travel));
        const f = smoothStep(Math.max(0, 1 - (length - travel) / 0.34));
        const clearance = dims.crossingGap + f * (dims.flareGap - dims.crossingGap);
        points.push(offsetPoint(p, side * (half - dims.railHead - clearance)));
      }
      w.checks.push({
        kind: 'wing', owner: (armRef.way.owner ?? armRef.way.id) + ':' + (armRef.dir * side),
        mate: (mate.way.owner ?? mate.way.id) + ':' + (mate.dir * mateSide), points,
        clearance: dims.railHead + 2 * dims.crossingGap,
      });
    }
  }
}

// Each pair is searched only during map compilation. The longitudinal offsets
// on the two rails are distinct on a curved crossing.
function intersect(
  w: Work, a: Arm, b: Arm, dims: TrackworkDimensions, cuts: RailCutoutRegistry,
  diamond = false, moving = false, square = false
) {
  const half = (dims.gauge + dims.railHead) / 2;
  const found: Vec2[] = [];
  for (const sa of sides) for (const sb of sides) {
    if (!diamond && sa === sb) continue;
    const pa = a.pts.map((p) => offsetPoint(p, sa * half));
    const pb = b.pts.map((p) => offsetPoint(p, sb * half));
    // Reject blocks of up to 16 rail segments before exact intersection.
    // Their bounds include both ends, so a bend cannot skip a candidate.
    const blocks = [];
    for (let j = 1; j < pb.length; j += 16) {
      blocks.push({ start: j, box: bounds(pb.slice(j - 1, j + 16)) });
    }
    for (let i = 1; i < pa.length; i++) {
      const p = pa[i - 1], q = pa[i];
      for (const { start, box } of blocks) {
        if (Math.max(p.x, q.x) < box.minX || Math.min(p.x, q.x) > box.maxX ||
            Math.max(p.y, q.y) < box.minY || Math.min(p.y, q.y) > box.maxY) continue;
        for (let j = start; j < Math.min(start + 16, pb.length); j++) {
          const u = pb[j - 1], v = pb[j];
          if (Math.max(p.x, q.x) < Math.min(u.x, v.x) || Math.max(u.x, v.x) < Math.min(p.x, q.x) ||
              Math.max(p.y, q.y) < Math.min(u.y, v.y) || Math.max(u.y, v.y) < Math.min(p.y, q.y)) continue;
          const hit = segmentIntersection(p, q, u, v);
          if (!hit || found.some((pt) => Math.hypot(pt.x - hit.pt.x, pt.y - hit.pt.y) < 0.015)) continue;
          const da = a.pts[i - 1].d + hit.ta * (a.pts[i].d - a.pts[i - 1].d);
          const db = b.pts[j - 1].d + hit.tb * (b.pts[j].d - b.pts[j - 1].d);
          if (!diamond && Math.min(da, db) < 0.45) continue;
          found.push(hit.pt);
          const k = diamond && sa === sb;
          addCrossing(w, a, b, sa, sb, da, db, hit.pt, square ? 'block' : k ? (moving ? 'movingK' : 'K') : 'V', dims, cuts);
        }
      }
    }
  }
}

// Cubic Hermite connector with the two original track tangents at its ends.
function transition(id: string, start: OutwardSample, finish: OutwardSample): Way {
  const length = Math.hypot(finish.x - start.x, finish.y - start.y);
  const n = Math.max(40, Math.ceil(length / 0.12));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const mix = smoothStep(t);
    const a = length * t * (1 - t) ** 2;
    const b = length * t * t * (t - 1);
    pts.push({
      x: start.x + mix * (finish.x - start.x) + a * Math.cos(start.angle) + b * Math.cos(finish.angle),
      y: start.y + mix * (finish.y - start.y) + a * Math.sin(start.angle) + b * Math.sin(finish.angle),
    });
  }
  const way = wayFromPoints(id, pts);
  way.pts[0].angle = start.angle;
  way.pts[n].angle = finish.angle;
  return way;
}

function compilePanels(map: YardMapData, compiled: Record<string, CompiledEdge>, dims: TrackworkDimensions) {
  const ways = new Map<string, Way>();
  const cuts = new RailCutoutRegistry();
  const works: Work[] = [];
  const guides: TrackDetail['guides'] = Object.create(null);
  const joints: SteelLine[] = [];
  // At a polyline corner offset endpoints do not meet automatically.
  // Stitch corresponding stock rails across the common node.
  function joint(incoming: Arm, outgoing: Arm, side: Side) {
    const h = side * (dims.gauge + dims.railHead) / 2;
    // Trim the inside of a bend to its mitre. Joining the two untrimmed
    // offset endpoints leaves a spur protruding into the wheel path.
    const turn = outgoing.pts[0].angle - incoming.pts[0].angle + Math.PI;
    const inset = h * Math.tan(turn / 2);
    let start = 0;
    if (inset > 1e-4 && inset < Math.min(endOf(incoming.pts), endOf(outgoing.pts))) {
      start = inset;
      cut(cuts, incoming, opposite(side), 0, start);
      cut(cuts, outgoing, side, 0, start);
    }
    const points = [
      offsetPoint(sampleAtDist(incoming.pts, start), -h),
      offsetPoint(sampleAtDist(outgoing.pts, start), h),
    ];
    if (Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) > 1e-6) {
      joints.push({ points, bbox: bounds(points, 0.25) });
    }
  }
  for (const comp of Object.values(compiled)) {
    ways.set(comp.edge.id, { id: comp.edge.id,
      owner: comp.edge.centerlineId ? 'line/' + comp.edge.centerlineId : comp.edge.id, pts: comp.samples.map((p) => ({
      x: p.x, y: p.y, d: p.s, angle: p.angle,
    })) });
  }

  // Topology splits a drawn line at every branch. The corresponding stock
  // rail continues past the next switch, so a frog may lie on the next edge.
  const ends = new Map(map.nodes.map(n => [n.id, n.kind]));
  const along = new Map<string, YardMapData['edges']>();
  for (const e of map.edges) if (e.centerlineId) {
    const line = along.get(e.centerlineId) ?? [];
    line.push(e);
    along.set(e.centerlineId, line);
  }
  function runningArm(a: Arm) {
    const edge = compiled[a.way.id]?.edge;
    const parts = [a];
    if (!edge?.centerlineId) return { scan: a, parts };
    const line = along.get(edge.centerlineId)!;
    let end = a.dir === 1 ? edge.toNodeId : edge.fromNodeId;
    let length = endOf(a.pts);
    const limit = Math.min(180, Math.max(60, 1.2 * length));
    const used = new Set([edge.id]);
    while (length < limit && ends.get(end) !== 'crossing') {
      const next = line.find(e => !used.has(e.id) && (a.dir === 1 ? e.fromNodeId : e.toNodeId) === end);
      if (!next) break;
      used.add(next.id);
      const way = ways.get(next.id)!;
      const piece = arm(way, a.dir === 1 ? 0 : endOf(way.pts), a.dir, limit - length);
      parts.push(piece);
      length += endOf(piece.pts);
      end = a.dir === 1 ? next.toNodeId : next.fromNodeId;
    }
    if (parts.length === 1) return { scan: a, parts };
    const points = parts.flatMap((part, i) => i ? part.pts.slice(1) : part.pts);
    const joined = wayFromPoints(a.way.id, a.dir === 1 ? points : points.reverse());
    joined.owner = a.way.owner;
    return { scan: arm(joined, a.dir === 1 ? 0 : endOf(joined.pts), a.dir, length), parts };
  }

  function branch(node: TrackNode, id: string, scan = 60) {
    const way = ways.get(id)!;
    const from = compiled[id].edge.fromNodeId === node.id;
    return arm(way, from ? 0 : endOf(way.pts), from ? 1 : -1, scan);
  }
  // Replace a portion of an existing centre line by a tangent-continuous
  // connection. The rest of the mapped edge and its far node stay untouched.
  function delayedArm(node: TrackNode, base: Arm, id: string, delay: number) {
    const raw = branch(node, id);
    const start = sampleAtDist(base.pts, delay);
    // A surveyed polyline can specify the shared tangent up to its own toe.
    // Keep the branch angle there instead of easing it into a second curve.
    const edge = compiled[id].edge;
    const vertex = edge.geometry.type === 'polyline' ? edge.geometry.points[0] : undefined;
    const straight = vertex && edge.fromNodeId === node.id && raw.way.pts.length === 3 &&
      Math.hypot(vertex.x - start.x, vertex.y - start.y) < 1e-6;
    // The last running-face intersection can lie beyond 22 m for shallow angles.
    // Include the maximum 4.8 m wing reach used by addCrossing.
    const spread = Math.abs(Math.sin(raw.pts.at(-1)!.angle - start.angle));
    const reach = straight ? (dims.gauge + dims.railHead) / Math.max(spread, 1e-6) + 4.8 : 0;
    const end = Math.min(endOf(raw.pts), delay + Math.max(22, delay * 3, reach));
    const finish = sampleAtDist(raw.pts, end);
    const link = straight ? wayFromPoints(id + '/offset', [start, finish])
      : transition(id + '/offset', start, finish);
    ways.set(link.id, link);
    for (const side of sides) cut(cuts, raw, side, 0, end);
    return arm(link, 0, 1, endOf(link.pts));
  }
  function chord(node: TrackNode, pair: [string, string], index: number, reach: number) {
    const left = branch(node, pair[0], reach);
    const right = branch(node, pair[1], reach);
    const back = [...left.pts].reverse();
    const way = wayFromPoints(node.id + '/chord' + index, back.concat(right.pts.slice(1)));
    ways.set(way.id, way);
    for (const a of [left, right]) {
      for (const side of sides) cut(cuts, a, side, 0, endOf(a.pts));
    }
    const span = arm(way, 0, 1, endOf(way.pts));
    const center = way.pts[back.length - 1].d;
    return { span, center };
  }

  for (const node of map.nodes) {
    if (node.kind !== 'switch' && node.kind !== 'crossing') continue;
    const routes = nodeRoutes(node);
    const d = trackDimensions(map, node);
    const w = work(node.id);
    works.push(w);
    const diamond = node.kind === 'crossing' || node.assemblyKind === 'movable_point_diamond' ||
      node.assemblyKind?.includes('slip');
    if (diamond) {
      const ports = routes.slice(0, 2).map((r) => r.edgePair);
      const a = branch(node, ports[0][0]);
      const b = branch(node, ports[1][0]);
      const alpha = Math.abs(Math.sin(sampleAtDist(a.pts, 4).angle - sampleAtDist(b.pts, 4).angle));
      const frogDist = (d.gauge + d.railHead) / Math.max(0.035, alpha);
      // On a tangent-matched slip the lateral separation at the V is
      // sin(alpha/2) * (L - F)^2 / (2L). Solve for L so the two opposing
      // wing assemblies fit BEFORE building or clipping any guard.
      const halfSin = Math.sin(Math.asin(Math.min(1, alpha)) / 2);
      const room = (3 * d.railHead + 2 * d.crossingGap) / Math.max(halfSin, 0.0175);
      // An inside connector moves the guard inward by up to the tip offset.
      // Reserve its longitudinal projection before fitting the blade and guard.
      const outside = node.outsideBlades || node.assemblyKind === 'double_slip_outside';
      const allowance = routes.length > 2 ? d.tipOffset / Math.max(halfSin, 0.0175) : 0;
      const toe = outside ? frogDist + room + Math.sqrt(room * (2 * frogDist + room))
        : frogDist * 0.80 - allowance;
      const reach = Math.min(Math.max(toe + 4, 1.6 * frogDist + 4), ...ports.flat().map(id => {
        const c = compiled[id];
        const far = c.edge.fromNodeId === node.id ? c.edge.toNodeId : c.edge.fromNodeId;
        return c.length * (c.edge.centerlineId && ends.get(far) === 'buffer' ? 1 : .49);
      }));
      const chords = ports.map((pair, i) => chord(node, pair, i, reach));
      // Visual transition between elongated and compact fixed crossing assemblies.
      const square = node.kind === 'crossing' && alpha >= Math.sin(55 * Math.PI / 180);
      if (square) squarePanel(w, chords, d);
      else for (const { span } of chords) cover(w, span, endOf(span.pts));
      intersect(w, chords[0].span, chords[1].span, d, cuts, true,
        node.assemblyKind === 'movable_point_diamond', square);
      for (const route of routes.slice(2)) {
        const length = Math.min(reach * 0.94, toe);
        const roots = route.edgePair.map((edgeId) => {
          const idx = ports.findIndex((pair) => pair.includes(edgeId));
          const dir = ports[idx][0] === edgeId ? 1 : -1;
          const { span, center } = chords[idx];
          const way = span.way;
          const start = center - length * dir;
          return arm(way, start, dir, length);
        });
        const [left, right] = roots;
        const finish = right.pts[0];
        const slip = transition(node.id + '/slip' + route.index, left.pts[0],
          { ...finish, angle: finish.angle + Math.PI });
        ways.set(slip.id, slip);
        (guides[node.id] ??= {})[route.index] = slip.pts;
        const L = endOf(slip.pts);
        const connector = arm(slip, 0, 1, L);
        cover(w, connector, L);
        // Each connector has one pair of blades at each end. The other
        // diagonal never needs a flangeway cut through this blade pair.
        const through = route.edgePair.map((id) => ports.findIndex((pair) => pair.includes(id)));
        for (const [i, root] of roots.entries()) {
          const leg = arm(slip, i ? L : 0, i ? -1 : 1, L / 2);
          pairBlades(w, root, leg, [route.index], d, cuts, [through[i]], L * 0.48);
          if (!outside) {
            fitSlipGuard(w, root, leg, w.blades.at(-1)!);
          }
        }
        // Outside slips can cross the opposite running rail beyond the diamond.
        if (outside) {
          for (const chord of chords) intersect(w, connector, chord.span, d, cuts);
        }
      }
      continue;
    }
    const ports = routes.flatMap((route) => route.edgePair);
    const common = ports.find((id) => routes.every((r) => r.edgePair.includes(id)))!;
    const ids = routes.map((r) => r.edgePair.find((id) => id !== common)!);
    const reference = routes.length === 3 ? 1 : 0;
    const main = branch(node, ids[reference]);
    const arms = ids.map((id, i) => i === reference ? main : branch(node, id));
    const incoming = branch(node, common);
    cover(w, incoming, 2.4);
    for (let i = 0; i < arms.length; i++) {
      if (i === reference) continue;
      const shift = i === 2 ? node.bladeOffsetM ?? 0 : 0;
      const stem = shift ? arm(main.way, main.start + main.dir * shift, main.dir, endOf(main.pts) - shift) : main;
      const leg = shift ? delayedArm(node, main, ids[i], shift) : arms[i];
      if (shift) {
        arms[i] = leg;
        (guides[node.id] ??= {})[i] = slice(main.way, Math.min(main.start, stem.start),
          Math.max(main.start, stem.start)).sort((a, b) => (a.d - b.d) * main.dir).concat(leg.pts);
      }
      // A staggered second turnout lies downstream of the first.
      const straight = node.bladeOffsetM && i === 0 ? [1, 2] : [reference];
      pairBlades(w, stem, leg, [i], d, cuts, straight);
      const side = w.blades[w.blades.length - 1].straight.side;
      // At the second toe the approach runs backwards along the shared main.
      const approach = shift ? arm(main.way, stem.start, opposite(main.dir), shift) : incoming;
      joint(approach, leg, side);
      if (arms.length === 2 || (i === 0 && node.bladeOffsetM)) joint(incoming, main, opposite(side));
    }
    if (node.assemblyKind === 'symmetric_three_way') nestBlades(w.blades);
    const running = arms.map(runningArm);
    let extent = 0;
    for (let i = 0; i < arms.length; i++) {
      for (let j = i + 1; j < arms.length; j++) {
        intersect(w, running[i].scan, running[j].scan, d, cuts);
        const max = Math.min(endOf(arms[i].pts), endOf(arms[j].pts));
        let s = 0;
        for (; s < max; s += 0.45) {
          const a = sampleAtDist(arms[i].pts, s);
          const b = sampleAtDist(arms[j].pts, s);
          if (Math.hypot(a.x - b.x, a.y - b.y) > d.gauge + d.railHead * 2 + 2 * d.bearerEnd + 0.25) break;
        }
        extent = Math.max(extent, s);
      }
    }
    for (const cross of w.crossings) {
      extent = Math.max(extent, Math.hypot(cross.center.x - node.pos.x, cross.center.y - node.pos.y) + 3);
    }
    for (const run of running) {
      let required = Math.max(6, extent);
      for (const a of run.parts) {
        if (required <= 0) break;
        cover(w, a, a.way.id.endsWith('/offset') ? endOf(a.pts) : required);
        required -= endOf(a.pts);
      }
    }
  }

  for (const group of map.assemblies ?? []) {
    if (group.kind !== 'gauntlet_track') continue;
    const w = work(group.id);
    works.push(w);
    const ends = new Set(group.nodeIds);
    for (const id of group.edgeIds) {
      const way = ways.get(id)!;
      cover(w, arm(way, 0, 1, endOf(way.pts)), endOf(way.pts));
    }
    for (const id of ends) {
      const n = map.nodes.find((n) => n.id === id)!;
      const approach = map.edges.find((e) => !group.edgeIds.includes(e.id) &&
        (e.fromNodeId === id || e.toNodeId === id));
      if (!approach) continue;
      const a = branch(n, approach.id, 18);
      const inside = group.edgeIds.find((id) => {
        const edge = compiled[id].edge;
        return edge.fromNodeId === n.id || edge.toNodeId === n.id;
      });
      if (inside) {
        const straight = branch(n, inside, 1);
        for (const side of sides) joint(a, straight, side);
      }
      for (const other of w.ranges) {
        if (group.edgeIds.includes(other.way.id)) continue;
        const prev = sample(other.way, other.lo);
        const from = Math.hypot(prev.x - n.pos.x, prev.y - n.pos.y) < 3;
        intersect(w, a, arm(other.way, from ? other.lo : other.hi, from ? 1 : -1, other.hi - other.lo), dims, cuts);
      }
      cover(w, a, 18);
    }
  }
  // The deck between a pair of expansion joints is also a continuous
  // bearer panel, even where there is no point machine (the facility test line).
  const decks = new Map<string, number[]>();
  for (const f of map.facilities ?? []) {
    if (f.kind !== 'expansion_joint') continue;
    const key = f.bridgeId + ':' + f.edgeId;
    const stations = decks.get(key) ?? [];
    stations.push(f.s);
    decks.set(key, stations);
    if (stations.length === 2) {
      const deck = work(f.bridgeId);
      deck.ranges.push({ way: ways.get(f.edgeId)!, lo: Math.min(...stations), hi: Math.max(...stations) });
      works.push(deck);
    }
  }
  return { works, ways, cuts, guides, joints };
}

// Nearby work zones share a common grid. A long connecting line does not
// pull a remote station into the same grid unless its work zones overlap.
function groupPanels(map: YardMapData, works: Work[], d: TrackworkDimensions) {
  const parent = works.map((_, i) => i);
  function root(i: number): number {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  }
  const join = (i: number, j: number) => { parent[root(i)] = root(j); };
  for (const assembly of map.assemblies ?? []) {
    const members = works.map((w, i) => assembly.nodeIds.includes(w.id) ? i : -1).filter((i) => i >= 0);
    for (const i of members.slice(1)) join(i, members[0]);
  }
  const cell = d.gauge + 2 * (d.railHead + d.bearerEnd);
  const grid = new Map<number, Array<{ i: number; x: number; y: number }>>();
  for (const [i, w] of works.entries()) {
    for (const range of w.ranges) {
      const steps = Math.ceil((range.hi - range.lo) / 0.75);
      for (let j = 0; j <= steps; j++) {
        const p = sample(range.way, range.lo + j / Math.max(1, steps) * (range.hi - range.lo));
        const base = Math.floor(p.x / cell) * 100000 + Math.floor(p.y / cell);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(base + dx * 100000 + dy);
          if (bucket) for (const other of bucket) {
            if (i !== other.i && Math.hypot(p.x - other.x, p.y - other.y) < cell) join(i, other.i);
          }
        }
        const list = grid.get(base) ?? [];
        list.push({ x: p.x, y: p.y, i });
        grid.set(base, list);
      }
    }
  }
  const result = new Map<number, Work>();
  for (const [i, w] of works.entries()) {
    const key = root(i);
    const cluster = result.get(key);
    if (!cluster) result.set(key, w);
    else {
      cluster.members.push(w.id);
      cluster.ranges.push(...w.ranges);
      cluster.blades.push(...w.blades);
      cluster.checks.push(...w.checks);
      cluster.crossings.push(...w.crossings);
      cluster.hearts.push(...w.hearts);
      cluster.guards.push(...w.guards);
      cluster.bearers.push(...w.bearers);
      cluster.seats.push(...w.seats);
      cluster.channels.push(...w.channels);
    }
  }
  // For a crossover, continue the bearers through the intermediate spans,
  // even where the two switch-toe windows do not meet.
  for (const w of result.values()) {
    for (const e of map.edges) {
      const atA = w.members.includes(e.fromNodeId);
      const atB = w.members.includes(e.toNodeId);
      if (!atA || !atB) continue;
      const spans = w.ranges.filter((r) => r.way.id === e.id);
      if (spans.length && endOf(spans[0].way.pts) <= 100) {
        const way = spans[0].way;
        w.ranges.push({ way, lo: 0, hi: endOf(way.pts) });
      }
    }
  }
  return [...result.values()];
}

function timber(w: Work, d: TrackworkDimensions, exclusions: SleeperExclusionRegistry) {
  let cos = 0, sin = 0;
  const lines: OutwardSample[][] = [];
  const supportLines: OutwardSample[][] = [];
  for (const { way, lo, hi, independent } of w.ranges) {
    exclusions.addExclusion(way.id, lo - 0.27, hi + 0.27);
    const pts = slice(way, lo, hi);
    lines.push(pts);
    if (independent) continue;
    supportLines.push(pts);
    const a = pts[0], b = pts[pts.length - 1];
    const theta = Math.atan2(b.y - a.y, b.x - a.x);
    cos += (hi - lo) * Math.cos(2 * theta);
    sin += (hi - lo) * Math.sin(2 * theta);
  }
  const theta = Math.atan2(sin, cos) / 2;
  const ux = Math.cos(theta), uy = Math.sin(theta);
  const along = (p: Vec2) => p.x * ux + p.y * uy;
  const across = (p: Vec2) => p.y * ux - p.x * uy;
  const world = (x: number, y: number) => ({ x: x * ux - y * uy, y: x * uy + y * ux });
  const rows = new Map<number, number[]>();
  const pitch = d.bearerPitch;
  const ext = d.gauge / 2 + d.railHead + d.bearerEnd;
  for (const pts of supportLines) {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const x0 = along(a), x1 = along(b);
      if (Math.abs(x0 - x1) < 1e-7) continue;
      for (let k = Math.ceil(Math.min(x0, x1) / pitch); k * pitch < Math.max(x0, x1); k++) {
        const t = (k * pitch - x0) / (x1 - x0);
        const values = rows.get(k) ?? [];
        values.push(across(a) * (1 - t) + across(b) * t);
        rows.set(k, values);
      }
    }
  }
  for (const [k, values] of rows) {
    const x = k * pitch;
    values.sort((a, b) => a - b);
    let left = values[0], right = left;
    for (let j = 0; j < values.length; j++) {
      const y = values[j];
      if (j === 0 || y - values[j - 1] > 0.20) {
        const h = (d.gauge + d.railHead) / 2;
        w.seats.push(world(x, y - h), world(x, y + h));
      }
      // Split runs of independent parallel tracks instead of spanning empty yard.
      if (y - right > 2 * ext + 0.75) {
        w.bearers.push({ a: world(x, left - ext), b: world(x, right + ext) });
        left = y;
      }
      right = y;
    }
    w.bearers.push({ a: world(x, left - ext), b: world(x, right + ext) });
  }
  w.bbox = bounds(lines.flat(), 6);
}

interface Segment { a: Vec2; b: Vec2; owner: string }

function distanceSquared(p: Vec2, line: Segment) {
  const { a, b } = line;
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) /
    Math.max(1e-14, dx * dx + dy * dy)));
  return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
}

// A one-metre spatial hash. The paired rail is exempt only by its exact
// canonical rail ID and side. Other rails and already accepted guards participate.
class RailIndex {
  private readonly cells = new Map<number, Segment[]>();

  add(owner: string, pts: Vec2[]) {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const seg = { a, b, owner };
      const n = Math.max(1, Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) * 2));
      let previous = NaN;
      for (let j = 0; j <= n; j++) {
        const k = Math.floor(a.x + (b.x - a.x) * j / n) * 100000 + Math.floor(a.y + (b.y - a.y) * j / n);
        if (k === previous) continue;
        previous = k;
        const list = this.cells.get(k) ?? [];
        list.push(seg);
        this.cells.set(k, list);
      }
    }
  }

  conflicts(check: Check, a: Vec2, p: Vec2) {
    const candidate = { a, b: p, owner: check.owner };
    const base = Math.floor(p.x) * 100000 + Math.floor(p.y);
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
      const list = this.cells.get(base + x * 100000 + y);
      if (list) for (const line of list) {
        if (line.owner === check.owner || line.owner === check.mate) continue;
        const r2 = check.clearance ** 2;
        // For segments shorter than the clearance an intersection always
        // has an endpoint within r. Check both projections at a close pass.
        if (distanceSquared(p, line) < r2 || distanceSquared(a, line) < r2 ||
            distanceSquared(line.a, candidate) < r2 || distanceSquared(line.b, candidate) < r2) return true;
      }
    }
    return false;
  }
}

function clipCheck(check: Check, index: RailIndex, lines: SteelLine[]) {
  let run: Vec2[] = [];
  const flush = () => {
    if (run.length > 1 && Math.hypot(run[0].x - run[run.length - 1].x, run[0].y - run[run.length - 1].y) > 0.2) {
      lines.push({ points: run, bbox: bounds(run, 0.2) });
      index.add('check', run);
    }
    run = [];
  };
  for (let i = 1; i < check.points.length; i++) {
    const a = check.points[i - 1], b = check.points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / 0.025));
    let previous = a;
    for (let j = 1; j <= n; j++) {
      const p = { x: a.x + (b.x - a.x) * j / n, y: a.y + (b.y - a.y) * j / n };
      if (index.conflicts(check, previous, p)) flush();
      else {
        if (!run.length) run.push(previous);
        if (j === 1 || run.length === 1) run.push(p);
        else run[run.length - 1] = p;
      }
      previous = p;
    }
  }
  flush();
}

const detailCache = createMapCache<TrackDetail>();

export function getTrackDetail(map: YardMapData, compiled: Record<string, CompiledEdge>): TrackDetail {
  const cached = detailCache.get(map);
  if (cached) return cached;
  const dimensions = trackDimensions(map);
  const { works, ways, cuts, guides, joints } = compilePanels(map, compiled, dimensions);
  const exclusions = new SleeperExclusionRegistry();
  const clusters = groupPanels(map, works, dimensions);
  const index = new RailIndex();
  const rails: SteelLine[] = joints;
  for (const line of joints) index.add('joint', line.points);
  for (const way of ways.values()) {
    for (const side of sides) {
      const h = side * (dimensions.gauge + dimensions.railHead) / 2;
      for (const [lo, hi] of cuts.getVisibleSpans(way.id, side, endOf(way.pts))) {
        if (hi - lo < 0.001) continue;
        const points = slice(way, lo, hi).map((p) => offsetPoint(p, h));
        rails.push({ points, bbox: bounds(points, 0.3) });
        index.add((way.owner ?? way.id) + ':' + side, points);
      }
    }
  }
  // A synthetic slip chord or delayed arm also suppresses original short ties.
  for (const edge of map.edges) {
    for (const side of sides) {
      for (const [lo, hi] of cuts.getMergedCutouts(edge.id, side)) exclusions.addExclusion(edge.id, lo, hi);
    }
  }
  for (const w of clusters) {
    timber(w, dimensions, exclusions);
    for (const pair of w.blades) {
      for (const leaf of [pair.straight, pair.diverging]) {
        index.add('blade', leaf.sections.map((p) => p.outer));
      }
    }
  }
  for (const w of clusters) {
    w.checks.sort((a, b) => Number(a.kind === 'guard') - Number(b.kind === 'guard'));
    for (const c of w.checks) clipCheck(c, index, c.kind === 'guard' ? w.guards : w.wings);
    w.checks.length = 0;
    w.ranges.length = 0;
  }
  const detail = { dimensions, clusters, rails, exclusions, guides };
  detailCache.set(map, detail);
  return detail;
}
