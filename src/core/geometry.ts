import {
  ChainEdge,
  CompiledEdge,
  Consist,
  ConsistGeometrySnapshot,
  EdgeSpan,
  Pose,
  TrackEdge,
  TrackNode,
  Vec2,
  YardMapData,
} from './types';
import { createVehicleOBB } from './sat';
import { createMapCache } from './mapCache';
export { invalidateMapCaches } from './mapCache';

import { bodyOffsets, computeConsistLength } from '../rolling-stock/geometry';
export { COUPLER_GAP, COUPLER_REACH, computeConsistLength } from '../rolling-stock/geometry';

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function evalQuadratic(p0: Vec2, p1: Vec2, p2: Vec2, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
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

export function normalizeAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function lerpAngle(a: number, b: number, t: number): number {
  const diff = normalizeAngle(b - a);
  return normalizeAngle(a + diff * t);
}

export function compileEdge(
  edge: TrackEdge,
  nodeMap: Map<string, TrackNode>
): CompiledEdge {
  const fromNode = nodeMap.get(edge.fromNodeId);
  const toNode = nodeMap.get(edge.toNodeId);
  if (!fromNode || !toNode) {
    throw new Error(
      `Edge ${edge.id} references missing node (${edge.fromNodeId} -> ${edge.toNodeId})`
    );
  }

  let pts: Vec2[];
  switch (edge.geometry.type) {
    case 'line':
      pts = [fromNode.pos, toNode.pos];
      break;
    case 'quadratic': {
      const steps = 64;
      pts = [];
      for (let i = 0; i <= steps; i++) {
        pts.push(
          evalQuadratic(fromNode.pos, edge.geometry.control, toNode.pos, i / steps)
        );
      }
      break;
    }
    case 'cubic': {
      const steps = 96;
      pts = [];
      for (let i = 0; i <= steps; i++) {
        pts.push(
          evalCubic(
            fromNode.pos,
            edge.geometry.control1,
            edge.geometry.control2,
            toNode.pos,
            i / steps
          )
        );
      }
      break;
    }
    case 'polyline': {
      pts = [fromNode.pos, ...edge.geometry.points, toNode.pos];
      break;
    }
  }

  // Deduplicate identical adjacent points
  const clean: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (dist(clean[clean.length - 1], pts[i]) > 1e-6) {
      clean.push(pts[i]);
    }
  }
  if (clean.length < 2) {
    clean.push({ x: fromNode.pos.x + 1e-4, y: fromNode.pos.y });
  }

  const samples = [];
  let accum = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < clean.length; i++) {
    if (i > 0) {
      accum += dist(clean[i - 1], clean[i]);
    }
    const prev = i > 0 ? clean[i - 1] : clean[i];
    const next = i < clean.length - 1 ? clean[i + 1] : clean[i];
    const angle = Math.atan2(next.y - prev.y, next.x - prev.x);
    const pt = clean[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
    samples.push({ s: accum, x: pt.x, y: pt.y, angle });
  }

  return {
    edge,
    samples,
    length: accum,
    bbox: { minX, maxX, minY, maxY },
  };
}

const compiledEdgesCache = createMapCache<Record<string, CompiledEdge>>();

export function compileMapEdges(map: YardMapData): Record<string, CompiledEdge> {
  const cached = compiledEdgesCache.get(map);
  if (cached) return cached;
  const nodeMap = new Map<string, TrackNode>();
  for (const n of map.nodes) {
    nodeMap.set(n.id, n);
  }
  const result: Record<string, CompiledEdge> = {};
  for (const e of map.edges) {
    result[e.id] = compileEdge(e, nodeMap);
  }
  compiledEdgesCache.set(map, result);
  return result;
}

export function sampleEdge(compiled: CompiledEdge, rawS: number): Pose {
  const { samples, length } = compiled;
  const s = Math.max(0, Math.min(length, rawS));
  if (samples.length === 1) {
    return { x: samples[0].x, y: samples[0].y, angle: samples[0].angle };
  }
  if (s <= 0) {
    return { x: samples[0].x, y: samples[0].y, angle: samples[0].angle };
  }
  if (s >= length) {
    const last = samples[samples.length - 1];
    return { x: last.x, y: last.y, angle: last.angle };
  }

  // Binary search segment
  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const span = b.s - a.s;
  const t = span > 1e-9 ? (s - a.s) / span : 0;
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    angle: Math.atan2(b.y - a.y, b.x - a.x),
  };
}

