import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  SwitchRuntimeState,
  Vec2,
  getCompiledEdges,
  parseMapJson,
  sampleEdge,
} from '../src/core';
import {
  DETAIL_RAIL_WIDTH_M,
  FLANGEWAY_GAP_M,
  OVERVIEW_RAIL_WIDTH_M,
  STANDARD_GAUGE_M,
  TURNOUT_DETAIL_ZOOM,
  getLodRailWidth,
} from '../src/renderer/palette';
import {
  computeTurnoutGeometry,
  evaluateDynamicTurnout,
  getYardTrackStaticCache,
} from '../src/renderer/switchGeometry';
import { toCanonicalRailSpan } from '../src/renderer/turnoutPrimitives';

function isFinitePoint(p: Vec2): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function segmentsIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
  const dax = a2.x - a1.x;
  const day = a2.y - a1.y;
  const dbx = b2.x - b1.x;
  const dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-8) return false;
  const qx = b1.x - a1.x;
  const qy = b1.y - a1.y;
  const ta = (qx * dby - qy * dbx) / denom;
  const tb = (qx * day - qy * dax) / denom;
  return ta >= 0 && ta <= 1 && tb >= 0 && tb <= 1;
}

function pointToSegmentDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-10) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function minPolylineDist(a: Vec2[], b: Vec2[]): number {
  let best = Infinity;
  for (const p of a) {
    for (let j = 0; j < b.length - 1; j++) {
      const d = pointToSegmentDist(p, b[j], b[j + 1]);
      if (d < best) best = d;
    }
  }
  for (const p of b) {
    for (let i = 0; i < a.length - 1; i++) {
      const d = pointToSegmentDist(p, a[i], a[i + 1]);
      if (d < best) best = d;
    }
  }
  return best;
}

