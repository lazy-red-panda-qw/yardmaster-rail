// Railway engineering-grade offline curvature smoothing & turnout lead curve polish.
// Pure deterministic math (ZERO React / DOM / Canvas imports).
// Runs strictly offline inside tools/osm-converter/ without modifying runtime physics or topology.

import { compileMapEdges } from '../../src/core/geometry';
import {
  CompiledEdge,
  TrackEdge,
  TrackNode,
  Vec2,
  YardMapData,
} from '../../src/core/types';
import { getYardTrackStaticCache } from '../../src/renderer/switchGeometry';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const BACKOFF_SCALES = [1.0, 0.57, 0.28, 0.0] as const;

export interface SmoothGeometryOptions {
  enabled?: boolean;
  minCurvatureRadiusM?: number;
  maxClearanceShrinkM?: number;
  straightMaxDevM?: number;
  straightMaxDeflectionDeg?: number;
}

export interface SmoothGeometryStats {
  smoothedEdges: number;
  cubicEdges: number;
  smoothedNodes: number;
  smoothedTurnouts: number;
  curvatureBackoffs: number;
  clearanceBackoffs: number;
  turnoutBackoffs: number;
  avgKinkBeforeDeg: number;
  avgKinkAfterDeg: number;
  maxKinkBeforeDeg: number;
  maxKinkAfterDeg: number;
  allTurnoutsValid: boolean;
}

export interface SmoothGeometryResult {
  edges: TrackEdge[];
  stats: SmoothGeometryStats;
  warnings: string[];
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function normalize(v: Vec2): Vec2 {
  const len = Math.hypot(v.x, v.y);
  if (len < 1e-9) return { x: 1, y: 0 };
  return { x: v.x / len, y: v.y / len };
}

function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

function rotateVec(v: Vec2, rad: number): Vec2 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
}

function angleBetweenRad(a: Vec2, b: Vec2): number {
  return Math.acos(Math.max(-1, Math.min(1, dot(normalize(a), normalize(b)))));
}

function signedAngleRad(from: Vec2, to: Vec2): number {
  return Math.atan2(cross(from, to), dot(from, to));
}

function evalCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0.x + 3 * u2 * t * p1.x + 3 * u * t2 * p2.x + t2 * t * p3.x,
    y: u2 * u * p0.y + 3 * u2 * t * p1.y + 3 * u * t2 * p2.y + t2 * t * p3.y,
  };
}

function perpDistToLine(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return dist(p, a);
  return Math.abs(dx * (a.y - p.y) - (a.x - p.x) * dy) / len;
}

function edgeRawPoints(edge: TrackEdge, nodeMap: Map<string, TrackNode>): Vec2[] {
  const fn = nodeMap.get(edge.fromNodeId);
  const tn = nodeMap.get(edge.toNodeId);
  if (!fn || !tn) return [];
  if (edge.geometry.type === 'polyline') {
    return [fn.pos, ...edge.geometry.points, tn.pos];
  }
  if (edge.geometry.type === 'cubic') {
    const out: Vec2[] = [];
    for (let i = 0; i <= 16; i++) {
      out.push(evalCubic(fn.pos, edge.geometry.control1, edge.geometry.control2, tn.pos, i / 16));
    }
    return out;
  }
  return [fn.pos, tn.pos];
}

function polylineLen(pts: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  return len;
}

/** Remove tiny redundant micro-vertices (< 3m & < 2.5 deg) strictly inside raw polylines. */
function denoiseMicroVertices(pts: Vec2[]): Vec2[] {
  if (pts.length <= 2) return pts;
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1];
    const cur = pts[i];
    const nxt = pts[i + 1];
    const dPrev = dist(prev, cur);
    const v1 = { x: cur.x - prev.x, y: cur.y - prev.y };
    const v2 = { x: nxt.x - cur.x, y: nxt.y - cur.y };
    const deflDeg = angleBetweenRad(v1, v2) * RAD2DEG;
    if (dPrev < 3.0 && deflDeg < 2.5) continue;
    out.push(cur);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function analyzeStraightness(pts: Vec2[]): {
  maxDevM: number;
  maxDeflectionDeg: number;
} {
  if (pts.length <= 2) return { maxDevM: 0, maxDeflectionDeg: 0 };
  const a = pts[0];
  const b = pts[pts.length - 1];
  let maxDevM = 0;
  let maxDeflectionDeg = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    maxDevM = Math.max(maxDevM, perpDistToLine(pts[i], a, b));
    const v1 = { x: pts[i].x - pts[i - 1].x, y: pts[i].y - pts[i - 1].y };
    const v2 = { x: pts[i + 1].x - pts[i].x, y: pts[i + 1].y - pts[i].y };
    if (Math.hypot(v1.x, v1.y) > 0.1 && Math.hypot(v2.x, v2.y) > 0.1) {
      maxDeflectionDeg = Math.max(maxDeflectionDeg, angleBetweenRad(v1, v2) * RAD2DEG);
    }
  }
  return { maxDevM, maxDeflectionDeg };
}

