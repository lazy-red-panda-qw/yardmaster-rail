import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  Consist,
  EdgeSpan,
  Vehicle,
  commandThrowSwitch,
  commandToggleSignal,
  computeAllGeometries,
  createSimulationState,
  enqueueTask,
  getCompiledEdges,
  parseMapJson,
  planCoupleRoute,
  planMoveRoute,
  stepSimulation,
} from '../src/core';

const goldenJson = JSON.stringify(goldenData);

function runFor(state: ReturnType<typeof createSimulationState>, sec: number) {
  const step = 0.05;
  for (let i = 0; i < Math.ceil(sec / step); i++) {
    stepSimulation(state, step);
  }
}

function makeCar(id: string, code: string, kind: Vehicle['kind'], len = 14): Vehicle {
  return {
    id,
    code,
    kind,
    length: len,
    width: 3.0,
    color: '#6B665D',
    cargoType: kind === 'tankcar' ? 'fuel' : kind === 'gondola' ? 'coal' : 'general',
    cargoLoaded: true,
    isLocomotive: false,
    flipped: false,
  };
}

function makeCut(id: string, name: string, edgeId: string, headS: number, dir: 1 | -1, vehicles: Vehicle[]): Consist {
  return {
    id,
    name,
    vehicles,
    chain: [{ edgeId, dir }],
    headS,
    speed: 0,
    maxSpeedMps: 6,
    accelMps2: 0.9,
    decelMps2: 1.4,
    tasks: [],
    activeRoute: null,
    aiState: 'idle',
    reversingTimerSec: 0,
    derailed: false,
  };
}

function obstaclesExcluding(state: ReturnType<typeof createSimulationState>, exclude: string[]): EdgeSpan[] {
  const ex = new Set(exclude);
  const geos = computeAllGeometries(state);
  const out: EdgeSpan[] = [];
  for (const c of state.consists) {
    if (c.dispatched || ex.has(c.id)) continue;
    for (const sp of geos[c.id].occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin > 0.05) out.push(sp);
    }
  }
  return out;
}