export interface ChainPoint {
  chainIndex: number;
  edgeId: string;
  dir: 1 | -1; // still points B->A
  s: number;
  overflowDist?: number; // meters extending virtually beyond a portal boundary
}

/**
 * Samples a ChainPoint pose; when `overflowDist` is positive (train tail still outside a portal),
 * linearly extends along the tangent opposite to `dir` so cars glide smoothly into the map without stacking.
 */
export function sampleChainPointPose(
  pt: ChainPoint,
  compiledEdges: Record<string, CompiledEdge>
): Pose {
  const base = sampleEdge(compiledEdges[pt.edgeId], pt.s);
  if (pt.overflowDist && pt.overflowDist > 1e-6) {
    const backSign = -pt.dir;
    return {
      x: base.x + Math.cos(base.angle) * backSign * pt.overflowDist,
      y: base.y + Math.sin(base.angle) * backSign * pt.overflowDist,
      angle: base.angle,
    };
  }
  return base;
}

/**
 * Walks backward (from A-end toward B-end) along `chain` starting at `headS` by `offset` meters.
 * Also returns the exact edge spans crossed along the way (clamped inside `[0, length]`).
 */
export function walkBackwardAlongChain(
  chain: ChainEdge[],
  headS: number,
  offset: number,
  compiledEdges: Record<string, CompiledEdge>,
  collectSpans?: EdgeSpan[],
  collectNodes?: Set<string>
): ChainPoint {
  let rem = Math.max(0, offset);
  let idx = 0;
  let s = headS;

  while (idx < chain.length) {
    const seg = chain[idx];
    const comp = compiledEdges[seg.edgeId];
    if (!comp) {
      return { chainIndex: idx, edgeId: seg.edgeId, dir: seg.dir, s };
    }
    const avail = seg.dir === 1 ? s : comp.length - s;
    if (rem <= avail || idx === chain.length - 1) {
      const overflowDist = rem > avail ? rem - avail : 0;
      const endS = Math.max(0, Math.min(comp.length, s - seg.dir * Math.min(rem, avail)));
      if (collectSpans) {
        collectSpans.push({
          edgeId: seg.edgeId,
          sMin: Math.min(s, endS),
          sMax: Math.max(s, endS),
        });
      }
      return {
        chainIndex: idx,
        edgeId: seg.edgeId,
        dir: seg.dir,
        s: endS,
        overflowDist: overflowDist > 1e-6 ? overflowDist : undefined,
      };
    }

    // Consume the rest of this segment and cross into chain[idx + 1]
    const exitS = seg.dir === 1 ? 0 : comp.length;
    if (collectSpans) {
      collectSpans.push({
        edgeId: seg.edgeId,
        sMin: Math.min(s, exitS),
        sMax: Math.max(s, exitS),
      });
    }
    if (collectNodes) {
      const nodeId = seg.dir === 1 ? comp.edge.fromNodeId : comp.edge.toNodeId;
      collectNodes.add(nodeId);
    }

    rem -= avail;
    idx += 1;
    const nextSeg = chain[idx];
    const nextComp = compiledEdges[nextSeg.edgeId];
    s = nextSeg.dir === 1 ? nextComp.length : 0;
  }

  const last = chain[chain.length - 1];
  return { chainIndex: chain.length - 1, edgeId: last.edgeId, dir: last.dir, s };
}

/**
 * Computes exact world poses (using front/rear bogie centers), OBBs,
 * occupied edge spans, straddled node IDs, and virtual out-of-portal distances for a consist.
 * Supports BOTH entry virtual extension (`overflowDist`) and exit virtual extension (`portalExit`).
 */