function buildTempMap(nodes: TrackNode[], edges: TrackEdge[]): YardMapData {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.pos.x < minX) minX = n.pos.x;
    if (n.pos.x > maxX) maxX = n.pos.x;
    if (n.pos.y < minY) minY = n.pos.y;
    if (n.pos.y > maxY) maxY = n.pos.y;
  }
  return {
    id: '_smooth_tmp',
    name: '_smooth_tmp',
    description: '',
    version: '1.0.0',
    bounds: {
      minX: Number.isFinite(minX) ? minX - 20 : -100,
      maxX: Number.isFinite(maxX) ? maxX + 20 : 100,
      minY: Number.isFinite(minY) ? minY - 20 : -100,
      maxY: Number.isFinite(maxY) ? maxY + 20 : 100,
    },
    nodes,
    edges,
    signals: [],
    initialConsists: [],
  };
}

function measureEdgeKinks(
  nodes: TrackNode[],
  compiled: Record<string, CompiledEdge>
): { avgDeg: number; maxDeg: number } {
  const kinks: number[] = [];

  // Interior sample kinks (> 0.5 deg)
  for (const comp of Object.values(compiled)) {
    const s = comp.samples;
    for (let i = 1; i < s.length - 1; i++) {
      const v1 = { x: s[i].x - s[i - 1].x, y: s[i].y - s[i - 1].y };
      const v2 = { x: s[i + 1].x - s[i].x, y: s[i + 1].y - s[i].y };
      if (Math.hypot(v1.x, v1.y) > 0.2 && Math.hypot(v2.x, v2.y) > 0.2) {
        const deg = angleBetweenRad(v1, v2) * RAD2DEG;
        if (deg > 0.5) kinks.push(deg);
      }
    }
  }

  // Degree-2 junction kinks
  const inc = new Map<string, CompiledEdge[]>();
  for (const n of nodes) inc.set(n.id, []);
  for (const comp of Object.values(compiled)) {
    inc.get(comp.edge.fromNodeId)?.push(comp);
    inc.get(comp.edge.toNodeId)?.push(comp);
  }
  const outwardTangent = (comp: CompiledEdge, nid: string): Vec2 => {
    const s = comp.samples;
    if (s.length < 2) return { x: 1, y: 0 };
    if (comp.edge.fromNodeId === nid) {
      return normalize({ x: s[1].x - s[0].x, y: s[1].y - s[0].y });
    }
    const last = s.length - 1;
    return normalize({ x: s[last - 1].x - s[last].x, y: s[last - 1].y - s[last].y });
  };
  for (const n of nodes) {
    if (n.kind !== 'junction') continue;
    const list = inc.get(n.id) ?? [];
    if (list.length !== 2) continue;
    const t1 = outwardTangent(list[0], n.id);
    const t2 = outwardTangent(list[1], n.id);
    const deg = angleBetweenRad({ x: -t1.x, y: -t1.y }, t2) * RAD2DEG;
    if (deg > 0.5) kinks.push(deg);
  }

  if (kinks.length === 0) return { avgDeg: 0, maxDeg: 0 };
  const sum = kinks.reduce((a, b) => a + b, 0);
  return {
    avgDeg: Math.round((sum / kinks.length) * 100) / 100,
    maxDeg: Math.round(Math.max(...kinks) * 100) / 100,
  };
}

function sampleEdgePoints(comp: CompiledEdge, stepM = 2.5): Vec2[] {
  const s = comp.samples;
  if (s.length <= 2 && comp.length <= stepM) {
    return s.map((sp) => ({ x: sp.x, y: sp.y }));
  }
  const out: Vec2[] = [];
  for (let target = 0; target < comp.length; target += stepM) {
    let lo = 0;
    let hi = s.length - 1;
    while (lo + 1 < hi) {
      const m = (lo + hi) >> 1;
      if (s[m].s <= target) lo = m;
      else hi = m;
    }
    const a = s[lo];
    const b = s[hi];
    const span = b.s - a.s;
    const t = span > 1e-6 ? (target - a.s) / span : 0;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  const last = s[s.length - 1];
  out.push({ x: last.x, y: last.y });
  return out;
}

function minDistanceBetweenPointSets(a: Vec2[], b: Vec2[]): number {
  let minD = Infinity;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i];
    for (let j = 0; j < b.length; j++) {
      const d = Math.hypot(pa.x - b[j].x, pa.y - b[j].y);
      if (d < minD) minD = d;
    }
  }
  return minD;
}

