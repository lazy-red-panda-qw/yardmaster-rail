import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  Vehicle,
  commandThrowSwitch,
  commandToggleSignal,
  commandUncoupleInPlace,
  computeAllGeometries,
  createSimulationState,
  enqueueTask,
  evaluateConsistGeometry,
  getCompiledEdges,
  getContractBreakdown,
  parseMapJson,
  planMoveRoute,
  stepSimulation,
  validateHazmatFormation,
} from '../src/core';

const goldenJson = JSON.stringify(goldenData);

function runFor(state: ReturnType<typeof createSimulationState>, sec: number) {
  const step = 0.05;
  const ticks = Math.ceil(sec / step);
  for (let i = 0; i < ticks; i++) {
    stepSimulation(state, step);
  }
}

describe('Phase 2.1 smart stopping, exact coupler split & contract breakdown', () => {
  it('pushes coupled 5-car #402 into E_P1 in a single command clearing SW_P1 and buffer', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    state.interlockingMode = 'stage1_track_circuit';

    // Couple SW-07 onto TRAIN_402 (5 cars total, ~69m)
    enqueueTask(state, 'SHUNTER_01', {
      type: 'couple',
      targetConsistId: 'TRAIN_402',
      label: '连挂 #402',
    });
    runFor(state, 40);
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    expect(shunter.vehicles.length).toBe(5);
    expect(state.incidents.length).toBe(0);

    // Single push_uncouple command WITHOUT targetS -> smart stop near P1 buffer
    // SW-07 (dir=-1, facing west) couples onto TRAIN_402's A-end -> [402_4, 402_3, 402_2, 402_1, SW-07]
    const locoIdx = shunter.vehicles.findIndex((v) => v.isLocomotive);
    expect(locoIdx).toBe(4);
    enqueueTask(state, 'SHUNTER_01', {
      type: 'push_uncouple',
      targetEdgeId: 'E_P1',
      uncoupleCount: 4,
      splitAfterIndex: 3,
      label: '推入 P1 解挂 4 节',
    });

    // Align switches/signals: pull out to HS1, then push into P1
    commandToggleSignal(state, 'SIG_Y1_E_OUT');
    runFor(state, 50);
    commandThrowSwitch(state, 'SW_IND_ROOT');
    commandToggleSignal(state, 'SIG_HS_W');
    runFor(state, 90);

    expect(state.incidents.length).toBe(0);
    expect(shunter.vehicles.length).toBe(1);
    const cut = state.consists.find(
      (c) => c.id !== 'SHUNTER_01' && c.chain.some((s) => s.edgeId === 'E_P1')
    );
    expect(cut).toBeDefined();
    expect(cut!.vehicles.length).toBe(4);

    // Verify all 4 dropped cars lie wholly inside E_P1 well clear of SW_P1 (s=0) and buffer (s=130)
    const geos = computeAllGeometries(state);
    const cutGeo = geos[cut!.id];
    const p1Spans = cutGeo.occupiedEdgeSpans.filter((sp) => sp.edgeId === 'E_P1');
    expect(p1Spans.length).toBe(1);
    expect(cutGeo.occupiedEdgeSpans.length).toBe(1);
    expect(p1Spans[0].sMin).toBeGreaterThanOrEqual(20);
    expect(p1Spans[0].sMax).toBeLessThanOrEqual(125);
  });

  it('computes deep smart stop on short double-ended E_Y2_E when entering from east', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);
    state.interlockingMode = 'stage1_track_circuit';
    const compiled = getCompiledEdges(map);

    // Place SW-07 on E_HS1 facing West toward E_Y2_E (length 55m, east entry at s=55)
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    shunter.chain = [{ edgeId: 'E_HS1', dir: -1 }];
    shunter.headS = 60;

    const route = planMoveRoute(map, compiled, shunter, 'E_Y2_E', undefined, 'move');
    expect(route).not.toBeNull();
    const lastLeg = route!.legs[route!.legs.length - 1];
    expect(lastLeg.stopEdgeId).toBe('E_Y2_E');
    // Must push deep toward west end (NOT stop near s=47 right at E3!)
    expect(lastLeg.stopS).toBeLessThan(25);

    // Align route H1(straight) -> E2(diverging) -> E3(straight) & open T4
    commandThrowSwitch(state, 'SW_Y1_E');
    commandToggleSignal(state, 'SIG_HS_W');
    enqueueTask(state, 'SHUNTER_01', {
      type: 'move',
      targetEdgeId: 'E_Y2_E',
      label: '驶入 Y2-E',
    });
    runFor(state, 55);

    const geo = computeAllGeometries(state)[shunter.id];
    expect(state.incidents.length).toBe(0);
    expect(geo.occupiedEdgeSpans.length).toBe(1);
    expect(geo.occupiedEdgeSpans[0].edgeId).toBe('E_Y2_E');
    expect(geo.occupiedNodeIds).not.toContain('SW_Y2_E');
    expect(geo.occupiedNodeIds).not.toContain('SW_XO_S');
  });

  it('splits mixed consist precisely at splitAfterIndex with zero teleportation and blocks while moving', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);
    const compiled = getCompiledEdges(map);

    enqueueTask(state, 'SHUNTER_01', {
      type: 'couple',
      targetConsistId: 'TRAIN_402',
      label: '连挂 #402',
    });
    runFor(state, 40);

    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    expect(shunter.vehicles.length).toBe(5);
    const beforeGeo = evaluateConsistGeometry(shunter, compiled);
    const posById = new Map<string, { x: number; y: number }>();
    shunter.vehicles.forEach((v, i) => {
      posById.set(v.id, { x: beforeGeo.vehiclePoses[i].x, y: beforeGeo.vehiclePoses[i].y });
    });

    // Reject while moving
    shunter.speed = 1.5;
    expect(commandUncoupleInPlace(state, shunter.id, 2).ok).toBe(false);
    shunter.speed = 0;

    // Split after index 2 -> vehicles=[402_4, 402_3, 402_2, 402_1, SW-07]:
    // locomotive side keeps [3,4], drops [0,1,2]
    const expectedDrop = shunter.vehicles.slice(0, 3).map((v) => v.id);
    const expectedKeep = shunter.vehicles.slice(3).map((v) => v.id);
    const res = commandUncoupleInPlace(state, shunter.id, 2);
    expect(res.ok).toBe(true);

    expect(shunter.vehicles.map((v) => v.id)).toEqual(expectedKeep);
    const cut = state.consists.find((c) => c.vehicles.some((v) => v.id === expectedDrop[0]))!;
    expect(cut).toBeDefined();
    expect(cut.vehicles.map((v) => v.id)).toEqual(expectedDrop);

    // Zero teleportation check (< 0.01 m for every vehicle)
    const geos = computeAllGeometries(state);
    for (const c of [shunter, cut]) {
      c.vehicles.forEach((v, i) => {
        const prev = posById.get(v.id)!;
        const next = geos[c.id].vehiclePoses[i];
        expect(Math.hypot(next.x - prev.x, next.y - prev.y)).toBeLessThan(0.01);
      });
    }
  });

  it('reports per-platform breakdown & wrong-platform warnings for ORD-001, and checks loaded-only hazmat', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    const ord1 = state.contracts.find((c) => c.id === 'ord_starter_in')!;

    const initial = getContractBreakdown(state, ord1);
    expect(initial.map((g) => `${g.platformCode}:${g.done}/${g.total}`)).toEqual([
      'P1:0/2',
      'P2:0/1',
      'P3:0/1',
    ]);

    // Move TRAIN_402 onto E_P1 -> B-219 (P2) and T-305 (P3) are on wrong platform
    const t402 = state.consists.find((c) => c.id === 'TRAIN_402')!;
    t402.chain = [{ edgeId: 'E_P1', dir: 1 }];
    t402.headS = 100;
    runFor(state, 2.5);

    const after = getContractBreakdown(state, ord1);
    const p2Group = after.find((g) => g.platformCode === 'P2')!;
    expect(p2Group.wrongPlatformCars.some((w) => w.code === 'B-219' && w.currentPlatform === 'P1')).toBe(true);
    expect(state.logs.some((l) => l.message.includes('B-219') && l.message.includes('P2'))).toBe(true);

    // Loaded fuel tankcar adjacent to loco MUST fail; unloaded empty tankcar is allowed
    const mk = (kind: Vehicle['kind'], cargoType: Vehicle['cargoType'], loaded: boolean, isLoco = false, code = 'X'): Vehicle => ({
      id: `${code}_${Math.random()}`,
      code,
      kind,
      length: 14,
      width: 3,
      color: '#777',
      cargoType,
      cargoLoaded: loaded,
      isLocomotive: isLoco,
      flipped: false,
    });
    expect(
      validateHazmatFormation([
        mk('mainline_loco', 'none', false, true, 'DF-1'),
        mk('tankcar', 'fuel', true, false, 'T-1'),
      ]).valid
    ).toBe(false);
    expect(
      validateHazmatFormation([
        mk('mainline_loco', 'none', false, true, 'DF-1'),
        mk('tankcar', 'fuel', false, false, 'T-1'),
      ]).valid
    ).toBe(true);
  });
});