export function evaluateConsistGeometry(
  consist: Consist,
  compiledEdges: Record<string, CompiledEdge>
): ConsistGeometrySnapshot {
  const totalLength = computeConsistLength(consist.vehicles);
  const occupiedEdgeSpans: EdgeSpan[] = [];
  const occupiedNodeSet = new Set<string>();
  const vehiclePoses: Pose[] = [];
  const vehicleOBBs = [];
  const vehicleOutDistM: number[] = [];

  const mergeSpans = () => {
    const spanMap = new Map<string, EdgeSpan>();
    for (const sp of occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin <= 1e-4) continue;
      const existing = spanMap.get(sp.edgeId);
      if (existing) {
        existing.sMin = Math.min(existing.sMin, sp.sMin);
        existing.sMax = Math.max(existing.sMax, sp.sMax);
      } else {
        spanMap.set(sp.edgeId, { ...sp });
      }
    }
    return Array.from(spanMap.values());
  };

  // --- Exiting through a portal (virtual outward ray beyond exit boundary) ---
  if (consist.portalExit) {
    const pe = consist.portalExit;
    const exitComp = compiledEdges[pe.edgeId];
    if (exitComp) {
      const exitS = pe.outwardDir === 1 ? exitComp.length : 0;
      const exitBase = sampleEdge(exitComp, exitS);
      const outDirX = Math.cos(exitBase.angle) * pe.outwardDir;
      const outDirY = Math.sin(exitBase.angle) * pe.outwardDir;

      // Check whether A-end (head) or B-end (tail) is the exiting leading end
      const headSeg = consist.chain[0];
      const aEndExiting = headSeg.edgeId === pe.edgeId && headSeg.dir === pe.outwardDir;

      // Compute remaining in-yard occupied spans (tail strictly inside `[0, length]`)
      const remainingInside = Math.max(0, totalLength - pe.overshootM);
      let tailPt: ChainPoint;
      if (aEndExiting) {
        if (remainingInside > 0.01) {
          tailPt = walkBackwardAlongChain(
            consist.chain,
            exitS,
            remainingInside,
            compiledEdges,
            occupiedEdgeSpans,
            occupiedNodeSet
          );
        } else {
          tailPt = {
            chainIndex: 0,
            edgeId: pe.edgeId,
            dir: headSeg.dir,
            s: exitS,
            overflowDist: pe.overshootM - totalLength,
          };
        }
      } else {
        // B-end exiting: A-end sits inside at headS, walk backward up to remainingInside
        tailPt = walkBackwardAlongChain(
          consist.chain,
          consist.headS,
          Math.max(0, remainingInside),
          compiledEdges,
          occupiedEdgeSpans,
          occupiedNodeSet
        );
      }

      const sampleAtOffsetFromAEnd = (offsetFromA: number): { pose: Pose; outDist: number } => {
        const distFromExitingEnd = aEndExiting ? offsetFromA : totalLength - offsetFromA;
        if (distFromExitingEnd < pe.overshootM) {
          const outDist = pe.overshootM - distFromExitingEnd;
          return {
            pose: {
              x: exitBase.x + outDirX * outDist,
              y: exitBase.y + outDirY * outDist,
              angle: exitBase.angle,
            },
            outDist,
          };
        }
        const insideDist = distFromExitingEnd - pe.overshootM;
        if (aEndExiting) {
          const pt = walkBackwardAlongChain(consist.chain, exitS, insideDist, compiledEdges);
          return { pose: sampleChainPointPose(pt, compiledEdges), outDist: pt.overflowDist ?? 0 };
        }
        const pt = walkBackwardAlongChain(consist.chain, consist.headS, offsetFromA, compiledEdges);
        return { pose: sampleChainPointPose(pt, compiledEdges), outDist: pt.overflowDist ?? 0 };
      };

      let cursor = 0;
      for (let i = 0; i < consist.vehicles.length; i++) {
        const v = consist.vehicles[i];
        const offsets = bodyOffsets(v, cursor, consist.vehicles[i + 1]);
        const f = sampleAtOffsetFromAEnd(offsets.frontBogie);
        const r = sampleAtOffsetFromAEnd(offsets.rearBogie);

        const cx = (f.pose.x + r.pose.x) * 0.5;
        const cy = (f.pose.y + r.pose.y) * 0.5;
        const angle = Math.atan2(f.pose.y - r.pose.y, f.pose.x - r.pose.x);

        const pose: Pose = { x: cx, y: cy, angle };
        vehiclePoses.push(pose);
        vehicleOBBs.push(createVehicleOBB(pose, v));
        vehicleOutDistM.push(Math.max(f.outDist, r.outDist));
        cursor = offsets.next;
      }

      return {
        consistId: consist.id,
        vehiclePoses,
        vehicleOBBs,
        vehicleOutDistM,
        occupiedEdgeSpans: mergeSpans(),
        occupiedNodeIds: Array.from(occupiedNodeSet),
        totalLength,
        tailEdgeId: tailPt.edgeId,
        tailDir: tailPt.dir,
        tailS: tailPt.s,
        tailChainIndex: tailPt.chainIndex,
      };
    }
  }

  // --- Standard / Entry-portal virtual extension ---
  const tailPt = walkBackwardAlongChain(
    consist.chain,
    consist.headS,
    totalLength,
    compiledEdges,
    occupiedEdgeSpans,
    occupiedNodeSet
  );

  let cursor = 0;
  for (let i = 0; i < consist.vehicles.length; i++) {
    const v = consist.vehicles[i];
    const offsets = bodyOffsets(v, cursor, consist.vehicles[i + 1]);
    const frontPt = walkBackwardAlongChain(
      consist.chain,
      consist.headS,
      offsets.frontBogie,
      compiledEdges
    );
    const rearPt = walkBackwardAlongChain(
      consist.chain,
      consist.headS,
      offsets.rearBogie,
      compiledEdges
    );

    const frontPose = sampleChainPointPose(frontPt, compiledEdges);
    const rearPose = sampleChainPointPose(rearPt, compiledEdges);

    const cx = (frontPose.x + rearPose.x) * 0.5;
    const cy = (frontPose.y + rearPose.y) * 0.5;
    const angle = Math.atan2(frontPose.y - rearPose.y, frontPose.x - rearPose.x);

    const pose: Pose = { x: cx, y: cy, angle };
    vehiclePoses.push(pose);
    vehicleOBBs.push(createVehicleOBB(pose, v));
    vehicleOutDistM.push(Math.max(frontPt.overflowDist ?? 0, rearPt.overflowDist ?? 0));

    cursor = offsets.next;
  }

  return {
    consistId: consist.id,
    vehiclePoses,
    vehicleOBBs,
    vehicleOutDistM,
    occupiedEdgeSpans: mergeSpans(),
    occupiedNodeIds: Array.from(occupiedNodeSet),
    totalLength,
    tailEdgeId: tailPt.edgeId,
    tailDir: tailPt.dir,
    tailS: tailPt.s,
    tailChainIndex: tailPt.chainIndex,
  };
}

