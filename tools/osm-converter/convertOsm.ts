import { compileMapEdges } from '../../src/core/geometry';
import { computeSignalWorldAnchor, getYardTrackStaticCache } from '../../src/renderer/switchGeometry';
import { validateMap } from '../../src/core/topology';
import { applyTrackwork } from './trackwork';
import { smoothMapGeometry } from './smoothGeometry';
import type {
  BasemapBuilding,
  BasemapLandusePolygon,
  BasemapRoad,
  BasemapWaterPolygon,
  BasemapWaterway,
  MapBasemapData,
  MapBounds,
  SignalAspect,
  SignalDef,
  SignalSide,
  TrackEdge,
  TrackNode,
  TrackType,
  Vec2,
  YardMapData,
} from '../../src/core/types';
import type {
  BasemapStats,
  BlockSubdivisionItem,
  BuiltEdgeInfo,
  ConversionReport,
  OsmNode,
  OsmRawData,
  OsmRelation,
  OsmWay,
  PortalRule,
  ProjectionHelper,
  StationProfile,
} from './types';

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function perpDistToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function douglasPeucker(pts: Vec2[], epsilon: number): Vec2[] {
  if (pts.length <= 2) return pts;
  let maxD = 0;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDistToSegment(pts[i], pts[0], pts[pts.length - 1]);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > epsilon) {
    const left = douglasPeucker(pts.slice(0, idx + 1), epsilon);
    const right = douglasPeucker(pts.slice(idx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [pts[0], pts[pts.length - 1]];
}

function cleanPolyline(pts: Vec2[], minSegM = 1.5, dpEpsM = 0.35): Vec2[] {
  if (pts.length <= 2) return pts;
  const filtered: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    if (dist(filtered[filtered.length - 1], pts[i]) >= minSegM) {
      filtered.push(pts[i]);
    }
  }
  filtered.push(pts[pts.length - 1]);
  const simplified = douglasPeucker(filtered, dpEpsM);
  // Final rounding to 2 decimals for clean JSON size
  return simplified.map((p) => ({
    x: Math.round(p.x * 100) / 100,
    y: Math.round(p.y * 100) / 100,
  }));
}

function polylineLength(pts: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  return len;
}

/**
 * Splits a polyline at strictly increasing cumulative arc-length offsets while
 * preserving every original interior vertex in its exact sub-segment.
 */
function splitPolylineAtArcLengths(pts: Vec2[], splitDists: number[]): Vec2[][] {
  if (pts.length < 2 || splitDists.length === 0) return [pts];
  const segments: Vec2[][] = [];
  let current: Vec2[] = [pts[0]];
  let splitIdx = 0;
  let acc = 0;

  for (let i = 1; i < pts.length; i++) {
    let segStart = pts[i - 1];
    const segEnd = pts[i];
    let segLen = dist(segStart, segEnd);

    while (splitIdx < splitDists.length && acc + segLen >= splitDists[splitIdx] - 1e-6) {
      const target = splitDists[splitIdx];
      const rem = Math.max(0, target - acc);
      const t = segLen > 1e-6 ? Math.min(1, rem / segLen) : 0;
      const splitPt: Vec2 = {
        x: Math.round((segStart.x + (segEnd.x - segStart.x) * t) * 100) / 100,
        y: Math.round((segStart.y + (segEnd.y - segStart.y) * t) * 100) / 100,
      };
      current.push(splitPt);
      segments.push(current);
      current = [splitPt];
      acc = target;
      segStart = splitPt;
      segLen = dist(segStart, segEnd);
      splitIdx++;
    }

    current.push(segEnd);
    acc += segLen;
  }

  if (current.length >= 2) {
    segments.push(current);
  }
  return segments;
}

interface CubicSegment {
  p0: Vec2;
  c1: Vec2;
  c2: Vec2;
  p3: Vec2;
}

function evalCubicPt(p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0.x + 3 * u2 * t * c1.x + 3 * u * t2 * c2.x + t2 * t * p3.x,
    y: u2 * u * p0.y + 3 * u2 * t * c1.y + 3 * u * t2 * c2.y + t2 * t * p3.y,
  };
}

function deCasteljauSplit(seg: CubicSegment, t: number): [CubicSegment, CubicSegment] {
  const lerp = (a: Vec2, b: Vec2): Vec2 => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  const p01 = lerp(seg.p0, seg.c1);
  const p12 = lerp(seg.c1, seg.c2);
  const p23 = lerp(seg.c2, seg.p3);
  const p012 = lerp(p01, p12);
  const p123 = lerp(p12, p23);
  const p0123 = lerp(p012, p123);
  return [
    { p0: seg.p0, c1: p01, c2: p012, p3: p0123 },
    { p0: p0123, c1: p123, c2: p23, p3: seg.p3 },
  ];
}

/**
 * Lossless De Casteljau subdivision of a cubic Bézier curve at strictly increasing arc-length offsets.
 * Guarantees exact C^∞ curvature continuity across every newly inserted block-split junction.
 */
export function splitCubicAtArcLengths(
  p0: Vec2,
  c1: Vec2,
  c2: Vec2,
  p3: Vec2,
  splitDists: number[]
): CubicSegment[] {
  if (splitDists.length === 0) return [{ p0, c1, c2, p3 }];
  const SAMPLES = 256;
  const arc: number[] = [0];
  let prev = p0;
  for (let i = 1; i <= SAMPLES; i++) {
    const cur = evalCubicPt(p0, c1, c2, p3, i / SAMPLES);
    arc.push(arc[i - 1] + dist(prev, cur));
    prev = cur;
  }

  const ts: number[] = splitDists.map((targetS) => {
    const s = Math.max(0, Math.min(arc[SAMPLES], targetS));
    let lo = 0;
    let hi = SAMPLES;
    while (lo + 1 < hi) {
      const m = (lo + hi) >> 1;
      if (arc[m] <= s) lo = m;
      else hi = m;
    }
    const span = arc[hi] - arc[lo];
    const frac = span > 1e-9 ? (s - arc[lo]) / span : 0;
    return (lo + frac) / SAMPLES;
  });

  const out: CubicSegment[] = [];
  let rem: CubicSegment = { p0, c1, c2, p3 };
  let tPrev = 0;
  for (const t of ts) {
    const denom = 1 - tPrev;
    const tLocal = denom > 1e-9 ? Math.max(0.001, Math.min(0.999, (t - tPrev) / denom)) : 0.5;
    const [left, right] = deCasteljauSplit(rem, tLocal);
    out.push({
      p0: left.p0,
      c1: { x: Math.round(left.c1.x * 100) / 100, y: Math.round(left.c1.y * 100) / 100 },
      c2: { x: Math.round(left.c2.x * 100) / 100, y: Math.round(left.c2.y * 100) / 100 },
      p3: { x: Math.round(left.p3.x * 100) / 100, y: Math.round(left.p3.y * 100) / 100 },
    });
    rem = {
      p0: { x: Math.round(right.p0.x * 100) / 100, y: Math.round(right.p0.y * 100) / 100 },
      c1: right.c1,
      c2: right.c2,
      p3: right.p3,
    };
    tPrev = t;
  }
  out.push({
    p0: rem.p0,
    c1: { x: Math.round(rem.c1.x * 100) / 100, y: Math.round(rem.c1.y * 100) / 100 },
    c2: { x: Math.round(rem.c2.x * 100) / 100, y: Math.round(rem.c2.y * 100) / 100 },
    p3: rem.p3,
  });
  return out;
}

/**
 * Cuts a polyline starting from `pts[0]` (junction end) to `targetLenM`, keeping the junction end.
 */
function trimPolylineFromStart(pts: Vec2[], targetLenM: number): Vec2[] {
  if (pts.length < 2) return pts;
  const out: Vec2[] = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (acc + seg >= targetLenM) {
      const rem = targetLenM - acc;
      const t = seg > 1e-6 ? rem / seg : 0;
      out.push({
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
      });
      return out;
    }
    out.push(pts[i]);
    acc += seg;
  }
  return out;
}