function computeEdgeMinRadiusAndBacktrack(comp: CompiledEdge): {
  minRadiusM: number;
  hasBacktrack: boolean;
} {
  const s = comp.samples;
  let hasBacktrack = false;
  for (let i = 1; i < s.length - 1; i++) {
    const v1 = { x: s[i].x - s[i - 1].x, y: s[i].y - s[i - 1].y };
    const v2 = { x: s[i + 1].x - s[i].x, y: s[i + 1].y - s[i].y };
    if (Math.hypot(v1.x, v1.y) > 0.05 && Math.hypot(v2.x, v2.y) > 0.05) {
      if (dot(normalize(v1), normalize(v2)) < 0.5) {
        hasBacktrack = true;
      }
    }
  }

  // Sliding ~3m window circumradius estimation
  let minRadiusM = Infinity;
  const pts = sampleEdgePoints(comp, 1.5);
  for (let i = 2; i < pts.length - 2; i++) {
    const a = pts[i - 2];
    const b = pts[i];
    const c = pts[i + 2];
    const ab = dist(a, b);
    const bc = dist(b, c);
    const ac = dist(a, c);
    const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    if (area2 < 1e-4) continue;
    const r = (ab * bc * ac) / (2 * area2);
    if (r < minRadiusM) minRadiusM = r;
  }
  return { minRadiusM, hasBacktrack };
}

function classifySwitchOutward(
  node: TrackNode,
  compiled: Record<string, CompiledEdge>
): { facing: string; straight: string; diverging: string } | null {
  const cfg = node.switchConfig;
  if (!cfg) return null;
  const ids = [cfg.facingEdgeId, cfg.straightEdgeId, cfg.divergingEdgeId];
  const outTan = (eid: string): Vec2 => {
    const comp = compiled[eid];
    if (!comp) return { x: 1, y: 0 };
    const probe = Math.min(8, comp.length * 0.8);
    const fromStart = comp.edge.fromNodeId === node.id;
    const targetS = fromStart ? probe : comp.length - probe;
    const s = comp.samples;
    let lo = 0;
    let hi = s.length - 1;
    while (lo + 1 < hi) {
      const m = (lo + hi) >> 1;
      if (s[m].s <= targetS) lo = m;
      else hi = m;
    }
    const a = s[lo];
    const b = s[hi];
    const span = b.s - a.s;
    const t = span > 1e-6 ? (targetS - a.s) / span : 0;
    const pt = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    return normalize({ x: pt.x - node.pos.x, y: pt.y - node.pos.y });
  };
  const tans = ids.map((id) => ({ id, u: outTan(id) }));
  const pairs = [
    { a: 0, b: 1, facing: 2, d: dot(tans[0].u, tans[1].u) },
    { a: 0, b: 2, facing: 1, d: dot(tans[0].u, tans[2].u) },
    { a: 1, b: 2, facing: 0, d: dot(tans[1].u, tans[2].u) },
  ].sort((x, y) => y.d - x.d);
  const best = pairs[0];
  const f = tans[best.facing];
  const tA = tans[best.a];
  const tB = tans[best.b];
  const straight = dot(f.u, tA.u) <= dot(f.u, tB.u) ? tA : tB;
  const diverging = straight === tA ? tB : tA;
  return { facing: f.id, straight: straight.id, diverging: diverging.id };
}

function fitSingleCubicToPoints(
  pts: Vec2[],
  tStart: Vec2,
  tEnd: Vec2,
  hStart: number,
  hEnd: number,
  maxTolM = 0.35
): { c1: Vec2; c2: Vec2 } | null {
  const p0 = pts[0];
  const p3 = pts[pts.length - 1];
  const c1 = { x: p0.x + tStart.x * hStart, y: p0.y + tStart.y * hStart };
  const c2 = { x: p3.x + tEnd.x * hEnd, y: p3.y + tEnd.y * hEnd };

  const samples: Vec2[] = [];
  for (let i = 0; i <= 48; i++) {
    samples.push(evalCubic(p0, c1, c2, p3, i / 48));
  }
  for (let i = 1; i < pts.length - 1; i++) {
    let minD = Infinity;
    for (let k = 0; k < samples.length; k++) {
      const d = dist(pts[i], samples[k]);
      if (d < minD) minD = d;
    }
    if (minD > maxTolM) return null;
  }
  // Ensure monotone forward progression along chord
  const chord = normalize({ x: p3.x - p0.x, y: p3.y - p0.y });
  for (let k = 1; k < samples.length; k++) {
    const seg = { x: samples[k].x - samples[k - 1].x, y: samples[k].y - samples[k - 1].y };
    if (dot(seg, chord) <= 0) return null;
  }
  return {
    c1: { x: round2(c1.x), y: round2(c1.y) },
    c2: { x: round2(c2.x), y: round2(c2.y) },
  };
}

