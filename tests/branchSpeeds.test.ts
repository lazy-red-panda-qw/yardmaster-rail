import { describe, expect, it } from 'vitest';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import {
  computeAllGeometries, createSimulationState, enqueueTask, getCompiledEdges,
  getEdgeBaseSpeedLimitKmh, getEdgeEffectiveSpeedLimitKmh, getFreightCarSpec,
  inheritTrackRules, parseMapJson, stepSimulation,
} from '../src/core';

function runTransfer(
  from: string, startS: number, dir: 1 | -1, to: string, targetS: number,
  startKmh = 0, hauling = true
) {
  const map = parseMapJson(JSON.stringify(yokkaichi));
  const compiled = getCompiledEdges(map);
  const edgeId = (code: string) => map.edges.find((e) => e.code === code)!.id;
  const state = createSimulationState(map);
  const train = state.consists[0];
  state.consists = [train];
  train.chain = [{ edgeId: edgeId(from), dir }];
  train.headS = startS;
  train.speed = startKmh / 3.6;
  if (hauling) {
    train.vehicles.push({
      ...getFreightCarSpec('JP', 'fuel'), id: 'TAKI', code: 'タキ',
      cargoLoaded: true, isLocomotive: false, flipped: false,
    });
  }
  enqueueTask(state, train.id, { type: 'move', targetEdgeId: edgeId(to), targetS, label: '支线取送' });
  expect(train.activeRoute).toBeTruthy();
  const peaks: Record<string, number> = {};
  let bridge = 0;
  let divergence = 0;
  let trailingOnBridge = false;
  for (let i = 0; i < 4000 && train.activeRoute; i++) {
    stepSimulation(state, 0.05);
    const edge = compiled[train.chain[0].edgeId].edge;
    const kmh = Math.abs(train.speed) * 3.6;
    peaks[edge.code] = Math.max(peaks[edge.code] ?? 0, kmh);
    const geo = computeAllGeometries(state)[train.id];
    if (geo.occupiedEdgeSpans.some((s) => compiled[s.edgeId].edge.maxSpeedKmh === 25)) {
      bridge = Math.max(bridge, kmh);
      if (edge.maxSpeedKmh !== 25) trailingOnBridge = true;
    }
    if (geo.occupiedNodeIds.some((id) => state.switches[id]?.position === 'diverging')) {
      divergence = Math.max(divergence, kmh);
    }
  }
  expect(state.incidents).toHaveLength(0);
  expect(train.chain[0].edgeId).toBe(edgeId(to));
  expect(train.activeRoute).toBeNull();
  return { peaks, bridge, divergence, trailingOnBridge };
}

describe('JR Yokkaichi branch and movable bridge speeds', () => {
  it('updates missing built-in speed rules on old maps without overwriting a custom restriction', () => {
    const current = parseMapJson(JSON.stringify(yokkaichi));
    const old = parseMapJson(JSON.stringify(yokkaichi));
    for (const e of old.edges) delete e.maxSpeedKmh;
    old.edges.find((e) => e.code === 'PT1-1')!.maxSpeedKmh = 30;
    const restored = inheritTrackRules(old, current);
    expect(restored.edges.find((e) => e.code === 'PT1-1')?.maxSpeedKmh).toBe(30);
    expect(restored.edges.find((e) => e.code === 'PT1-4')?.maxSpeedKmh).toBe(25);
    expect(old.edges.find((e) => e.code === 'PT1-4')?.maxSpeedKmh).toBeUndefined();
  });

  it('assigns the correct line class independently of curves', () => {
    const map = parseMapJson(JSON.stringify(yokkaichi));
    const compiled = getCompiledEdges(map);
    const leads = map.edges.filter((e) => e.trackType === 'lead');
    expect(leads).toHaveLength(71);
    expect(map.edges.find((e) => e.code === 'SH1')?.maxSpeedKmh).toBe(55);
    for (const e of leads) {
      const expected = /^PT1-[45]$/.test(e.code) ? 25 : /^(PT[12]|CM1)-/.test(e.code) ? 45 : 35;
      expect(getEdgeBaseSpeedLimitKmh(e), e.code).toBe(expected);
      expect(e.maxSpeedMps * 3.6).toBeCloseTo(expected);
    }
    const curve = map.edges.find((e) => e.code === 'CM1-3')!;
    expect(getEdgeEffectiveSpeedLimitKmh(curve, compiled[curve.id])).toBeLessThan(45);
  });

  it('accelerates on the 200 m Shiohama approach, brakes at SW4 and resumes the transfer', () => {
    // Same SH1, SW4 and M2 measurement points. Stop beyond the throat
    // on the passing line, clear of the M6 passenger platform.
    const light = runTransfer('SH1', 199.9, -1, 'M7-2', 125, 35, false);
    expect(light.peaks.SH1).toBeCloseTo(50, 2);
    expect(light.divergence).toBeCloseTo(25, 2);
    const freight = runTransfer('SH1', 199.9, -1, 'M7-2', 125, 35);
    expect(freight.peaks.SH1).toBeGreaterThan(45);
    expect(freight.peaks.SH1).toBeLessThanOrEqual(50.01);
    expect(freight.divergence).toBeCloseTo(25, 2);
    expect(freight.peaks['M2-2']).toBeCloseTo(50, 2);
  });

  it('holds the whole train at 25 through Suehiro in both directions', () => {
    const port = runTransfer('PT1-1', 35, 1, 'PT2-3', 140);
    expect(port.peaks['PT1-2']).toBeCloseTo(45, 2);
    expect(port.bridge).toBeCloseTo(25, 2);
    expect(port.divergence).toBeCloseTo(25, 2);
    const yard = runTransfer('PT1-5', 150, -1, 'Y6', 90);
    expect(yard.trailingOnBridge).toBe(true);
    expect(yard.bridge).toBeCloseTo(25, 2);
    expect(yard.peaks['PT1-3']).toBeCloseTo(45, 2);
  });

  it('runs the cement connector at 45 and the refinery lead at 35', () => {
    const cement = runTransfer('CM1-3', 190, -1, 'PT2-3', 130);
    expect(cement.peaks['CM1-2']).toBeCloseTo(45, 2);
    expect(cement.peaks['PT2-1']).toBeLessThanOrEqual(35.01);
    const refinery = runTransfer('CS1-1', 22, 1, 'CS1-3', 150);
    expect(refinery.peaks['CS1-2']).toBeCloseTo(35, 2);
  });
});