function unitTangentFromStart(pts: Vec2[], probeDistM = 8): Vec2 {
  if (pts.length < 2) return { x: 1, y: 0 };
  const p0 = pts[0];
  let acc = 0;
  let target = pts[pts.length - 1];
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (acc + seg >= probeDistM) {
      const t = seg > 1e-6 ? (probeDistM - acc) / seg : 0;
      target = {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
      };
      break;
    }
    acc += seg;
  }
  const dx = target.x - p0.x;
  const dy = target.y - p0.y;
  const L = Math.hypot(dx, dy) || 1;
  return { x: dx / L, y: dy / L };
}

function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

interface RawAdjEntry {
  neighbor: number;
  way: OsmWay;
  segKey: string;
}

interface ExtractedChain {
  edgeId: string;
  fromOsmId: number;
  toOsmId: number;
  pts: Vec2[]; // includes endpoints
  length: number;
  osmWayIds: number[];
  osmNames: string[];
  osmUsage?: string;
  osmService?: string;
  trimmedPortalRule?: PortalRule;
  trimmedEnd?: 'from' | 'to';
  syntheticPortalNodeId?: string;
}

function shouldExcludeWay(way: OsmWay, profile: StationProfile): boolean {
  const t = way.tags;
  if (!t || t.railway !== 'rail') return true;
  if (t.disused || t.abandoned || t.construction || t.proposed || t.razed) return true;
  if (t.gauge && profile.excludeGauges?.includes(t.gauge)) return true;
  const op = t.operator || '';
  if (op && profile.excludeOperators?.some((re) => re.test(op))) return true;
  const name = t.name || '';
  if (name && profile.excludeNamePatterns?.some((re) => re.test(name))) return true;
  return false;
}

function computeAutoRotationDeg(
  ways: OsmWay[],
  nodeMap: Map<number, OsmNode>,
  projectRaw: (lat: number, lon: number) => Vec2
): number {
  const mainWays = ways.filter((w) => w.tags?.usage === 'main');
  const pool = mainWays.length > 0 ? mainWays : ways;
  let vx = 0;
  let vy = 0;
  for (const w of pool) {
    if (w.nodes.length < 2) continue;
    const n0 = nodeMap.get(w.nodes[0]);
    const n1 = nodeMap.get(w.nodes[w.nodes.length - 1]);
    if (!n0 || !n1) continue;
    const a = projectRaw(n0.lat, n0.lon);
    const b = projectRaw(n1.lat, n1.lon);
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    if (dx < 0) {
      dx = -dx;
      dy = -dy;
    }
    vx += dx;
    vy += dy;
  }
  const mainAngle = (Math.atan2(vy, vx) * 180) / Math.PI;
  return Math.round(-mainAngle * 100) / 100;
}

function mapDefaultTrackType(usage?: string, service?: string): TrackType {
  if (usage === 'main') return 'mainline';
  if (service === 'crossover') return 'lead';
  if (service === 'siding') return 'yard';
  if (service === 'yard') return 'yard';
  if (service === 'spur') return 'yard';
  return 'yard';
}