/**
 * Returns the world position and direction of both open ends of a consist.
 */
export function getConsistEndpoints(
  consist: Consist,
  compiledEdges: Record<string, CompiledEdge>
): {
  aEnd: { edgeId: string; dir: 1 | -1; s: number; pos: Vec2 };
  bEnd: { edgeId: string; dir: 1 | -1; s: number; pos: Vec2 };
} {
  const headSeg = consist.chain[0];
  const headComp = compiledEdges[headSeg.edgeId];
  const headPose = sampleEdge(headComp, consist.headS);

  const totalLen = computeConsistLength(consist.vehicles);
  const tailPt = walkBackwardAlongChain(
    consist.chain,
    consist.headS,
    totalLen,
    compiledEdges
  );
  const tailPose = sampleChainPointPose(tailPt, compiledEdges);

  return {
    aEnd: {
      edgeId: headSeg.edgeId,
      dir: headSeg.dir,
      s: consist.headS,
      pos: { x: headPose.x, y: headPose.y },
    },
    bEnd: {
      edgeId: tailPt.edgeId,
      dir: (tailPt.dir === 1 ? -1 : 1) as 1 | -1, // outward travel dir from B-end
      s: tailPt.s,
      pos: { x: tailPose.x, y: tailPose.y },
    },
  };
}
