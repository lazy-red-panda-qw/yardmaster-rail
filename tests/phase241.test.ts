import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  Consist,
  EdgeSpan,
  Vehicle,
  commandRerouteExternalTrain,
  commandThrowSwitch,
  commandToggleSignal,
  computeAllGeometries,
  createSimulationState,
  getCompiledEdges,
  parseMapJson,
  planCoupleRoute,
  purchaseUpgrade,
  spawnTestThroughTrain,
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
    cargoType: kind === 'flatcar' ? 'container' : 'general',
    cargoLoaded: true,
    isLocomotive: false,
    flipped: false,
  };
}

function makeCut(
  id: string,
  name: string,
  edgeId: string,
  headS: number,
  dir: 1 | -1,
  vehicles: Vehicle[]
): Consist {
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

function obstaclesExcluding(
  state: ReturnType<typeof createSimulationState>,
  exclude: string[]
): EdgeSpan[] {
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

describe('Phase 2.4.1 switch timing, pickup exit-end optimality & through-train entry', () => {
  it('keeps 2.5s animated throw in Stage 1 before electric_switches, then 0.4s after', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    state.funds = 50000;

    expect(purchaseUpgrade(state, 'track_circuit').ok).toBe(true);
    expect(state.interlockingMode).toBe('stage1_track_circuit');
    expect(state.upgrades.electricSwitches).toBe(false);

    // Throw an unoccupied switch (SW_M_E) -> MUST animate over 2.5s, NOT snap in 0s!
    expect(commandThrowSwitch(state, 'SW_M_E')).toBe(true);
    const sw = state.switches['SW_M_E'];
    expect(sw.moving).toBe(true);
    expect(sw.throwDurationSec).toBeCloseTo(2.5, 4);

    runFor(state, 1.0);
    expect(sw.moving).toBe(true);
    expect(sw.bladePos).toBeCloseTo(0.4, 2);

    runFor(state, 1.6);
    expect(sw.moving).toBe(false);
    expect(sw.position).toBe('diverging');

    // Now purchase electric_switches -> throw duration becomes 0.4s
    expect(purchaseUpgrade(state, 'electric_switches').ok).toBe(true);
    expect(commandThrowSwitch(state, 'SW_M_E')).toBe(true);
    expect(sw.moving).toBe(true);
    expect(sw.throwDurationSec).toBeCloseTo(0.4, 4);
    runFor(state, 0.45);
    expect(sw.moving).toBe(false);
    expect(sw.position).toBe('straight');
  });

  it('routes external pickup loco via E_HS_THROAT to F-512 east end (exit side) and allows live reroute to west end', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);

    const extLoco: Consist = {
      id: 'EXT_DF93',
      name: 'DF-93 提货',
      vehicles: [
        {
          id: 'v_df93',
          code: 'DF-93',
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
      chain: [{ edgeId: 'E_R1_E', dir: 1 }],
      headS: 10,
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
      externalMission: {
        kind: 'outbound_pickup',
        contractId: 'ord_starter_out',
        targetConsistId: 'CUT_P3',
        exitPortalNodeId: 'N_PORTAL_E',
        preferredCoupleEnd: 'auto',
        phase: 'entering_yard',
      },
    };

    const y1wBlock = makeCut('BLK_Y1W', 'G-201', 'E_Y1_W', 95, 1, [makeCar('vb1', 'G-201', 'boxcar', 14.5)]);
    const y2wBlock = makeCut('BLK_Y2W', 'P-101', 'E_Y2_W', 95, 1, [makeCar('vb2', 'P-101', 'boxcar', 14.5)]);
    const f512 = makeCut('CUT_P3', '待发集装箱车组', 'E_Y1_E', 75, 1, [
      makeCar('vf1', 'F-511', 'flatcar', 16.5),
      makeCar('vf2', 'F-512', 'flatcar', 16.5),
    ]);
    state.consists = [extLoco, y1wBlock, y2wBlock, f512];
    state.externalTrains = [
      {
        id: 'notice_df93',
        trainNumber: '4301',
        label: 'ORD-002 提货',
        kind: 'outbound_pickup',
        entryPortalNodeId: 'N_PORTAL_W',
        exitPortalNodeId: 'N_PORTAL_E',
        contractId: 'ord_starter_out',
        targetConsistId: 'CUT_P3',
        preferredCoupleEnd: 'auto',
        spawnAtSec: 0,
        status: 'active',
        consistId: 'EXT_DF93',
      },
    ];

    const compiled = getCompiledEdges(map);
    const obs = obstaclesExcluding(state, [extLoco.id, f512.id]);
    const route = planCoupleRoute(map, compiled, extLoco, f512, 'auto', obs);
    expect(route).not.toBeNull();
    expect(route!.switchbackCount).toBe(1);
    const edgesAuto = route!.legs.flatMap((l) => l.steps.map((s) => s.edgeId));
    expect(edgesAuto).toContain('E_HS_THROAT');
    const lastLegAuto = route!.legs[route!.legs.length - 1];
    expect(lastLegAuto.steps[lastLegAuto.steps.length - 1].edgeId).toBe('E_Y1_E');
    expect(lastLegAuto.steps[lastLegAuto.steps.length - 1].dir).toBe(-1); // East end facing East exit!

    // Manual override via commandRerouteExternalTrain to 'west' immediately recomputes activeRoute
    const rr = commandRerouteExternalTrain(state, 'notice_df93', { preferredCoupleEnd: 'west' });
    expect(rr.ok).toBe(true);
    expect(extLoco.activeRoute).not.toBeNull();
    const lastLegWest = extLoco.activeRoute!.legs[extLoco.activeRoute!.legs.length - 1];
    expect(lastLegWest.steps[lastLegWest.steps.length - 1].dir).toBe(1); // West end!
  });

  it('spawns passenger through train at full cruise on green M1 and brakes safely on red without portal self-collision', () => {
    // Case A: Open M1 green both ways BEFORE 6s preview arrives
    const stateGreen = createSimulationState(parseMapJson(goldenJson));
    commandToggleSignal(stateGreen, 'SIG_M_W_IN');
    commandToggleSignal(stateGreen, 'SIG_M_E_OUT');
    commandToggleSignal(stateGreen, 'SIG_M_E_IN');
    commandToggleSignal(stateGreen, 'SIG_M_W_OUT');

    const nGreen = spawnTestThroughTrain(stateGreen, true);
    expect(nGreen.status).toBe('scheduled');
    runFor(stateGreen, 5.5);
    expect(stateGreen.consists.some((c) => c.controlMode === 'external_ai')).toBe(false);

    runFor(stateGreen, 0.6); // spawns at 6.0s
    const extGreen = stateGreen.consists.find((c) => c.id === nGreen.consistId)!;
    expect(extGreen).toBeDefined();
    expect(Math.abs(extGreen.speed)).toBeGreaterThanOrEqual(12);
    expect(stateGreen.incidents.length).toBe(0);

    runFor(stateGreen, 60);
    expect(nGreen.status).toBe('completed');
    expect(stateGreen.incidents.length).toBe(0);

    // Case B: Keep entry signals RED -> enters with safe braking speed, extends virtually past portal, stops cleanly
    const stateRed = createSimulationState(parseMapJson(goldenJson));
    const nRed = spawnTestThroughTrain(stateRed, true);
    runFor(stateRed, 6.1);
    const extRed = stateRed.consists.find((c) => c.id === nRed.consistId)!;
    expect(extRed).toBeDefined();
    expect(Math.abs(extRed.speed)).toBeGreaterThan(3);
    expect(stateRed.incidents.length).toBe(0);

    runFor(stateRed, 25);
    expect(stateRed.incidents.length).toBe(0);
    expect(extRed.aiState).toBe('waiting_signal');
  });
});