function mapDefaultSpeedMps(trackType: TrackType): number {
  switch (trackType) {
    case 'mainline':
      return 16.0;
    case 'yard':
      return 8.5;
    case 'platform':
      return 6.5;
    case 'headshunt':
      return 7.5;
    case 'runaround':
      return 9.0;
    case 'lead':
      return 7.0;
    case 'siding':
    case 'industry':
      return 20 / 3.6;
  }
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function polygonSignedArea(pts: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function pointsBbox(pts: Vec2[]): MapBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function bboxIntersects(a: MapBounds, b: MapBounds, pad = 0): boolean {
  return (
    a.maxX + pad >= b.minX &&
    a.minX - pad <= b.maxX &&
    a.maxY + pad >= b.minY &&
    a.minY - pad <= b.maxY
  );
}

function stitchOuterRings(rel: OsmRelation, wayMap: Map<number, OsmWay>): number[][] {
  const segs: number[][] = [];
  for (const m of rel.members ?? []) {
    if (m.type !== 'way') continue;
    if (m.role && m.role !== 'outer') continue;
    const w = wayMap.get(m.ref);
    if (w && w.nodes.length >= 2) {
      segs.push([...w.nodes]);
    }
  }
  const rings: number[][] = [];
  const used = new Set<number>();

  for (let i = 0; i < segs.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    let ring = [...segs[i]];
    let progressed = true;
    while (progressed && ring[0] !== ring[ring.length - 1]) {
      progressed = false;
      const tail = ring[ring.length - 1];
      const head = ring[0];
      for (let j = 0; j < segs.length; j++) {
        if (used.has(j)) continue;
        const s = segs[j];
        if (s[0] === tail) {
          ring.push(...s.slice(1));
          used.add(j);
          progressed = true;
          break;
        }
        if (s[s.length - 1] === tail) {
          ring.push(...[...s].reverse().slice(1));
          used.add(j);
          progressed = true;
          break;
        }
        if (s[s.length - 1] === head) {
          ring = [...s.slice(0, -1), ...ring];
          used.add(j);
          progressed = true;
          break;
        }
        if (s[0] === head) {
          ring = [...[...s].reverse().slice(0, -1), ...ring];
          used.add(j);
          progressed = true;
          break;
        }
      }
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) {
      rings.push(ring.slice(0, -1));
    }
  }
  return rings;
}

/**
 * Reusable OSM geographic basemap converter sharing the exact same projection & rotation as tracks.
 */
export function convertOsmBasemap(
  rawBasemap: OsmRawData,
  proj: ProjectionHelper,
  clipBounds: MapBounds
): { basemap: MapBasemapData; stats: BasemapStats } {
  const nodeMap = new Map<number, OsmNode>();
  const wayMap = new Map<number, OsmWay>();
  const ways: OsmWay[] = [];
  const relations: OsmRelation[] = [];

  for (const el of rawBasemap.elements) {
    if (el.type === 'node') nodeMap.set(el.id, el as OsmNode);
    else if (el.type === 'way') {
      const w = el as OsmWay;
      wayMap.set(w.id, w);
      ways.push(w);
    } else if (el.type === 'relation') {
      relations.push(el as OsmRelation);
    }
  }

  const waterPolygons: BasemapWaterPolygon[] = [];
  const waterways: BasemapWaterway[] = [];
  const landusePolygons: BasemapLandusePolygon[] = [];
  const roads: BasemapRoad[] = [];
  const buildings: BasemapBuilding[] = [];

  const projectIds = (ids: number[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const id of ids) {
      const n = nodeMap.get(id);
      if (n) out.push(proj.projectAndRotate(n.lat, n.lon));
    }
    return out;
  };

  const simplifyRing = (pts: Vec2[], eps: number): Vec2[] => {
    if (pts.length < 3) return pts;
    const closed = [...pts, pts[0]];
    const simp = douglasPeucker(closed, eps);
    const open = simp.length > 3 ? simp.slice(0, -1) : pts;
    return open.map((p) => ({ x: round1(p.x), y: round1(p.y) }));
  };

  const simplifyLine = (pts: Vec2[], eps: number): Vec2[] => {
    if (pts.length < 2) return pts;
    return douglasPeucker(pts, eps).map((p) => ({ x: round1(p.x), y: round1(p.y) }));
  };

  const processPolygon = (
    nodeIds: number[],
    tags: OsmWay['tags'] | undefined,
    name?: string
  ) => {
    if (!tags || nodeIds.length < 3) return;
    const rawPts = projectIds(nodeIds);
    if (rawPts.length < 3) return;
    const bb = pointsBbox(rawPts);
    const area = Math.abs(polygonSignedArea(rawPts));

    const isWater =
      tags.natural === 'water' ||
      tags.waterway === 'dock' ||
      tags.waterway === 'riverbank';
    if (isWater) {
      if (area < 80 || !bboxIntersects(bb, clipBounds, 220)) return;
      waterPolygons.push({
        points: simplifyRing(rawPts, 1.8),
        ...(name ? { name } : {}),
      });
      return;
    }

    if (tags.landuse) {
      if (area < 250 || !bboxIntersects(bb, clipBounds, 220)) return;
      let kind: BasemapLandusePolygon['kind'] | null = null;
      if (tags.landuse === 'industrial') kind = 'industrial';
      else if (tags.landuse === 'port') kind = 'port';
      else if (
        tags.landuse === 'grass' ||
        tags.landuse === 'forest' ||
        tags.landuse === 'meadow' ||
        tags.landuse === 'recreation_ground'
      ) {
        kind = 'green';
      } else if (tags.landuse === 'residential' || tags.landuse === 'commercial') {
        kind = 'urban';
      }
      if (!kind) return;
      landusePolygons.push({
        kind,
        points: simplifyRing(rawPts, 2.0),
      });
    }
  };

  const relWayIds = new Set<number>();
  for (const rel of relations) {
    const t = rel.tags;
    if (!t || t.type !== 'multipolygon') continue;
    const rings = stitchOuterRings(rel, wayMap);
    for (const ring of rings) {
      processPolygon(ring, t, t.name);
    }
    for (const m of rel.members ?? []) {
      if (m.type === 'way' && (!m.role || m.role === 'outer')) {
        relWayIds.add(m.ref);
      }
    }
  }

  for (const w of ways) {
    const t = w.tags;
    if (!t || w.nodes.length < 2) continue;
    const isClosed = w.nodes.length >= 4 && w.nodes[0] === w.nodes[w.nodes.length - 1];
    const openIds = isClosed ? w.nodes.slice(0, -1) : w.nodes;

    if (t.highway) {
      let kind: BasemapRoad['kind'] | null = null;
      let widthM = 5.5;
      if (t.highway === 'motorway' || t.highway === 'trunk') {
        kind = 'highway';
        widthM = 11;
      } else if (t.highway === 'primary') {
        kind = 'primary';
        widthM = 8;
      } else if (t.highway === 'secondary' || t.highway === 'tertiary') {
        kind = 'secondary';
        widthM = 5.5;
      }
      if (kind) {
        const pts = projectIds(w.nodes);
        if (pts.length >= 2 && bboxIntersects(pointsBbox(pts), clipBounds, 160)) {
          roads.push({ kind, points: simplifyLine(pts, 1.8), widthM });
        }
      }
      continue;
    }

    if (t.natural === 'water' || t.waterway === 'dock' || t.waterway === 'riverbank') {
      if (isClosed && !relWayIds.has(w.id)) {
        processPolygon(openIds, t, t.name);
      }
      continue;
    }
    if (t.waterway === 'river' || t.waterway === 'canal') {
      const pts = projectIds(w.nodes);
      if (pts.length >= 2 && bboxIntersects(pointsBbox(pts), clipBounds, 200)) {
        waterways.push({
          points: simplifyLine(pts, 1.8),
          widthM: t.waterway === 'river' ? 16 : 12,
        });
      }
      continue;
    }

    if (t.landuse && isClosed && !relWayIds.has(w.id)) {
      processPolygon(openIds, t, t.name);
      continue;
    }

    const isExplicitTank = t.man_made === 'storage_tank' || t.building === 'storage_tank';
    const isExplicitSilo = t.man_made === 'silo' || t.building === 'silo';
    if (isClosed && (isExplicitTank || isExplicitSilo || t.building)) {
      const pts = projectIds(openIds);
      if (pts.length < 3) continue;
      const bb = pointsBbox(pts);
      if (!bboxIntersects(bb, clipBounds, 140)) continue;
      const area = Math.abs(polygonSignedArea(pts));
      if (!isExplicitTank && !isExplicitSilo && area < 45) continue;

      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      const radii = pts.map((p) => Math.hypot(p.x - cx, p.y - cy));
      const meanR = radii.reduce((s, r) => s + r, 0) / radii.length;
      const variance = radii.reduce((s, r) => s + (r - meanR) ** 2, 0) / radii.length;
      const stdRatio = meanR > 1e-3 ? Math.sqrt(variance) / meanR : 1;

      if (
        isExplicitTank ||
        isExplicitSilo ||
        (pts.length >= 8 && stdRatio < 0.12 && meanR >= 3.5 && meanR <= 35)
      ) {
        buildings.push({
          kind: isExplicitSilo ? 'silo' : 'tank',
          center: { x: round1(cx), y: round1(cy) },
          radiusM: round1(Math.max(2.5, Math.min(45, meanR))),
        });
      } else {
        buildings.push({
          kind: 'building',
          points: simplifyRing(pts, 0.9),
        });
      }
    }
  }

  for (const el of rawBasemap.elements) {
    if (el.type !== 'node') continue;
    const n = el as OsmNode;
    const mm = n.tags?.man_made;
    if (mm !== 'storage_tank' && mm !== 'silo') continue;
    const p = proj.projectAndRotate(n.lat, n.lon);
    if (!bboxIntersects({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }, clipBounds, 140)) continue;
    buildings.push({
      kind: mm === 'silo' ? 'silo' : 'tank',
      center: { x: round1(p.x), y: round1(p.y) },
      radiusM: 7,
    });
  }

  const tanksAndSilos = buildings.filter((b) => b.kind === 'tank' || b.kind === 'silo').length;
  return {
    basemap: { waterPolygons, waterways, landusePolygons, roads, buildings },
    stats: {
      waterPolygons: waterPolygons.length,
      waterways: waterways.length,
      landusePolygons: landusePolygons.length,
      roads: roads.length,
      buildings: buildings.length - tanksAndSilos,
      tanksAndSilos,
    },
  };
}

export function convertOsmToYardMap(
  raw: OsmRawData,
  profile: StationProfile,
  rawBasemap?: OsmRawData,
  cliOptions?: { disableSmoothing?: boolean }
): { mapData: YardMapData; report: ConversionReport } {
  const warnings: string[] = [];

  // 1. Index raw OSM nodes & filter railway=rail ways
  const rawNodes = new Map<number, OsmNode>();
  const rawWays: OsmWay[] = [];
  const platforms: OsmWay[] = [];
  for (const el of raw.elements) {
    if (el.type === 'node') {
      rawNodes.set(el.id, el as OsmNode);
    } else if (el.type === 'way') {
      const w = el as OsmWay;
      if (w.tags?.railway === 'platform') platforms.push(w);
      if (!shouldExcludeWay(w, profile)) {
        rawWays.push(w);
      }
    }
  }

  // Build adjacency for component extraction
  const adj = new Map<number, RawAdjEntry[]>();
  const addAdj = (u: number, v: number, way: OsmWay, segIdx: number) => {
    const segKey = `${way.id}:${segIdx}`;
    if (!adj.has(u)) adj.set(u, []);
    adj.get(u)!.push({ neighbor: v, way, segKey });
  };
  for (const w of rawWays) {
    for (let i = 0; i < w.nodes.length - 1; i++) {
      const u = w.nodes[i];
      const v = w.nodes[i + 1];
      if (u === v || !rawNodes.has(u) || !rawNodes.has(v)) continue;
      addAdj(u, v, w, i);
      addAdj(v, u, w, i);
    }
  }

  // Extract largest connected component (or seed-containing component)
  const visitedNodes = new Set<number>();
  let targetComponent = new Set<number>();
  for (const nid of adj.keys()) {
    if (visitedNodes.has(nid)) continue;
    const comp = new Set<number>([nid]);
    const queue = [nid];
    visitedNodes.add(nid);
    while (queue.length > 0) {
      const u = queue.shift()!;
      for (const e of adj.get(u) ?? []) {
        if (!visitedNodes.has(e.neighbor)) {
          visitedNodes.add(e.neighbor);
          comp.add(e.neighbor);
          queue.push(e.neighbor);
        }
      }
    }
    if (profile.seedOsmNodeId && comp.has(profile.seedOsmNodeId)) {
      targetComponent = comp;
      break;
    }
    if (comp.size > targetComponent.size) {
      targetComponent = comp;
    }
  }

  if (targetComponent.size === 0) {
    throw new Error('OSM 数据中未找到任何符合条件的铁路连通网');
  }

  const keptWays = rawWays.filter((w) => w.nodes.some((nid) => targetComponent.has(nid)));

  // 2. Local metric projection + rotation
  const mPerDegLat = 110939.7;
  const mPerDegLon = 111319.5 * Math.cos((profile.originLat * Math.PI) / 180);
  const projectRaw = (lat: number, lon: number): Vec2 => ({
    x: (lon - profile.originLon) * mPerDegLon,
    y: -(lat - profile.originLat) * mPerDegLat, // screen Y down
  });

  const rotationDeg =
    profile.rotationDeg === 'auto'
      ? computeAutoRotationDeg(keptWays, rawNodes, projectRaw)
      : profile.rotationDeg;
  const rad = (rotationDeg * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  const projectAndRotate = (lat: number, lon: number): Vec2 => {
    const p = projectRaw(lat, lon);
    return {
      x: p.x * cosR - p.y * sinR,
      y: p.x * sinR + p.y * cosR,
    };
  };

  // 3. Extract topological chains between deg != 2 nodes
  const degOf = (id: number) => (adj.get(id) ?? []).length;
  const topoOsmNodeIds = new Set<number>();
  for (const nid of targetComponent) {
    if (degOf(nid) !== 2) topoOsmNodeIds.add(nid);
  }

  const portalRuleMap = new Map<number, PortalRule>();
  for (const pr of profile.portals ?? []) {
    portalRuleMap.set(pr.osmNodeId, pr);
  }
  const preserveSet = new Set<number>(profile.preserveBranches ?? []);
  const trimMarginM = profile.portalTrimMarginM ?? 180;

  const visitedSeg = new Set<string>();
  const chains: ExtractedChain[] = [];
  let chainSeq = 1;

  for (const startId of topoOsmNodeIds) {
    for (const firstEdge of adj.get(startId) ?? []) {
      if (visitedSeg.has(firstEdge.segKey)) continue;
      visitedSeg.add(firstEdge.segKey);

      const osmIds: number[] = [startId, firstEdge.neighbor];
      const wayIds = new Set<number>([firstEdge.way.id]);
      const names = new Set<string>();
      if (firstEdge.way.tags?.name) names.add(firstEdge.way.tags.name);
      const usages = new Map<string, number>();
      const services = new Map<string, number>();
      if (firstEdge.way.tags?.usage) usages.set(firstEdge.way.tags.usage, 1);
      if (firstEdge.way.tags?.service) services.set(firstEdge.way.tags.service, 1);

      let cur = firstEdge.neighbor;
      while (degOf(cur) === 2) {
        const nexts = (adj.get(cur) ?? []).filter((e) => !visitedSeg.has(e.segKey));
        if (nexts.length === 0) break;
        const ne = nexts[0];
        visitedSeg.add(ne.segKey);
        osmIds.push(ne.neighbor);
        wayIds.add(ne.way.id);
        if (ne.way.tags?.name) names.add(ne.way.tags.name);
        if (ne.way.tags?.usage) usages.set(ne.way.tags.usage, (usages.get(ne.way.tags.usage) ?? 0) + 1);
        if (ne.way.tags?.service) services.set(ne.way.tags.service, (services.get(ne.way.tags.service) ?? 0) + 1);
        cur = ne.neighbor;
      }

      let pts = osmIds.map((id) => {
        const n = rawNodes.get(id)!;
        return projectAndRotate(n.lat, n.lon);
      });
      let fromOsmId = startId;
      let toOsmId = cur;

      // Pick dominant usage / service tag along the chain
      const pickTop = (m: Map<string, number>): string | undefined => {
        let best: string | undefined;
        let max = 0;
        for (const [k, v] of m) {
          if (v > max) {
            max = v;
            best = k;
          }
        }
        return best;
      };

      const fullLen = polylineLength(pts);
      const fromIsDeg1 = degOf(fromOsmId) === 1;
      const toIsDeg1 = degOf(toOsmId) === 1;

      let trimmedPortalRule: PortalRule | undefined;
      let trimmedEnd: 'from' | 'to' | undefined;

      // Trim extremely long dead-end / portal approach legs
      const maybeTrimEnd = (end: 'from' | 'to', osmId: number, otherOsmId: number) => {
        if (degOf(otherOsmId) < 2) return;
        const rule = portalRuleMap.get(osmId);
        const isPreserved = preserveSet.has(osmId);
        if (isPreserved && !rule) return;
        const limit = rule?.trimLengthM ?? trimMarginM;
        if (!rule && fullLen <= limit + 80) return;

        if (rule) {
          trimmedPortalRule = rule;
          trimmedEnd = end;
        }
        if (fullLen > limit) {
          if (end === 'to') {
            pts = trimPolylineFromStart(pts, limit);
          } else {
            pts = trimPolylineFromStart([...pts].reverse(), limit).reverse();
          }
        }
      };

      if (toIsDeg1 && !fromIsDeg1) {
        maybeTrimEnd('to', toOsmId, fromOsmId);
      } else if (fromIsDeg1 && !toIsDeg1) {
        maybeTrimEnd('from', fromOsmId, toOsmId);
      }

      pts = cleanPolyline(pts, 1.5, 0.35);
      const len = polylineLength(pts);
      if (len < 0.5) {
        warnings.push(`跳过极短退化边 ${fromOsmId}->${toOsmId} (${len.toFixed(2)}m)`);
        continue;
      }

      chains.push({
        edgeId: `E_${chainSeq++}`,
        fromOsmId,
        toOsmId,
        pts,
        length: len,
        osmWayIds: [...wayIds],
        osmNames: [...names],
        osmUsage: pickTop(usages),
        osmService: pickTop(services),
        trimmedPortalRule,
        trimmedEnd,
      });
    }
  }

  // Build TrackNode list
  const nodeIdOfOsm = (osmId: number) => `N_${osmId}`;
  const incidentChains = new Map<string, Array<{ chain: ExtractedChain; atStart: boolean }>>();
  const ensureInc = (id: string) => {
    if (!incidentChains.has(id)) incidentChains.set(id, []);
    return incidentChains.get(id)!;
  };

  for (const ch of chains) {
    ensureInc(nodeIdOfOsm(ch.fromOsmId)).push({ chain: ch, atStart: true });
    ensureInc(nodeIdOfOsm(ch.toOsmId)).push({ chain: ch, atStart: false });
  }

  const mapNodes: TrackNode[] = [];
  for (const [nodeId, incs] of incidentChains) {
    const osmId = Number(nodeId.slice(2));
    const samplePt = incs[0].atStart ? incs[0].chain.pts[0] : incs[0].chain.pts[incs[0].chain.pts.length - 1];
    const pos: Vec2 = {
      x: Math.round(samplePt.x * 100) / 100,
      y: Math.round(samplePt.y * 100) / 100,
    };

    if (incs.length === 1) {
      const rule = portalRuleMap.get(osmId);
      if (rule) {
        mapNodes.push({
          id: nodeId,
          name: rule.label,
          kind: 'portal',
          pos,
          portalConfig: {
            label: rule.label,
            direction: rule.direction,
            role: rule.role,
          },
        });
      } else {
        mapNodes.push({
          id: nodeId,
          kind: 'buffer',
          pos,
        });
      }
    } else if (incs.length === 2) {
      mapNodes.push({
        id: nodeId,
        kind: 'junction',
        pos,
      });
    } else if (incs.length === 3) {
      // Exact outward unit tangents
      const tangents = incs.map((inc) => {
        const pts = inc.atStart ? inc.chain.pts : [...inc.chain.pts].reverse();
        return {
          edgeId: inc.chain.edgeId,
          u: unitTangentFromStart(pts, Math.min(8, inc.chain.length * 0.8)),
        };
      });
      // Pair of legs with LARGEST dot product = smallest angle = (straight, diverging)
      const pairs = [
        { a: 0, b: 1, facing: 2, d: dot(tangents[0].u, tangents[1].u) },
        { a: 0, b: 2, facing: 1, d: dot(tangents[0].u, tangents[2].u) },
        { a: 1, b: 2, facing: 0, d: dot(tangents[1].u, tangents[2].u) },
      ].sort((x, y) => y.d - x.d);

      const best = pairs[0];
      const f = tangents[best.facing];
      const tA = tangents[best.a];
      const tB = tangents[best.b];
      // Straight leg is closest to opposite direction of facing (minimum dot product)
      const straight = dot(f.u, tA.u) <= dot(f.u, tB.u) ? tA : tB;
      const diverging = straight === tA ? tB : tA;

      mapNodes.push({
        id: nodeId,
        name: `SW${mapNodes.filter((n) => n.kind === 'switch').length + 1}`,
        kind: 'switch',
        pos,
        switchConfig: {
          facingEdgeId: f.edgeId,
          straightEdgeId: straight.edgeId,
          divergingEdgeId: diverging.edgeId,
          initialState: 'straight',
          throwDurationSec: 2.5,
        },
      });
    } else if (incs.length === 4) {
      const tangents = incs.map((inc) => {
        const pts = inc.atStart ? inc.chain.pts : [...inc.chain.pts].reverse();
        return {
          edgeId: inc.chain.edgeId,
          u: unitTangentFromStart(pts, Math.min(10, inc.chain.length * 0.8)),
        };
      });
      // Choose 2+2 opposite pairings minimizing dot(a,b) + dot(c,d) (closest to -2)
      const combos: Array<[number, number, number, number]> = [
        [0, 1, 2, 3],
        [0, 2, 1, 3],
        [0, 3, 1, 2],
      ];
      let bestCombo = combos[0];
      let bestScore = Infinity;
      for (const c of combos) {
        const score =
          dot(tangents[c[0]].u, tangents[c[1]].u) +
          dot(tangents[c[2]].u, tangents[c[3]].u);
        if (score < bestScore) {
          bestScore = score;
          bestCombo = c;
        }
      }
      mapNodes.push({
        id: nodeId,
        name: `X${mapNodes.filter((n) => n.kind === 'crossing').length + 1}`,
        kind: 'crossing',
        pos,
        crossingConfig: {
          pairA: [tangents[bestCombo[0]].edgeId, tangents[bestCombo[1]].edgeId],
          pairB: [tangents[bestCombo[2]].edgeId, tangents[bestCombo[3]].edgeId],
        },
      });
    } else {
      warnings.push(`节点 ${nodeId} 度数为 ${incs.length} (>= 5)，暂不支持`);
    }
  }

  const nodeKindMap = new Map(mapNodes.map((n) => [n.id, n.kind]));

  // 4. Build TrackEdge list with OSM defaults + profile.edgeRules
  const ruleMatchCounts = new Map<string, number>();
  const prefixCounters = new Map<string, number>();
  const nextCode = (prefix: string) => {
    const c = (prefixCounters.get(prefix) ?? 0) + 1;
    prefixCounters.set(prefix, c);
    return `${prefix}${c}`;
  };

  const builtEdges: BuiltEdgeInfo[] = [];
  const mapEdges: TrackEdge[] = [];

  for (const ch of chains) {
    const fromId = nodeIdOfOsm(ch.fromOsmId);
    const toId = nodeIdOfOsm(ch.toOsmId);
    const midIdx = Math.floor(ch.pts.length / 2);
    const mid = ch.pts[midIdx];
    const isDeadEndFrom = nodeKindMap.get(fromId) === 'buffer';
    const isDeadEndTo = nodeKindMap.get(toId) === 'buffer';
    const isPortalFrom = nodeKindMap.get(fromId) === 'portal';
    const isPortalTo = nodeKindMap.get(toId) === 'portal';

    let trackType = mapDefaultTrackType(ch.osmUsage, ch.osmService);
    let maxSpeedMps = mapDefaultSpeedMps(trackType);
    let maxSpeedKmh: number | undefined;
    let platformCargoTypes: TrackEdge['platformCargoTypes'];
    let codePrefix: string | undefined;
    let label = ch.osmNames[0] || '';

    for (const rule of profile.edgeRules ?? []) {
      const used = ruleMatchCounts.get(rule.id) ?? 0;
      if (rule.maxMatches !== undefined && used >= rule.maxMatches) continue;
      const m = rule.match;
      if (m) {
        if (m.osmWayIds && !ch.osmWayIds.some((wid) => m.osmWayIds!.includes(wid))) continue;
        if (m.namePattern && !ch.osmNames.some((n) => m.namePattern!.test(n))) continue;
        if (m.midXRange && (mid.x < m.midXRange[0] || mid.x > m.midXRange[1])) continue;
        if (m.midYRange && (mid.y < m.midYRange[0] || mid.y > m.midYRange[1])) continue;
        if (m.minLengthM !== undefined && ch.length < m.minLengthM) continue;
        if (m.maxLengthM !== undefined && ch.length > m.maxLengthM) continue;
        if (m.requireDeadEnd && !(isDeadEndFrom || isDeadEndTo)) continue;
        if (m.requireService && (!ch.osmService || !m.requireService.includes(ch.osmService))) continue;
      }
      ruleMatchCounts.set(rule.id, used + 1);
      if (rule.trackType) trackType = rule.trackType;
      maxSpeedKmh = rule.maxSpeedKmh;
      if (maxSpeedKmh !== undefined) maxSpeedMps = maxSpeedKmh / 3.6;
      else if (rule.maxSpeedMps !== undefined) maxSpeedMps = rule.maxSpeedMps;
      else if (rule.trackType) maxSpeedMps = mapDefaultSpeedMps(rule.trackType);
      if (rule.platformCargoTypes) platformCargoTypes = rule.platformCargoTypes;
      if (rule.codePrefix) codePrefix = rule.codePrefix;
      if (rule.label) label = rule.label;
      break;
    }

    const defaultPrefix =
      trackType === 'mainline'
        ? 'M'
        : trackType === 'platform'
          ? 'P'
          : trackType === 'headshunt'
            ? 'HS'
            : trackType === 'lead'
              ? 'L'
              : 'Y';
    const code = nextCode(codePrefix ?? defaultPrefix);
    const interiorPts = ch.pts.slice(1, -1);

    const edge: TrackEdge = {
      id: ch.edgeId,
      code,
      name: label || code,
      fromNodeId: fromId,
      toNodeId: toId,
      trackType,
      maxSpeedMps,
      ...(maxSpeedKmh !== undefined ? { maxSpeedKmh } : {}),
      geometry:
        interiorPts.length === 0
          ? { type: 'line' }
          : { type: 'polyline', points: interiorPts },
      ...(platformCargoTypes ? { platformCargoTypes } : {}),
    };
    mapEdges.push(edge);
    builtEdges.push({
      edge,
      length: ch.length,
      mid,
      osmWayIds: ch.osmWayIds,
      osmNames: ch.osmNames,
      osmService: ch.osmService,
      osmUsage: ch.osmUsage,
      isDeadEndFrom,
      isDeadEndTo,
      isPortalFrom,
      isPortalTo,
    });
  }

  // 4.4 Railway engineering curvature smoothing & turnout lead curve polish (BEFORE auto-block split)
  const smoothEnabled =
    !cliOptions?.disableSmoothing && (profile.smoothGeometry?.enabled ?? true);
  let smoothStats: ConversionReport['smoothStats'];
  if (smoothEnabled) {
    const smoothRes = smoothMapGeometry(mapNodes, mapEdges, {
      ...profile.smoothGeometry,
      enabled: true,
    });
    smoothStats = smoothRes.stats;
    warnings.push(...smoothRes.warnings);
    const smoothedById = new Map(smoothRes.edges.map((e) => [e.id, e]));
    mapEdges.length = 0;
    mapEdges.push(...smoothRes.edges);

    // Refresh builtEdges lengths & midpoints from the smoothed geometry
    const tmpSmoothMap: YardMapData = {
      id: '_smooth_refresh',
      name: '_smooth_refresh',
      description: '',
      version: '1.0.0',
      bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100 },
      nodes: mapNodes,
      edges: mapEdges,
      signals: [],
      initialConsists: [],
    };
    const smoothCompiled = compileMapEdges(tmpSmoothMap);
    for (const bi of builtEdges) {
      const updated = smoothedById.get(bi.edge.id);
      if (updated) bi.edge = updated;
      const comp = smoothCompiled[bi.edge.id];
      if (comp) {
        bi.length = comp.length;
        const midSample = comp.samples[Math.floor(comp.samples.length / 2)];
        bi.mid = { x: midSample.x, y: midSample.y };
      }
    }
  }

  // 4.5 Auto-Block Subdivision for long through lines (mainline & long connector leads ONLY)
  // NEVER splits yard tracks, platform sidings, headshunts, or short switch connector segments.
  const subCfg = profile.autoBlockSubdivision;
  const subEnabled = subCfg?.enabled ?? true;
  const subThresholdM = subCfg?.thresholdM ?? 220;
  const subMinSegM = subCfg?.minSegmentM ?? 80;
  const eligibleTypes = new Set<TrackType>(subCfg?.eligibleTrackTypes ?? ['mainline', 'lead']);
  const origNodeById = new Map(mapNodes.map((n) => [n.id, n]));

  const replaceNodeEdgeRef = (node: TrackNode | undefined, oldEdgeId: string, newEdgeId: string) => {
    if (!node) return;
    if (node.kind === 'switch' && node.switchConfig) {
      if (node.switchConfig.facingEdgeId === oldEdgeId) node.switchConfig.facingEdgeId = newEdgeId;
      if (node.switchConfig.straightEdgeId === oldEdgeId) node.switchConfig.straightEdgeId = newEdgeId;
      if (node.switchConfig.divergingEdgeId === oldEdgeId) node.switchConfig.divergingEdgeId = newEdgeId;
    } else if (node.kind === 'crossing' && node.crossingConfig) {
      for (let k = 0; k < 2; k++) {
        if (node.crossingConfig.pairA[k] === oldEdgeId) node.crossingConfig.pairA[k] = newEdgeId;
        if (node.crossingConfig.pairB[k] === oldEdgeId) node.crossingConfig.pairB[k] = newEdgeId;
      }
    }
  };

  let maxEligibleLenBeforeM = 0;
  for (const bi of builtEdges) {
    if (eligibleTypes.has(bi.edge.trackType) && bi.length > maxEligibleLenBeforeM) {
      maxEligibleLenBeforeM = bi.length;
    }
  }

  interface BlockSplitBoundary {
    junctionNodeId: string;
    prevEdgeId: string;
    nextEdgeId: string;
    prevCode: string;
    nextCode: string;
    prevLen: number;
    nextLen: number;
    trackType: TrackType;
    allowDir1: boolean;
    allowDirNeg1: boolean;
    isDeadEndParent: boolean;
  }

  const subdividedEdges: BlockSubdivisionItem[] = [];
  const blockSplitBoundaries: BlockSplitBoundary[] = [];
  const finalMapEdges: TrackEdge[] = [];
  const finalBuiltEdges: BuiltEdgeInfo[] = [];

  for (const bi of builtEdges) {
    const e = bi.edge;
    const isEligible =
      subEnabled &&
      eligibleTypes.has(e.trackType) &&
      bi.length > subThresholdM &&
      bi.length >= subMinSegM * 2;

    if (!isEligible) {
      finalMapEdges.push(e);
      finalBuiltEdges.push(bi);
      continue;
    }

    let parts = Math.max(2, Math.ceil(bi.length / subThresholdM));
    while (parts > 2 && bi.length / parts < subMinSegM) {
      parts--;
    }

    const fromNode = origNodeById.get(e.fromNodeId);
    const toNode = origNodeById.get(e.toNodeId);
    if (!fromNode || !toNode) {
      finalMapEdges.push(e);
      finalBuiltEdges.push(bi);
      continue;
    }

    const nodeChain: string[] = [e.fromNodeId];
    const subEdgeIds: string[] = [];
    const subCodes: string[] = [];
    const subLens: number[] = [];

    if (e.geometry.type === 'cubic') {
      // Exact lossless De Casteljau subdivision preserving C^∞ curvature across split junctions
      const splitDists: number[] = [];
      for (let k = 1; k < parts; k++) {
        splitDists.push((bi.length * k) / parts);
      }
      const subCubics = splitCubicAtArcLengths(
        fromNode.pos,
        e.geometry.control1,
        e.geometry.control2,
        toNode.pos,
        splitDists
      );
      if (subCubics.length !== parts) {
        finalMapEdges.push(e);
        finalBuiltEdges.push(bi);
        continue;
      }
      for (let k = 1; k < parts; k++) {
        const sp = subCubics[k - 1].p3;
        const jId = `N_BLK_${e.id}_${k}`;
        const jNode: TrackNode = {
          id: jId,
          name: `${e.code}-J${k}`,
          kind: 'junction',
          pos: { x: Math.round(sp.x * 100) / 100, y: Math.round(sp.y * 100) / 100 },
        };
        mapNodes.push(jNode);
        origNodeById.set(jId, jNode);
        nodeChain.push(jId);
      }
      nodeChain.push(e.toNodeId);

      for (let k = 0; k < parts; k++) {
        const subId = `${e.id}_S${k + 1}`;
        const subCode = `${e.code}-${k + 1}`;
        const sc = subCubics[k];
        let subLen = 0;
        let prevPt = sc.p0;
        const midPt = evalCubicPt(sc.p0, sc.c1, sc.c2, sc.p3, 0.5);
        for (let sIdx = 1; sIdx <= 32; sIdx++) {
          const curPt = evalCubicPt(sc.p0, sc.c1, sc.c2, sc.p3, sIdx / 32);
          subLen += dist(prevPt, curPt);
          prevPt = curPt;
        }
        const subEdge: TrackEdge = {
          id: subId,
          code: subCode,
          name: e.name,
          fromNodeId: nodeChain[k],
          toNodeId: nodeChain[k + 1],
          trackType: e.trackType,
          maxSpeedMps: e.maxSpeedMps,
          ...(e.maxSpeedKmh !== undefined ? { maxSpeedKmh: e.maxSpeedKmh } : {}),
          geometry: {
            type: 'cubic',
            control1: sc.c1,
            control2: sc.c2,
          },
        };
        finalMapEdges.push(subEdge);
        finalBuiltEdges.push({
          edge: subEdge,
          length: subLen,
          mid: midPt,
          osmWayIds: bi.osmWayIds,
          osmNames: bi.osmNames,
          osmService: bi.osmService,
          osmUsage: bi.osmUsage,
          isDeadEndFrom: k === 0 ? bi.isDeadEndFrom : false,
          isDeadEndTo: k === parts - 1 ? bi.isDeadEndTo : false,
          isPortalFrom: k === 0 ? bi.isPortalFrom : false,
          isPortalTo: k === parts - 1 ? bi.isPortalTo : false,
        });
        subEdgeIds.push(subId);
        subCodes.push(subCode);
        subLens.push(subLen);
      }
    } else {
      const fullPts: Vec2[] = [
        fromNode.pos,
        ...(e.geometry.type === 'polyline' ? e.geometry.points : []),
        toNode.pos,
      ];
      const totalLen = polylineLength(fullPts);
      const splitDists: number[] = [];
      for (let k = 1; k < parts; k++) {
        splitDists.push((totalLen * k) / parts);
      }
      const subPolys = splitPolylineAtArcLengths(fullPts, splitDists);
      if (subPolys.length !== parts) {
        finalMapEdges.push(e);
        finalBuiltEdges.push(bi);
        continue;
      }

      // Create intermediate junction nodes at split points
      for (let k = 1; k < parts; k++) {
        const sp = subPolys[k - 1][subPolys[k - 1].length - 1];
        const jId = `N_BLK_${e.id}_${k}`;
        const jNode: TrackNode = {
          id: jId,
          name: `${e.code}-J${k}`,
          kind: 'junction',
          pos: { x: Math.round(sp.x * 100) / 100, y: Math.round(sp.y * 100) / 100 },
        };
        mapNodes.push(jNode);
        origNodeById.set(jId, jNode);
        nodeChain.push(jId);
      }
      nodeChain.push(e.toNodeId);

      for (let k = 0; k < parts; k++) {
        const subId = `${e.id}_S${k + 1}`;
        const subCode = `${e.code}-${k + 1}`;
        const pts = subPolys[k];
        const interior = pts.slice(1, -1);
        const subLen = polylineLength(pts);
        const subMid = pts[Math.floor(pts.length / 2)];

        const subEdge: TrackEdge = {
          id: subId,
          code: subCode,
          name: e.name,
          fromNodeId: nodeChain[k],
          toNodeId: nodeChain[k + 1],
          trackType: e.trackType,
          maxSpeedMps: e.maxSpeedMps,
          ...(e.maxSpeedKmh !== undefined ? { maxSpeedKmh: e.maxSpeedKmh } : {}),
          geometry:
            interior.length === 0
              ? { type: 'line' }
              : { type: 'polyline', points: interior },
        };
        finalMapEdges.push(subEdge);
        finalBuiltEdges.push({
          edge: subEdge,
          length: subLen,
          mid: subMid,
          osmWayIds: bi.osmWayIds,
          osmNames: bi.osmNames,
          osmService: bi.osmService,
          osmUsage: bi.osmUsage,
          isDeadEndFrom: k === 0 ? bi.isDeadEndFrom : false,
          isDeadEndTo: k === parts - 1 ? bi.isDeadEndTo : false,
          isPortalFrom: k === 0 ? bi.isPortalFrom : false,
          isPortalTo: k === parts - 1 ? bi.isPortalTo : false,
        });

        subEdgeIds.push(subId);
        subCodes.push(subCode);
        subLens.push(subLen);
      }
    }

    replaceNodeEdgeRef(fromNode, e.id, subEdgeIds[0]);
    replaceNodeEdgeRef(toNode, e.id, subEdgeIds[parts - 1]);

    // Determine traffic directions allowed by portal role if this parent edge touches a portal
    let allowDir1 = true;
    let allowDirNeg1 = true;
    if (bi.isPortalTo) {
      const role = toNode.portalConfig?.role ?? 'bidirectional';
      if (role === 'inbound') allowDir1 = false; // cannot run outward toward inbound-only portal
      if (role === 'outbound') allowDirNeg1 = false; // cannot run inward from outbound-only portal
    } else if (bi.isPortalFrom) {
      const role = fromNode.portalConfig?.role ?? 'bidirectional';
      if (role === 'outbound') allowDir1 = false; // cannot run inward from outbound-only portal
      if (role === 'inbound') allowDirNeg1 = false; // cannot run outward toward inbound-only portal
    }

    const isDeadEndParent = bi.isDeadEndFrom || bi.isDeadEndTo;
    for (let k = 0; k < parts - 1; k++) {
      blockSplitBoundaries.push({
        junctionNodeId: nodeChain[k + 1],
        prevEdgeId: subEdgeIds[k],
        nextEdgeId: subEdgeIds[k + 1],
        prevCode: subCodes[k],
        nextCode: subCodes[k + 1],
        prevLen: subLens[k],
        nextLen: subLens[k + 1],
        trackType: e.trackType,
        allowDir1,
        allowDirNeg1,
        isDeadEndParent,
      });
    }

    subdividedEdges.push({
      originalCode: e.code,
      originalLengthM: Math.round(bi.length),
      parts,
      subCodes,
      maxSubLengthM: Math.round(Math.max(...subLens)),
    });
  }

  let maxEligibleLenAfterM = 0;
  for (const bi of finalBuiltEdges) {
    if (eligibleTypes.has(bi.edge.trackType) && bi.length > maxEligibleLenAfterM) {
      maxEligibleLenAfterM = bi.length;
    }
  }

  mapEdges.length = 0;
  mapEdges.push(...finalMapEdges);
  builtEdges.length = 0;
  builtEdges.push(...finalBuiltEdges);

  // Compute map bounds
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const ch of chains) {
    for (const p of ch.pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const pad = 90;
  const bounds = {
    minX: Math.round(minX - pad),
    maxX: Math.round(maxX + pad),
    minY: Math.round(minY - pad),
    maxY: Math.round(maxY + pad),
  };

  // Optional dynamic extras (scenery, industryConfig, initialConsists)
  const extras = profile.buildDynamicExtras?.({
    edges: builtEdges,
    nodes: mapNodes,
    rawNodes,
    rawWays: keptWays,
    platforms,
    proj: { projectAndRotate, rotationDeg },
  });

  const mergedBookmarks = extras?.cameraBookmarks ?? profile.cameraBookmarks;
  const baseMap: YardMapData = {
    id: profile.id,
    name: profile.name,
    description: profile.description,
    version: profile.version,
    signalSystem: profile.signalSystem,
    ...(profile.trackwork ? { trackwork: profile.trackwork } : {}),
    northAngleDeg: Math.round(rotationDeg * 100) / 100,
    ...(profile.initialFunds !== undefined ? { initialFunds: profile.initialFunds } : {}),
    ...(profile.initialInterlockingMode ? { initialInterlockingMode: profile.initialInterlockingMode } : {}),
    ...(profile.initialUpgrades ? { initialUpgrades: profile.initialUpgrades } : {}),
    ...(mergedBookmarks?.length ? { cameraBookmarks: mergedBookmarks } : {}),
    ...(profile.trafficProfile ? { trafficProfile: profile.trafficProfile } : {}),
    ...(extras?.industryConfig ? { industryConfig: extras.industryConfig } : {}),
    bounds,
    nodes: mapNodes,
    edges: mapEdges,
    signals: [],
    scenery: extras?.scenery ?? [],
    initialConsists: extras?.initialConsists ?? [],
  };

  // Optional real OSM geographic basemap sharing exact same projection & rotation
  let basemapStats: BasemapStats | undefined;
  if (rawBasemap) {
    const bm = convertOsmBasemap(rawBasemap, { projectAndRotate, rotationDeg }, bounds);
    baseMap.basemap = bm.basemap;
    basemapStats = bm.stats;
  }

  // 5. Auto-generate signals with built-in geometric clearance verification
  const compiled = compileMapEdges(baseMap);
  const staticCache = getYardTrackStaticCache(baseMap, compiled);
  const nodeById = new Map(mapNodes.map((n) => [n.id, n]));
  const placedMasts: Vec2[] = [];
  const signals: SignalDef[] = [];
  let skippedSignals = 0;

  // Dense sample cache for fast minimum-distance check against all other edges
  const denseEdgeSamples = mapEdges.map((e) => {
    const comp = compiled[e.id];
    const pts: Vec2[] = [];
    const step = 1.5;
    for (let s = 0; s <= comp.length; s += step) {
      pts.push({ x: comp.samples[0].x, y: comp.samples[0].y }); // replaced below
      void pts.pop();
      const sm = comp.samples;
      // linear interpolation via direct loop
      let lo = 0;
      let hi = sm.length - 1;
      while (lo + 1 < hi) {
        const m = (lo + hi) >> 1;
        if (sm[m].s <= s) lo = m;
        else hi = m;
      }
      const a = sm[lo];
      const b = sm[hi];
      const t = b.s - a.s > 1e-6 ? (s - a.s) / (b.s - a.s) : 0;
      pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
    return { edgeId: e.id, bbox: comp.bbox, pts };
  });

  const isClearSignal = (cand: SignalDef): { ok: boolean; mastPos?: Vec2 } => {
    const comp = compiled[cand.edgeId];
    if (!comp || cand.s < 2 || cand.s > comp.length - 2) return { ok: false };
    const edge = comp.edge;
    // Must clear trailing switch extended sleepers on both ends
    for (const [nid, dFromNode] of [
      [edge.fromNodeId, cand.s] as const,
      [edge.toNodeId, comp.length - cand.s] as const,
    ]) {
      const node = nodeById.get(nid);
      if (node?.kind === 'switch' && node.switchConfig) {
        const isTrailing =
          node.switchConfig.straightEdgeId === edge.id ||
          node.switchConfig.divergingEdgeId === edge.id;
        if (isTrailing) {
          const st = staticCache.turnouts[nid];
          const minClear = (st ? st.frog.frogDistA + 2.4 : 13.0) + 1.2;
          if (dFromNode <= minClear) return { ok: false };
        }
      }
    }
    const anchor = computeSignalWorldAnchor(cand, compiled, profile.signalSystem);
    if (!anchor) return { ok: false };
    const mp = anchor.mastPos;
    // Distance >= 2.05m from EVERY other edge centerline
    for (const other of denseEdgeSamples) {
      if (other.edgeId === edge.id) continue;
      if (
        mp.x < other.bbox.minX - 2.5 ||
        mp.x > other.bbox.maxX + 2.5 ||
        mp.y < other.bbox.minY - 2.5 ||
        mp.y > other.bbox.maxY + 2.5
      ) {
        continue;
      }
      for (const p of other.pts) {
        if (Math.hypot(p.x - mp.x, p.y - mp.y) < 2.05) return { ok: false };
      }
    }
    // Avoid stacking signals directly on top of one another
    for (const ex of placedMasts) {
      if (Math.hypot(ex.x - mp.x, ex.y - mp.y) < 7.0) return { ok: false };
    }
    return { ok: true, mastPos: mp };
  };

  const tryPlaceSignal = (
    name: string,
    kind: SignalDef['kind'],
    edgeId: string,
    preferredS: number,
    direction: 1 | -1,
    initialAspect: SignalAspect
  ): boolean => {
    const comp = compiled[edgeId];
    if (!comp) return false;
    const defaultSide: SignalSide = profile.signalSystem === 'JP' ? 'left' : 'right';
    const altSide: SignalSide = defaultSide === 'left' ? 'right' : 'left';
    const offsets = [0, 5, 10, 16, 22, -5, -10];
    for (const sideOpt of [undefined, altSide] as Array<SignalSide | undefined>) {
      for (const off of offsets) {
        const s = Math.max(4, Math.min(comp.length - 4, preferredS + (direction === 1 ? -off : off)));
        const cand: SignalDef = {
          id: `SIG_${signals.length + 1}`,
          name,
          kind,
          edgeId,
          s: Math.round(s * 10) / 10,
          direction,
          initialAspect,
          ...(sideOpt ? { sideOverride: sideOpt } : {}),
        };
        const res = isClearSignal(cand);
        if (res.ok && res.mastPos) {
          signals.push(cand);
          placedMasts.push(res.mastPos);
          return true;
        }
      }
    }
    skippedSignals++;
    return false;
  };

  const minYardSigLen = profile.signalConfig?.minYardSignalLengthM ?? 260;
  const branchThroatMinLen = profile.signalConfig?.branchThroatMinLengthM ?? 300;

  for (const bi of builtEdges) {
    const { edge, length, isPortalFrom, isPortalTo, isDeadEndFrom, isDeadEndTo } = bi;
    if (length < 48) continue;

    // 1. Portal approach home & outbound starter signals
    if (isPortalFrom) {
      const pNode = nodeById.get(edge.fromNodeId);
      const role = pNode?.portalConfig?.role ?? 'bidirectional';
      if (role !== 'outbound') {
        tryPlaceSignal(`${edge.code} 进`, 'main', edge.id, Math.max(24, length - 45), 1, 'red');
      }
      if (role !== 'inbound') {
        tryPlaceSignal(`${edge.code} 出`, 'main', edge.id, 30, -1, 'red');
      }
      continue;
    }
    if (isPortalTo) {
      const pNode = nodeById.get(edge.toNodeId);
      const role = pNode?.portalConfig?.role ?? 'bidirectional';
      if (role !== 'outbound') {
        tryPlaceSignal(`${edge.code} 进`, 'main', edge.id, Math.min(length - 24, 45), -1, 'red');
      }
      if (role !== 'inbound') {
        tryPlaceSignal(`${edge.code} 出`, 'main', edge.id, length - 30, 1, 'red');
      }
      continue;
    }

    // 2. Mainline through-tracks & major double-ended central yard arrival/departure tracks ONLY
    // (No per-track signals inside industrial loading spurs or dead-end sidings!)
    if (edge.trackType === 'mainline' && length >= 160) {
      tryPlaceSignal(`${edge.code} 正A`, 'main', edge.id, length - 24, 1, 'green');
      tryPlaceSignal(`${edge.code} 正B`, 'main', edge.id, 24, -1, 'green');
    } else if (edge.trackType === 'yard' && length >= minYardSigLen && !isDeadEndFrom && !isDeadEndTo) {
      tryPlaceSignal(`${edge.code} 调A`, 'shunt', edge.id, length - 22, 1, 'red');
      tryPlaceSignal(`${edge.code} 调B`, 'shunt', edge.id, 22, -1, 'red');
    } else if (edge.trackType === 'lead' && length >= branchThroatMinLen) {
      // Single throat shunt signal guarding entrance to a major industrial branch (e.g. Cosmo / Port)
      tryPlaceSignal(`${edge.code} 咽喉`, 'shunt', edge.id, Math.max(26, length * 0.14), 1, 'red');
    }
  }

  // 3. Auto-block intermediate signals at newly subdivided long-line junctions
  let addedBlockSignals = 0;
  for (const bs of blockSplitBoundaries) {
    if (bs.isDeadEndParent && bs.trackType !== 'mainline') continue;
    const sigKind: SignalDef['kind'] = bs.trackType === 'mainline' ? 'main' : 'shunt';
    if (bs.allowDir1 && bs.prevLen >= 60) {
      const ok = tryPlaceSignal(
        `${bs.prevCode} 闭`,
        sigKind,
        bs.prevEdgeId,
        Math.max(18, bs.prevLen - 14),
        1,
        'green'
      );
      if (ok) addedBlockSignals++;
    }
    if (bs.allowDirNeg1 && bs.nextLen >= 60) {
      const ok = tryPlaceSignal(
        `${bs.nextCode} 闭`,
        sigKind,
        bs.nextEdgeId,
        Math.min(bs.nextLen - 18, 14),
        -1,
        'green'
      );
      if (ok) addedBlockSignals++;
    }
  }

  baseMap.signals = signals;
  applyTrackwork(baseMap, { nodes: rawNodes, ways: keptWays, project: projectAndRotate, component: targetComponent });

  // 6. Self-validate using simulation engine's own validator!
  const validation = validateMap(baseMap);
  if (!validation.valid) {
    throw new Error(
      `转换后的地图未通过 validateMap() 校验:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`
    );
  }

  const report: ConversionReport = {
    mapId: baseMap.id,
    nodes: mapNodes.length,
    edges: mapEdges.length,
    switches: mapNodes.filter((n) => n.kind === 'switch').length,
    crossings: mapNodes.filter((n) => n.kind === 'crossing').length,
    portals: mapNodes.filter((n) => n.kind === 'portal').length,
    buffers: mapNodes.filter((n) => n.kind === 'buffer').length,
    signals: signals.length,
    platforms: mapEdges.filter((e) => e.trackType === 'platform').length,
    skippedSignals,
    totalTrackKm: Math.round((builtEdges.reduce((s, e) => s + e.length, 0) / 1000) * 100) / 100,
    northAngleDeg: baseMap.northAngleDeg ?? 0,
    bounds: {
      widthM: Math.round(bounds.maxX - bounds.minX),
      heightM: Math.round(bounds.maxY - bounds.minY),
    },
    ...(basemapStats ? { basemapStats } : {}),
    ...(subEnabled
      ? {
          blockSubdivision: {
            subdividedEdges,
            maxEligibleLenBeforeM: Math.round(maxEligibleLenBeforeM),
            maxEligibleLenAfterM: Math.round(maxEligibleLenAfterM),
            addedBlockSignals,
          },
        }
      : {}),
    ...(smoothStats ? { smoothStats } : {}),
    warnings,
  };

  return { mapData: baseMap, report };
}