/**
 * Main railway-engineering smoothing pipeline.
 * Never alters `nodes` positions or node IDs/connectivity.
 */
export function smoothMapGeometry(
  nodes: TrackNode[],
  edges: TrackEdge[],
  options?: SmoothGeometryOptions
): SmoothGeometryResult {
  const minCurvatureRadiusM = options?.minCurvatureRadiusM ?? 35;
  const maxClearanceShrinkM = options?.maxClearanceShrinkM ?? 0.35;
  const straightMaxDevM = options?.straightMaxDevM ?? 0.45;
  const straightMaxDeflectionDeg = options?.straightMaxDeflectionDeg ?? 1.8;

  const warnings: string[] = [];
  if (options?.enabled === false || edges.length === 0) {
    return {
      edges: edges.map((e) => ({ ...e })),
      stats: {
        smoothedEdges: 0,
        cubicEdges: edges.filter((e) => e.geometry.type === 'cubic').length,
        smoothedNodes: 0,
        smoothedTurnouts: 0,
        curvatureBackoffs: 0,
        clearanceBackoffs: 0,
        turnoutBackoffs: 0,
        avgKinkBeforeDeg: 0,
        avgKinkAfterDeg: 0,
        maxKinkBeforeDeg: 0,
        maxKinkAfterDeg: 0,
        allTurnoutsValid: true,
      },
      warnings,
    };
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(edges.map((e) => [e.id, e]));
  const nodeEdges = new Map<string, TrackEdge[]>();
  for (const n of nodes) nodeEdges.set(n.id, []);
  for (const e of edges) {
    nodeEdges.get(e.fromNodeId)?.push(e);
    nodeEdges.get(e.toNodeId)?.push(e);
  }

  // 1. Baseline measurements
  const origTempMap = buildTempMap(nodes, edges);
  const origCompiled = compileMapEdges(origTempMap);
  const origStaticCache = getYardTrackStaticCache(origTempMap, origCompiled);
  const origKinks = measureEdgeKinks(nodes, origCompiled);

  const origFrogValid = new Map<string, boolean>();
  for (const n of nodes) {
    if (n.kind === 'switch') {
      origFrogValid.set(n.id, Boolean(origStaticCache.turnouts[n.id]?.frog.frogValid));
    }
  }

  const origMinRadiusByEdge = new Map<string, number>();
  const origPtsByEdge = new Map<string, Vec2[]>();
  for (const e of edges) {
    const comp = origCompiled[e.id];
    origMinRadiusByEdge.set(e.id, computeEdgeMinRadiusAndBacktrack(comp).minRadiusM);
    origPtsByEdge.set(e.id, sampleEdgePoints(comp, 2.5));
  }

  // Collect nearby non-adjacent edge pairs for parallel-track clearance guard
  const nearbyPairs: Array<{ aId: string; bId: string; dOrig: number }> = [];
  for (let i = 0; i < edges.length; i++) {
    const ea = edges[i];
    const ba = origCompiled[ea.id].bbox;
    for (let j = i + 1; j < edges.length; j++) {
      const eb = edges[j];
      if (
        ea.fromNodeId === eb.fromNodeId ||
        ea.fromNodeId === eb.toNodeId ||
        ea.toNodeId === eb.fromNodeId ||
        ea.toNodeId === eb.toNodeId
      ) {
        continue;
      }
      const bb = origCompiled[eb.id].bbox;
      if (
        ba.maxX + 12 < bb.minX ||
        ba.minX - 12 > bb.maxX ||
        ba.maxY + 12 < bb.minY ||
        ba.minY - 12 > bb.maxY
      ) {
        continue;
      }
      const dOrig = minDistanceBetweenPointSets(
        origPtsByEdge.get(ea.id)!,
        origPtsByEdge.get(eb.id)!
      );
      if (dOrig <= 12) {
        nearbyPairs.push({ aId: ea.id, bId: eb.id, dOrig });
      }
    }
  }

  // 2. Denoise micro-vertices & classify protected straight tracks
  const cleanPtsByEdge = new Map<string, Vec2[]>();
  const edgeLenByEdge = new Map<string, number>();
  const isProtectedStraight = new Map<string, boolean>();
  const rawOutwardChord = (eid: string, nid: string): Vec2 => {
    const pts = cleanPtsByEdge.get(eid)!;
    if (pts.length < 2) return { x: 1, y: 0 };
    const e = edgeMap.get(eid)!;
    if (e.fromNodeId === nid) {
      return normalize({ x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y });
    }
    const last = pts.length - 1;
    return normalize({ x: pts[last - 1].x - pts[last].x, y: pts[last - 1].y - pts[last].y });
  };

  for (const e of edges) {
    const raw = denoiseMicroVertices(edgeRawPoints(e, nodeMap));
    cleanPtsByEdge.set(e.id, raw);
    const len = polylineLen(raw);
    edgeLenByEdge.set(e.id, len);
    const st = analyzeStraightness(raw);
    const eligibleStraight =
      e.trackType === 'platform' ||
      e.trackType === 'yard' ||
      (e.trackType === 'mainline' && len >= 80);
    isProtectedStraight.set(
      e.id,
      eligibleStraight &&
        st.maxDevM < straightMaxDevM &&
        st.maxDeflectionDeg < straightMaxDeflectionDeg
    );
  }

  // 3. Compute engineering-constrained inward unit tangents at both ends of every edge
  const endTangents = new Map<string, { start: Vec2; end: Vec2 }>();
  for (const e of edges) {
    endTangents.set(e.id, {
      start: rawOutwardChord(e.id, e.fromNodeId),
      end: rawOutwardChord(e.id, e.toNodeId),
    });
  }
  const setInwardTangent = (eid: string, nid: string, dir: Vec2) => {
    const e = edgeMap.get(eid);
    const rec = endTangents.get(eid);
    if (!e || !rec) return;
    const u = normalize(dir);
    if (e.fromNodeId === nid) rec.start = u;
    else if (e.toNodeId === nid) rec.end = u;
  };

  let smoothedNodes = 0;
  let smoothedTurnouts = 0;

  for (const n of nodes) {
    const inc = nodeEdges.get(n.id) ?? [];
    if (n.kind === 'crossing' && n.crossingConfig) {
      // Lock both opposite straight-through pairs strictly collinear (180 deg)
      for (const pair of [n.crossingConfig.pairA, n.crossingConfig.pairB]) {
        const [eA, eB] = pair;
        const dA = rawOutwardChord(eA, n.id);
        const dB = rawOutwardChord(eB, n.id);
        const axis = normalize({ x: dB.x - dA.x, y: dB.y - dA.y });
        setInwardTangent(eA, n.id, { x: -axis.x, y: -axis.y });
        setInwardTangent(eB, n.id, axis);
      }
      smoothedNodes++;
    } else if (n.kind === 'junction' && inc.length === 2) {
      const [e1, e2] = inc;
      const d1 = rawOutwardChord(e1.id, n.id);
      const d2 = rawOutwardChord(e2.id, n.id);
      const bendDeg = angleBetweenRad({ x: -d1.x, y: -d1.y }, d2) * RAD2DEG;
      if (bendDeg <= 40) {
        const s1 = Boolean(isProtectedStraight.get(e1.id));
        const s2 = Boolean(isProtectedStraight.get(e2.id));
        let t: Vec2;
        if (s1 && !s2) {
          t = { x: -d1.x, y: -d1.y };
        } else if (s2 && !s1) {
          t = d2;
        } else {
          const w1 = 1 / Math.max(8, edgeLenByEdge.get(e1.id) ?? 10);
          const w2 = 1 / Math.max(8, edgeLenByEdge.get(e2.id) ?? 10);
          t = normalize({
            x: d2.x * w2 - d1.x * w1,
            y: d2.y * w2 - d1.y * w1,
          });
        }
        setInwardTangent(e1.id, n.id, { x: -t.x, y: -t.y });
        setInwardTangent(e2.id, n.id, t);
        smoothedNodes++;
      }
    } else if (n.kind === 'switch' && n.switchConfig) {
      const cfg = n.switchConfig;
      const outF = rawOutwardChord(cfg.facingEdgeId, n.id);
      const outS = rawOutwardChord(cfg.straightEdgeId, n.id);
      const outD = rawOutwardChord(cfg.divergingEdgeId, n.id);
      const sF = Boolean(isProtectedStraight.get(cfg.facingEdgeId));
      const sS = Boolean(isProtectedStraight.get(cfg.straightEdgeId));
      const throughBendDeg = angleBetweenRad({ x: -outF.x, y: -outF.y }, outS) * RAD2DEG;

      // Through axis (facing <-> straight)
      let throughAxis: Vec2;
      if (sS && !sF) {
        throughAxis = outS;
      } else if (sF && !sS) {
        throughAxis = { x: -outF.x, y: -outF.y };
      } else if (throughBendDeg <= 12) {
        throughAxis = normalize({ x: outS.x - outF.x, y: outS.y - outF.y });
      } else {
        throughAxis = outS;
      }
      setInwardTangent(cfg.facingEdgeId, n.id, { x: -throughAxis.x, y: -throughAxis.y });
      setInwardTangent(cfg.straightEdgeId, n.id, throughAxis);

      // Diverging lead angle: soften excessive raw angles while strictly respecting frog validity floor
      const thetaRaw = signedAngleRad(throughAxis, outD);
      const sign = thetaRaw >= 0 ? 1 : -1;
      const absRaw = Math.abs(thetaRaw);
      const lenD = edgeLenByEdge.get(cfg.divergingEdgeId) ?? 20;
      const lenS = edgeLenByEdge.get(cfg.straightEdgeId) ?? 20;
      const lMin = Math.min(lenD, lenS, 28);
      const minAngleRad = Math.max(
        3.8 * DEG2RAD,
        Math.asin(Math.min(0.32, 1.95 / Math.max(10, lMin)))
      );
      let targetAngle: number;
      if (absRaw <= minAngleRad) {
        targetAngle = absRaw;
      } else {
        const softened = 6.5 * DEG2RAD + (absRaw - 6.5 * DEG2RAD) * 0.35;
        targetAngle = Math.max(
          minAngleRad,
          Math.min(absRaw, softened, Math.max(minAngleRad, 11.5 * DEG2RAD))
        );
      }
      setInwardTangent(cfg.divergingEdgeId, n.id, rotateVec(throughAxis, sign * targetAngle));
      smoothedTurnouts++;
    }
  }

  // Compute min adjacent edge length for capping handle lengths safely
  const minAdjLenForNode = (nid: string, selfEdgeId: string): number => {
    let minL = Infinity;
    for (const e of nodeEdges.get(nid) ?? []) {
      if (e.id === selfEdgeId) continue;
      const l = edgeLenByEdge.get(e.id) ?? Infinity;
      if (l < minL) minL = l;
    }
    return Number.isFinite(minL) ? minL : edgeLenByEdge.get(selfEdgeId) ?? 10;
  };

  // Build candidate TrackEdge array from per-edge backoff indices
  const backoffIdx = new Map<string, number>();
  for (const e of edges) backoffIdx.set(e.id, 0);

  const buildCandidateEdge = (e: TrackEdge): TrackEdge => {
    const scale = BACKOFF_SCALES[backoffIdx.get(e.id) ?? 0];
    if (scale <= 0) {
      return { ...e, geometry: e.geometry };
    }
    const pts = cleanPtsByEdge.get(e.id)!;
    const len = edgeLenByEdge.get(e.id) ?? 1;
    const { start: tStart, end: tEnd } = endTangents.get(e.id)!;
    const protStraight = Boolean(isProtectedStraight.get(e.id));

    const startChord = normalize({ x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y });
    const endChord = normalize({
      x: pts[pts.length - 2].x - pts[pts.length - 1].x,
      y: pts[pts.length - 2].y - pts[pts.length - 1].y,
    });
    const startDevDeg = angleBetweenRad(tStart, startChord) * RAD2DEG;
    const endDevDeg = angleBetweenRad(tEnd, endChord) * RAD2DEG;

    const adjStart = minAdjLenForNode(e.fromNodeId, e.id);
    const adjEnd = minAdjLenForNode(e.toNodeId, e.id);

    // Single-span edge -> native cubic Bézier (or line if already straight)
    if (pts.length === 2) {
      if (
        (protStraight && startDevDeg < 1.0 && endDevDeg < 1.0) ||
        (startDevDeg < 0.45 && endDevDeg < 0.45)
      ) {
        return { ...e, geometry: { type: 'line' } };
      }
      const hStart = Math.min(len * 0.38 * scale, Math.max(len * 0.14 * scale, adjStart * 0.42 * scale), len * 0.42);
      const hEnd = Math.min(len * 0.38 * scale, Math.max(len * 0.14 * scale, adjEnd * 0.42 * scale), len * 0.42);
      return {
        ...e,
        geometry: {
          type: 'cubic',
          control1: {
            x: round2(pts[0].x + tStart.x * hStart),
            y: round2(pts[0].y + tStart.y * hStart),
          },
          control2: {
            x: round2(pts[1].x + tEnd.x * hEnd),
            y: round2(pts[1].y + tEnd.y * hEnd),
          },
        },
      };
    }

    // Multi-span protected straight edge -> crisp line if virtually collinear
    if (protStraight) {
      const st = analyzeStraightness(pts);
      if (st.maxDevM < 0.15) {
        return { ...e, geometry: { type: 'line' } };
      }
      return { ...e, geometry: e.geometry };
    }

    // Attempt clean single-cubic fit for short multi-span edges (<= 5 vertices)
    if (pts.length <= 5) {
      const hStart = Math.min(len * 0.35 * scale, len * 0.42);
      const hEnd = Math.min(len * 0.35 * scale, len * 0.42);
      const fit = fitSingleCubicToPoints(pts, tStart, tEnd, hStart, hEnd, 0.35);
      if (fit) {
        return {
          ...e,
          geometry: {
            type: 'cubic',
            control1: fit.c1,
            control2: fit.c2,
          },
        };
      }
    }

    // Piecewise G^1 cubic Bézier sampling across interior vertices
    const m = pts.length;
    const tangents: Vec2[] = new Array(m);
    tangents[0] = tStart;
    tangents[m - 1] = { x: -tEnd.x, y: -tEnd.y }; // oriented forward along edge
    for (let i = 1; i < m - 1; i++) {
      const cIn = { x: pts[i].x - pts[i - 1].x, y: pts[i].y - pts[i - 1].y };
      const cOut = { x: pts[i + 1].x - pts[i].x, y: pts[i + 1].y - pts[i].y };
      const lIn = Math.hypot(cIn.x, cIn.y);
      const lOut = Math.hypot(cOut.x, cOut.y);
      const defl = angleBetweenRad(cIn, cOut) * RAD2DEG;
      if (defl < 1.8 && Math.max(lIn, lOut) > 60) {
        tangents[i] = lIn >= lOut ? normalize(cIn) : normalize(cOut);
      } else {
        const uIn = normalize(cIn);
        const uOut = normalize(cOut);
        const wIn = 1 / Math.max(6, lIn);
        const wOut = 1 / Math.max(6, lOut);
        tangents[i] = normalize({
          x: uIn.x * wIn + uOut.x * wOut,
          y: uIn.y * wIn + uOut.y * wOut,
        });
      }
    }

    const sampledAll: Vec2[] = [pts[0]];
    for (let i = 0; i < m - 1; i++) {
      const p0 = pts[i];
      const p3 = pts[i + 1];
      const segLen = dist(p0, p3);
      const t0 = tangents[i];
      const t1 = tangents[i + 1];
      const h = segLen * 0.34 * scale;
      const c1 = { x: p0.x + t0.x * h, y: p0.y + t0.y * h };
      const c2 = { x: p3.x - t1.x * h, y: p3.y - t1.y * h };
      const dev1 = perpDistToLine(c1, p0, p3);
      const dev2 = perpDistToLine(c2, p0, p3);
      if (Math.max(dev1, dev2) < 0.03) {
        sampledAll.push(p3);
        continue;
      }
      const steps = Math.max(4, Math.min(28, Math.ceil(segLen / 3.0)));
      for (let k = 1; k <= steps; k++) {
        const sp = evalCubic(p0, c1, c2, p3, k / steps);
        sampledAll.push({ x: round2(sp.x), y: round2(sp.y) });
      }
    }
    const interior = sampledAll.slice(1, -1);
    return {
      ...e,
      geometry:
        interior.length === 0
          ? { type: 'line' }
          : { type: 'polyline', points: interior },
    };
  };

  // 4. Anti-degradation verification & iterative local backoff loop (up to 4 passes)
  let curvatureBackoffs = 0;
  let clearanceBackoffs = 0;
  let turnoutBackoffs = 0;
  let candidateEdges: TrackEdge[] = edges;
  let finalCompiled: Record<string, CompiledEdge> = origCompiled;
  let allTurnoutsValid = true;

  for (let pass = 0; pass < BACKOFF_SCALES.length; pass++) {
    candidateEdges = edges.map(buildCandidateEdge);
    const tmpMap = buildTempMap(nodes, candidateEdges);
    finalCompiled = compileMapEdges(tmpMap);

    const backoffEdge = (eid: string, kind: 'curvature' | 'clearance' | 'turnout'): boolean => {
      const cur = backoffIdx.get(eid) ?? 0;
      if (cur >= BACKOFF_SCALES.length - 1) return false;
      backoffIdx.set(eid, cur + 1);
      if (kind === 'curvature') curvatureBackoffs++;
      else if (kind === 'clearance') clearanceBackoffs++;
      else turnoutBackoffs++;
      return true;
    };

    let changed = false;

    // 4a. Curvature & backtracking/loop guard
    for (const e of candidateEdges) {
      if ((backoffIdx.get(e.id) ?? 0) >= BACKOFF_SCALES.length - 1) continue;
      if (e.geometry.type === 'line') continue;
      const { minRadiusM, hasBacktrack } = computeEdgeMinRadiusAndBacktrack(finalCompiled[e.id]);
      const origR = origMinRadiusByEdge.get(e.id) ?? Infinity;
      const floorR = Math.min(minCurvatureRadiusM, origR * 0.9);
      if (hasBacktrack || (minRadiusM < floorR && minRadiusM < minCurvatureRadiusM)) {
        if (backoffEdge(e.id, 'curvature')) changed = true;
      }
    }

    // 4b. Parallel track clearance guard
    const candPts = new Map<string, Vec2[]>();
    for (const e of candidateEdges) {
      candPts.set(e.id, sampleEdgePoints(finalCompiled[e.id], 2.5));
    }
    for (const pair of nearbyPairs) {
      const dNew = minDistanceBetweenPointSets(candPts.get(pair.aId)!, candPts.get(pair.bId)!);
      if (dNew < pair.dOrig - maxClearanceShrinkM && dNew < 3.8) {
        const aBack = backoffEdge(pair.aId, 'clearance');
        const bBack = backoffEdge(pair.bId, 'clearance');
        if (aBack || bBack) changed = true;
      }
    }

    // 4c. Switch topology preservation & turnoutPrimitives.ts non-degeneration check
    const candCache = getYardTrackStaticCache(tmpMap, finalCompiled);
    allTurnoutsValid = true;
    for (const n of nodes) {
      if (n.kind !== 'switch' || !n.switchConfig) continue;
      const cfg = n.switchConfig;
      const cls = classifySwitchOutward(n, finalCompiled);
      const st = candCache.turnouts[n.id];
      const wasFrogValid = origFrogValid.get(n.id) ?? false;
      const badTopology =
        !cls ||
        cls.facing !== cfg.facingEdgeId ||
        cls.straight !== cfg.straightEdgeId ||
        cls.diverging !== cfg.divergingEdgeId;
      const badFrog =
        !st ||
        !Number.isFinite(st.frog.theoreticalTip.x) ||
        !Number.isFinite(st.frog.theoreticalTip.y) ||
        !Number.isFinite(st.frog.crossingAngle) ||
        st.frog.crossingAngle < 0.045 ||
        st.bladesStatic.bladeEnd > 5.5 ||
        (wasFrogValid && !st.frog.frogValid);

      if (badTopology || badFrog) {
        allTurnoutsValid = false;
        const incIds = [cfg.facingEdgeId, cfg.straightEdgeId, cfg.divergingEdgeId];
        let anyBack = false;
        for (const eid of incIds) {
          if (backoffEdge(eid, 'turnout')) anyBack = true;
        }
        if (anyBack) {
          changed = true;
        } else {
          warnings.push(`道岔 ${n.name ?? n.id} 平滑已完全回退至原始几何`);
        }
      }
    }

    if (!changed) break;
  }

  const afterKinks = measureEdgeKinks(nodes, finalCompiled);
  let smoothedEdges = 0;
  let cubicEdges = 0;
  for (let i = 0; i < edges.length; i++) {
    if (candidateEdges[i].geometry.type === 'cubic') cubicEdges++;
    if (JSON.stringify(candidateEdges[i].geometry) !== JSON.stringify(edges[i].geometry)) {
      smoothedEdges++;
    }
  }

  return {
    edges: candidateEdges,
    stats: {
      smoothedEdges,
      cubicEdges,
      smoothedNodes,
      smoothedTurnouts,
      curvatureBackoffs,
      clearanceBackoffs,
      turnoutBackoffs,
      avgKinkBeforeDeg: origKinks.avgDeg,
      avgKinkAfterDeg: afterKinks.avgDeg,
      maxKinkBeforeDeg: origKinks.maxDeg,
      maxKinkAfterDeg: afterKinks.maxDeg,
      allTurnoutsValid,
    },
    warnings,
  };
}