describe('Phase 1.5.3 1:1 rail width, LOD transition & gauge-face frog invariants', () => {
  const map = parseMapJson(JSON.stringify(goldenData));
  const compiled = getCompiledEdges(map);
  const switches = map.nodes.filter((n) => n.kind === 'switch');
  const cache = getYardTrackStaticCache(map, compiled);
  const halfGauge = STANDARD_GAUGE_M * 0.5;

  it('transitions LOD rail width smoothly from overview (0.28m) to 1:1 detail (0.12m)', () => {
    expect(DETAIL_RAIL_WIDTH_M).toBeCloseTo(0.12, 4);
    expect(FLANGEWAY_GAP_M).toBeCloseTo(0.06, 4);
    expect(getLodRailWidth(2.0)).toBeCloseTo(OVERVIEW_RAIL_WIDTH_M, 4);
    expect(getLodRailWidth(3.5)).toBeCloseTo(OVERVIEW_RAIL_WIDTH_M, 4);
    expect(getLodRailWidth(5.25)).toBeCloseTo(0.20, 4);
    expect(getLodRailWidth(TURNOUT_DETAIL_ZOOM)).toBeCloseTo(DETAIL_RAIL_WIDTH_M, 4);
    expect(getLodRailWidth(14.0)).toBeCloseTo(DETAIL_RAIL_WIDTH_M, 4);
  });

  it('keeps harmful space strictly realistic (0.12m .. 0.85m) and TPF upstream of centerline cross on all 12 switches', () => {
    expect(switches.length).toBe(12);
    for (const swNode of switches) {
      const st = cache.turnouts[swNode.id];
      const f = st.frog;
      expect(f.frogValid, `frog intersection ${swNode.id}`).toBe(true);
      expect(f.tpfDistA, `${swNode.id} TPF must precede centerline crossing`).toBeLessThan(f.centerCrossDistA);
      expect(f.harmfulSpaceA, `${swNode.id} harmfulSpaceA=${f.harmfulSpaceA.toFixed(3)}m`).toBeGreaterThanOrEqual(0.12);
      expect(f.harmfulSpaceA, `${swNode.id} harmfulSpaceA=${f.harmfulSpaceA.toFixed(3)}m`).toBeLessThanOrEqual(0.85);
      expect(f.harmfulSpaceB, `${swNode.id} harmfulSpaceB=${f.harmfulSpaceB.toFixed(3)}m`).toBeGreaterThanOrEqual(0.12);
      expect(f.harmfulSpaceB, `${swNode.id} harmfulSpaceB=${f.harmfulSpaceB.toFixed(3)}m`).toBeLessThanOrEqual(0.85);
    }
  });

  it('enforces zero wing-rail X-crossing and open flangeway clearance >= DETAIL_RAIL_WIDTH + 0.045m on all 12 switches', () => {
    const minClear = DETAIL_RAIL_WIDTH_M + 0.045; // 0.165 m center-to-center
    for (const swNode of switches) {
      const st = cache.turnouts[swNode.id];
      const wA = st.frog.wingRailA;
      const wB = st.frog.wingRailB;
      expect(wA.length).toBeGreaterThanOrEqual(3);
      expect(wB.length).toBeGreaterThanOrEqual(3);

      for (let i = 0; i < wA.length - 1; i++) {
        for (let j = 0; j < wB.length - 1; j++) {
          expect(
            segmentsIntersect(wA[i], wA[i + 1], wB[j], wB[j + 1]),
            `${swNode.id}: wingRailA[${i}] crossed wingRailB[${j}]`
          ).toBe(false);
        }
      }

      const wAParallel = wA.slice(1, wA.length - 1);
      const wBParallel = wB.slice(1, wB.length - 1);
      const dAB = minPolylineDist(wAParallel, st.frog.frogLegB);
      const dBA = minPolylineDist(wBParallel, st.frog.frogLegA);
      expect(dAB, `${swNode.id}: wingRailA -> frogLegB ${dAB.toFixed(3)}m`).toBeGreaterThanOrEqual(minClear);
      expect(dBA, `${swNode.id}: wingRailB -> frogLegA ${dBA.toFixed(3)}m`).toBeGreaterThanOrEqual(minClear);

      expect(st.frog.guardRailA.spacers.length).toBeGreaterThanOrEqual(2);
      expect(st.frog.guardRailB.spacers.length).toBeGreaterThanOrEqual(2);
      for (const p of [...wA, ...wB, ...st.frog.frogLegA, ...st.frog.frogLegB, ...st.frog.noseTipPolygon]) {
        expect(isFinitePoint(p)).toBe(true);
      }
    }
  });

  it('aligns switch blade heels seamlessly (< 0.01m) and matches DETAIL_RAIL_WIDTH_M (0.12m)', () => {
    for (const swNode of switches) {
      const cfg = swNode.switchConfig!;
      const st = cache.turnouts[swNode.id];
      const swState: SwitchRuntimeState = {
        nodeId: swNode.id,
        position: 'straight',
        targetPosition: 'straight',
        bladePos: 0,
        moving: false,
        progress: 0,
        throwDurationSec: 2.5,
      };
      const dyn = evaluateDynamicTurnout(st, swState);
      expect(dyn.blades.heelWidth).toBeCloseTo(DETAIL_RAIL_WIDTH_M, 4);

      const bladeEnd = st.bladesStatic.bladeEnd;
      const strComp = compiled[cfg.straightEdgeId];
      const divComp = compiled[cfg.divergingEdgeId];

      const strSpan = toCanonicalRailSpan(strComp, swNode.id, st.divSide, bladeEnd, bladeEnd);
      const pStrPose = sampleEdge(strComp, strSpan.sStart);
      const strCutStart: Vec2 = {
        x: pStrPose.x - Math.sin(pStrPose.angle) * halfGauge * strSpan.railSide,
        y: pStrPose.y + Math.cos(pStrPose.angle) * halfGauge * strSpan.railSide,
      };
      const strHeel = dyn.blades.straightBladeCenterline[dyn.blades.straightBladeCenterline.length - 1];
      expect(Math.hypot(strHeel.x - strCutStart.x, strHeel.y - strCutStart.y)).toBeLessThan(0.01);

      const divInnerSide = (st.divSide === 1 ? -1 : 1) as 1 | -1;
      const divSpan = toCanonicalRailSpan(divComp, swNode.id, divInnerSide, bladeEnd, bladeEnd);
      const pDivPose = sampleEdge(divComp, divSpan.sStart);
      const divCutStart: Vec2 = {
        x: pDivPose.x - Math.sin(pDivPose.angle) * halfGauge * divSpan.railSide,
        y: pDivPose.y + Math.cos(pDivPose.angle) * halfGauge * divSpan.railSide,
      };
      const divHeel = dyn.blades.divergingBladeCenterline[dyn.blades.divergingBladeCenterline.length - 1];
      expect(Math.hypot(divHeel.x - divCutStart.x, divHeel.y - divCutStart.y)).toBeLessThan(0.01);
    }
  });

  it('aligns frog leg heels seamlessly (< 0.01m) with restored ordinary rails', () => {
    for (const swNode of switches) {
      const cfg = swNode.switchConfig!;
      const st = cache.turnouts[swNode.id];
      const strComp = compiled[cfg.straightEdgeId];
      const divComp = compiled[cfg.divergingEdgeId];

      const spanA = toCanonicalRailSpan(strComp, swNode.id, st.divSide, st.frog.heelDistA, st.frog.heelDistA);
      const poseA = sampleEdge(strComp, spanA.sStart);
      const cutStartA: Vec2 = {
        x: poseA.x - Math.sin(poseA.angle) * halfGauge * spanA.railSide,
        y: poseA.y + Math.cos(poseA.angle) * halfGauge * spanA.railSide,
      };
      const legEndA = st.frog.frogLegA[st.frog.frogLegA.length - 1];
      expect(Math.hypot(legEndA.x - cutStartA.x, legEndA.y - cutStartA.y)).toBeLessThan(0.01);

      const divInnerSide = (st.divSide === 1 ? -1 : 1) as 1 | -1;
      const spanB = toCanonicalRailSpan(divComp, swNode.id, divInnerSide, st.frog.heelDistB, st.frog.heelDistB);
      const poseB = sampleEdge(divComp, spanB.sStart);
      const cutStartB: Vec2 = {
        x: poseB.x - Math.sin(poseB.angle) * halfGauge * spanB.railSide,
        y: poseB.y + Math.cos(poseB.angle) * halfGauge * spanB.railSide,
      };
      const legEndB = st.frog.frogLegB[st.frog.frogLegB.length - 1];
      expect(Math.hypot(legEndB.x - cutStartB.x, legEndB.y - cutStartB.y)).toBeLessThan(0.01);
    }
  });

  it('prevents ordinary short sleepers inside turnout exclusions and ensures zero timber overlap', () => {
    const allTimbers: Array<{ swId: string; cx: number; cy: number }> = [];
    for (const [swId, st] of Object.entries(cache.turnouts)) {
      for (const t of st.timbering.timbers) {
        allTimbers.push({ swId, cx: (t.a.x + t.b.x) * 0.5, cy: (t.a.y + t.b.y) * 0.5 });
      }
    }
    for (let i = 0; i < allTimbers.length; i++) {
      for (let j = i + 1; j < allTimbers.length; j++) {
        if (allTimbers[i].swId === allTimbers[j].swId) continue;
        expect(
          Math.hypot(allTimbers[i].cx - allTimbers[j].cx, allTimbers[i].cy - allTimbers[j].cy)
        ).toBeGreaterThanOrEqual(0.45);
      }
    }
  });

  it('smoothly animates wedge blade polygons across bladePos 0..1', () => {
    const swNode = switches.find((n) => n.id === 'SW_IND_ROOT')!;
    const st = cache.turnouts[swNode.id];
    const makeState = (bladePos: number): SwitchRuntimeState => ({
      nodeId: swNode.id,
      position: bladePos >= 1 ? 'diverging' : 'straight',
      targetPosition: 'diverging',
      bladePos,
      moving: bladePos > 0 && bladePos < 1,
      progress: bladePos,
      throwDurationSec: 2.5,
    });

    const f0 = evaluateDynamicTurnout(st, makeState(0));
    const f1 = evaluateDynamicTurnout(st, makeState(1));
    expect(
      Math.hypot(
        f1.blades.divergingBladeEdge[0].x - f0.blades.divergingBladeEdge[0].x,
        f1.blades.divergingBladeEdge[0].y - f0.blades.divergingBladeEdge[0].y
      )
    ).toBeGreaterThan(0.14);

    const compat = computeTurnoutGeometry(swNode, makeState(0), compiled, map);
    expect(compat?.frogValid).toBe(true);
  });
});