describe('Phase 2.4 obstacle-aware A*, signal-clearing & multi-edge minimal switchback', () => {
  it('routes SW-07 via XO crossover bypassing T-305 on Y1-E to couple G-234 on Y1-W', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);
    const compiled = getCompiledEdges(map);

    // Replace default consists with scenario: G-234 on Y1-W, T-305 blocking Y1-E, SW-07 at E_HS_THROAT
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    shunter.chain = [{ edgeId: 'E_HS_THROAT', dir: -1 }];
    shunter.headS = 18;

    const g234 = makeCut('CUT_G234', 'G-234', 'E_Y1_W', 100, 1, [makeCar('v_g234', 'G-234', 'gondola', 13.5)]);
    const t305 = makeCut('CUT_T305', 'T-305', 'E_Y1_E', 80, 1, [makeCar('v_t305', 'T-305', 'tankcar', 13.8)]);
    state.consists = [shunter, g234, t305];

    const obs = obstaclesExcluding(state, [shunter.id, g234.id]);
    const route = planCoupleRoute(map, compiled, shunter, g234, 'auto', obs);
    expect(route).not.toBeNull();

    const allEdges = route!.legs.flatMap((l) => l.steps.map((s) => s.edgeId));
    expect(allEdges).not.toContain('E_Y1_E');
    expect(allEdges).toContain('E_XO');
  });

  it('routes external mainline pickup loco around blocked Y1-W & Y2-W via M1/R1 to T-305 east end', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);
    const compiled = getCompiledEdges(map);

    const extLoco: Consist = {
      id: 'EXT_4301',
      name: '4301 提货',
      vehicles: [
        {
          id: 'v_ext_l',
          code: 'DF-43',
          kind: 'mainline_loco',
          length: 17.5,
          width: 3.15,
          color: '#596B78',
          cargoType: 'none',
          cargoLoaded: false,
          isLocomotive: true,
          flipped: false,
        },
      ],
      chain: [{ edgeId: 'E_M_W', dir: 1 }],
      headS: 30,
      speed: 0,
      maxSpeedMps: 8,
      accelMps2: 0.75,
      decelMps2: 1.35,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
      controlMode: 'external_ai',
    };

    const g234 = makeCut('CUT_G234', 'G-234', 'E_Y1_W', 90, 1, [makeCar('v_g234', 'G-234', 'gondola', 13.5)]);
    const p141 = makeCut('CUT_P141', 'P-141', 'E_Y2_W', 90, 1, [makeCar('v_p141', 'P-141', 'boxcar', 14.5)]);
    const t305 = makeCut('CUT_T305', 'T-305', 'E_Y1_E', 75, 1, [makeCar('v_t305', 'T-305', 'tankcar', 13.8)]);
    state.consists = [extLoco, g234, p141, t305];

    const obs = obstaclesExcluding(state, [extLoco.id, t305.id]);
    const route = planCoupleRoute(map, compiled, extLoco, t305, 'auto', obs);
    expect(route).not.toBeNull();

    const allEdges = route!.legs.flatMap((l) => l.steps.map((s) => s.edgeId));
    expect(allEdges).not.toContain('E_Y1_W');
    expect(allEdges.includes('E_M_MID') || allEdges.includes('E_R1_MID')).toBe(true);
    // Final leg approaches T-305 from the East (dir = -1 along E_Y1_E)
    const lastLeg = route!.legs[route!.legs.length - 1];
    const lastStep = lastLeg.steps[lastLeg.steps.length - 1];
    expect(lastStep.edgeId).toBe('E_Y1_E');
    expect(lastStep.dir).toBe(-1);
  });

  it('pushes HS1 switchback past opposing SIG_HS_W (T4) so reversed consist holds at red/blue', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);
    state.interlockingMode = 'stage1_track_circuit';

    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    // Give SW-07 3 freight cars (~54m total consist length)
    shunter.vehicles.push(
      makeCar('v_h1', 'G-1', 'gondola', 13.5),
      makeCar('v_h2', 'G-2', 'gondola', 13.5),
      makeCar('v_h3', 'B-3', 'boxcar', 14.5)
    );
    shunter.chain = [{ edgeId: 'E_Y1_E', dir: 1 }];
    shunter.headS = 100;
    state.consists = [shunter];

    // Push into E_P2 via E_HS1 switchback while leaving SIG_HS_W closed (red/blue)
    commandToggleSignal(state, 'SIG_Y1_E_OUT');
    enqueueTask(state, shunter.id, {
      type: 'move',
      targetEdgeId: 'E_P2',
      label: '经 HS1 折返推入 P2',
    });
    expect(shunter.activeRoute).not.toBeNull();
    expect(shunter.activeRoute!.legs[0].stopEdgeId).toBe('E_HS1');

    // Run until consist pulls into E_HS1 and reverses before T4 (SIG_HS_W at s=12m)
    runFor(state, 45);
    commandThrowSwitch(state, 'SW_IND_ROOT');
    runFor(state, 30);

    expect(state.incidents.length).toBe(0);
    const geo = computeAllGeometries(state)[shunter.id];
    const hs1Span = geo.occupiedEdgeSpans.find((sp) => sp.edgeId === 'E_HS1')!;
    expect(hs1Span).toBeDefined();
    // Tail (west-most point facing T4) must have cleared SIG_HS_W (s=12m) -> sMin > 15.5m!
    expect(hs1Span.sMin).toBeGreaterThan(15.5);
    expect(shunter.aiState).toBe('waiting_signal');
    expect(shunter.waitReason).toContain('T4');
  });

  it('performs multi-edge minimal switchback on E_HS_THROAT + E_HS_CONN without entering E_HS1', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);
    state.interlockingMode = 'stage1_track_circuit';
    const compiled = getCompiledEdges(map);

    // 45m consist (~11.5m loco + 2*13.5m + 0.6m + extra = ~40-45m)
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    shunter.vehicles.push(
      makeCar('v_m1', 'G-11', 'gondola', 16.0),
      makeCar('v_m2', 'G-12', 'gondola', 16.0)
    );
    shunter.chain = [{ edgeId: 'E_Y1_E', dir: 1 }];
    shunter.headS = 95;
    state.consists = [shunter];

    // E_HS_THROAT (35m) + E_HS_CONN (30m) = 65m >= 44m + 6m + 3.5m = 53.5m!
    const route = planMoveRoute(map, compiled, shunter, 'E_LAD_E1', 15, 'move');
    expect(route).not.toBeNull();
    expect(route!.switchbackCount).toBe(1);
    const leg0 = route!.legs[0];
    expect(leg0.stopEdgeId).toBe('E_HS_CONN');
    expect(route!.legs.flatMap((l) => l.steps.map((s) => s.edgeId))).not.toContain('E_HS1');

    // Execute the full maneuver end-to-end and verify zero incidents & clean arrival on E_LAD_E1
    commandToggleSignal(state, 'SIG_Y1_E_OUT');
    enqueueTask(state, shunter.id, {
      type: 'move',
      targetEdgeId: 'E_LAD_E1',
      targetS: 15,
      label: '最小跨边折返入 LE1',
    });
    runFor(state, 35);
    commandThrowSwitch(state, 'SW_Y1_E');
    runFor(state, 35);

    expect(state.incidents.length).toBe(0);
    expect(shunter.aiState).toBe('idle');
    // In reverse leg, the leading end (B-end / tail) sits on E_LAD_E1!
    const geo = computeAllGeometries(state)[shunter.id];
    expect(geo.tailEdgeId).toBe('E_LAD_E1');
  });
});
