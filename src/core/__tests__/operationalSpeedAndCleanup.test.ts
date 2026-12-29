import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  YardMapData,
  compileMapEdges,
  createSimulationState,
  enqueueTask,
  getConsistTelemetry,
  getEdgeCurveSpeedLimitMps,
  getEdgeMinCurveRadiusM,
  getRollingStockPreset,
  parseMapJson,
  resolveOperationalSpeedLimit,
  stepSimulation,
} from '../index';

function makeStraightMainlineMap(lengthM = 1800): YardMapData {
  return {
    id: 'test_op_modes',
    name: '四级作业模式限速测试线',
    description: 'Long straight 120 km/h mainline for operational speed mode tests',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage1_track_circuit',
    bounds: { minX: -20, maxX: lengthM + 20, minY: -30, maxY: 30 },
    nodes: [
      { id: 'N_W', kind: 'portal', pos: { x: 0, y: 0 }, portalConfig: { label: '西', direction: 'west' } },
      { id: 'N_E', kind: 'portal', pos: { x: lengthM, y: 0 }, portalConfig: { label: '东', direction: 'east' } },
    ],
    edges: [
      {
        id: 'E_MAIN',
        code: 'M1',
        name: '高速正线',
        fromNodeId: 'N_W',
        toNodeId: 'N_E',
        trackType: 'mainline',
        maxSpeedMps: 33.33,
        geometry: { type: 'line' },
      },
    ],
    signals: [],
    initialConsists: [],
  };
}

function makeJpVehicle(
  id: string,
  kind: 'de10' | 'df200' | 'taki' | 'dmu',
  isLoco: boolean
) {
  const jp = getRollingStockPreset('JP');
  const spec =
    kind === 'de10'
      ? jp.shunter
      : kind === 'df200'
        ? jp.mainlineLoco
        : kind === 'dmu'
          ? jp.passengerCoach
          : jp.freightByCargo.fuel;
  return {
    id,
    code: id,
    modelId: spec.modelId,
    kind: spec.kind,
    length: spec.length,
    width: spec.width,
    color: spec.color,
    cargoType: spec.cargoType,
    cargoLoaded: !isLoco && kind !== 'dmu',
    isLocomotive: isLoco,
    flipped: false,
  };
}

describe('Phase 4.0b 4-tier operational speed limits, curve denoising & timetable recovery', () => {
  it('enforces shunt_push (20 km/h), shunt_pull (35 km/h), transfer_run (50 km/h) and uncapped mainline_run', () => {
    const runMaxSpeed = (
      setup: (state: ReturnType<typeof createSimulationState>) => string,
      steps = 450
    ) => {
      const state = createSimulationState(makeStraightMainlineMap(2000));
      const cid = setup(state);
      let maxKmh = 0;
      let firstMode: string | undefined;
      for (let i = 0; i < steps; i++) {
        stepSimulation(state, 0.1);
        const c = state.consists.find((x) => x.id === cid);
        if (!c || c.dispatched) break;
        if (!firstMode && Math.abs(c.speed) > 0.5) {
          firstMode = getConsistTelemetry(state, c).operationalMode;
        }
        const kmh = Math.abs(c.speed) * 3.6;
        if (kmh > maxKmh) maxKmh = kmh;
      }
      return { maxKmh, firstMode };
    };

    // 1. shunt_push: DE10 behind freight cars (car leading forward) -> <= 20 km/h
    const pushRes = runMaxSpeed((state) => {
      state.consists.push({
        id: 'PUSH',
        name: '推进DE10',
        vehicles: [
          makeJpVehicle('TAKI-1', 'taki', false),
          makeJpVehicle('TAKI-2', 'taki', false),
          makeJpVehicle('DE10-P', 'de10', true),
        ],
        chain: [{ edgeId: 'E_MAIN', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 23.6,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        controlMode: 'player_shunter',
      });
      enqueueTask(state, 'PUSH', {
        type: 'move',
        targetEdgeId: 'E_MAIN',
        targetS: 1200,
        label: '推进长距测试',
      });
      expect(resolveOperationalSpeedLimit(state, state.consists[0]).mode).toBe('shunt_push');
      return 'PUSH';
    }, 300);
    expect(pushRes.firstMode).toBe('shunt_push');
    expect(pushRes.maxKmh).toBeGreaterThan(15);
    expect(pushRes.maxKmh).toBeLessThanOrEqual(20.5);

    // 2. shunt_pull: DE10 pulling short move (<= 350m remaining) -> <= 35 km/h
    const pullRes = runMaxSpeed((state) => {
      state.consists.push({
        id: 'PULL',
        name: '短调DE10',
        vehicles: [
          makeJpVehicle('DE10-S', 'de10', true),
          makeJpVehicle('TAKI-S', 'taki', false),
        ],
        chain: [{ edgeId: 'E_MAIN', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 23.6,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        controlMode: 'player_shunter',
      });
      enqueueTask(state, 'PULL', {
        type: 'move',
        targetEdgeId: 'E_MAIN',
        targetS: 230, // 110m remaining <= 350m
        label: '短距牵引',
      });
      return 'PULL';
    }, 220);
    expect(pullRes.maxKmh).toBeLessThanOrEqual(35.5);

    // 3a. transfer_run hauling cars (> 350m on mainline) -> 50 km/h
    const xferCars = runMaxSpeed((state) => {
      state.consists.push({
        id: 'XFER_C',
        name: '转场DE10',
        vehicles: [
          makeJpVehicle('DE10-X', 'de10', true),
          makeJpVehicle('TAKI-X', 'taki', false),
        ],
        chain: [{ edgeId: 'E_MAIN', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 23.6,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        controlMode: 'player_shunter',
      });
      enqueueTask(state, 'XFER_C', {
        type: 'move',
        targetEdgeId: 'E_MAIN',
        targetS: 1400,
        label: '长距取送',
      });
      return 'XFER_C';
    }, 400);
    expect(xferCars.firstMode).toBe('transfer_run');
    expect(xferCars.maxKmh).toBeCloseTo(50, 2);

    // 3b. transfer_run light loco (> 350m on mainline) -> 50 km/h
    const xferSolo = runMaxSpeed((state) => {
      state.consists.push({
        id: 'XFER_S',
        name: '单机DE10',
        vehicles: [makeJpVehicle('DE10-SOLO', 'de10', true)],
        chain: [{ edgeId: 'E_MAIN', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 23.6,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        controlMode: 'player_shunter',
      });
      enqueueTask(state, 'XFER_S', {
        type: 'move',
        targetEdgeId: 'E_MAIN',
        targetS: 1400,
        label: '单机转场',
      });
      return 'XFER_S';
    }, 400);
    expect(xferSolo.firstMode).toBe('transfer_run');
    expect(xferSolo.maxKmh).toBeCloseTo(50, 2);

    // 4. mainline_run (external_ai) -> uncapped (75 km/h freight, 120 km/h passenger)
    const extFreight = runMaxSpeed((state) => {
      state.consists.push({
        id: 'EXT_F',
        name: '干线货列',
        vehicles: [
          makeJpVehicle('DF200-E', 'df200', true),
          makeJpVehicle('TAKI-E1', 'taki', false),
        ],
        chain: [{ edgeId: 'E_MAIN', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 30,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        controlMode: 'external_ai',
      });
      enqueueTask(state, 'EXT_F', {
        type: 'dispatch',
        portalNodeId: 'N_E',
        label: '干线直通',
      });
      return 'EXT_F';
    }, 550);
    expect(extFreight.firstMode).toBe('mainline_run');
    expect(extFreight.maxKmh).toBeGreaterThan(70);
    expect(extFreight.maxKmh).toBeLessThanOrEqual(75.5);

    const extPax = runMaxSpeed((state) => {
      state.consists.push({
        id: 'EXT_P',
        name: '快速客车',
        vehicles: [
          makeJpVehicle('KIHA-1', 'dmu', true),
          makeJpVehicle('KIHA-2', 'dmu', false),
        ],
        chain: [{ edgeId: 'E_MAIN', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 33.33,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        controlMode: 'external_ai',
      });
      enqueueTask(state, 'EXT_P', {
        type: 'dispatch',
        portalNodeId: 'N_E',
        label: '快速直通',
      });
      return 'EXT_P';
    }, 550);
    expect(extPax.firstMode).toBe('mainline_run');
    expect(extPax.maxKmh).toBeGreaterThan(100);
    expect(extPax.maxKmh).toBeLessThanOrEqual(120.5);
  });

  it('counts only the current leg before a mainline reversal, even with a long return leg', () => {
    const state = createSimulationState(makeStraightMainlineMap(1500));
    state.consists.push({
      id: 'TURN', name: '折返', controlMode: 'player_shunter',
      vehicles: [makeJpVehicle('DE10', 'de10', true)],
      chain: [{ edgeId: 'E_MAIN', dir: 1 }], headS: 750,
      speed: 0, maxSpeedMps: 24, accelMps2: 1, decelMps2: 1,
      tasks: [{ id: 'T', type: 'move', targetEdgeId: 'E_MAIN', targetS: 100, label: '折返' }],
      activeRoute: {
        currentLegIndex: 0, totalCost: 1200, switchbackCount: 1,
        legs: [
          { directionMode: 'forward', steps: [{ edgeId: 'E_MAIN', dir: 1 }],
            stopEdgeId: 'E_MAIN', stopS: 1050, isSwitchbackLeg: true },
          { directionMode: 'reverse', steps: [{ edgeId: 'E_MAIN', dir: -1 }],
            stopEdgeId: 'E_MAIN', stopS: 100, isSwitchbackLeg: false },
        ],
      },
      aiState: 'idle', reversingTimerSec: 0, derailed: false,
    });
    const c = state.consists[0];
    let maxKmh = 0;
    for (let i = 0; i < 600 && c.activeRoute?.currentLegIndex === 0; i++) {
      stepSimulation(state, 0.1);
      maxKmh = Math.max(maxKmh, Math.abs(c.speed) * 3.6);
    }
    expect(maxKmh).toBeCloseTo(35, 2);
    expect(c.activeRoute?.currentLegIndex).toBe(1);
    expect(resolveOperationalSpeedLimit(state, c).limitKmh).toBe(50);
  });

  it('limits a player dispatch through the 350 m boundary and past the portal', () => {
    const state = createSimulationState(makeStraightMainlineMap(1200));
    state.consists.push({
      id: 'PLAYER', name: '单机外发', controlMode: 'player_shunter',
      vehicles: [makeJpVehicle('DE10', 'de10', true)],
      chain: [{ edgeId: 'E_MAIN', dir: 1 }], headS: 100,
      speed: 0, maxSpeedMps: 24, accelMps2: 1, decelMps2: 1, tasks: [],
      activeRoute: null, aiState: 'idle', reversingTimerSec: 0, derailed: false,
    });
    const c = state.consists[0];
    enqueueTask(state, c.id, { type: 'dispatch', portalNodeId: 'N_E', label: '外发' });
    const leg = c.activeRoute!.legs[0];
    const boundary = leg.stopS - 350;
    c.headS = boundary;
    expect(resolveOperationalSpeedLimit(state, c).limitKmh).toBe(35);
    c.headS -= 0.01;
    expect(resolveOperationalSpeedLimit(state, c).limitKmh).toBe(50);
    c.headS = 100;
    let maxKmh = 0;
    let sawExit = false;
    for (let i = 0; i < 1500 && !c.dispatched; i++) {
      stepSimulation(state, 0.1);
      maxKmh = Math.max(maxKmh, c.speed * 3.6);
      if (c.headS >= boundary) expect(c.speed * 3.6).toBeLessThanOrEqual(35.1);
      if (c.portalExit) sawExit = true;
    }
    expect(maxKmh).toBeCloseTo(50, 2);
    expect(sawExit).toBe(true);
    expect(c.dispatched).toBe(true);
  });

  it.each([4, 10])('keeps a short quadratic bend with %i m chord speed restricted', (chord) => {
    const map = makeStraightMainlineMap(chord);
    map.edges[0].geometry = { type: 'quadratic', control: { x: chord / 2, y: chord / 2 } };
    const comp = compileMapEdges(map).E_MAIN;
    expect(comp.length).toBeLessThan(18);
    expect(getEdgeMinCurveRadiusM(comp)).toBeLessThan(20);
    expect(getEdgeCurveSpeedLimitMps(comp) * 3.6).toBeLessThan(40);
  });

  it('denoises JR Yokkaichi mainline curve speed limits while preserving tight port/industrial curve limits', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const compiled = compileMapEdges(map);

    const mainlineTable = map.edges
      .filter((e) => e.trackType === 'mainline')
      .map((e) => {
        const comp = compiled[e.id];
        const effR = getEdgeMinCurveRadiusM(comp);
        const speedKmh = Math.min(120, getEdgeCurveSpeedLimitMps(comp) * 3.6);
        return {
          code: e.code,
          id: e.id,
          lenM: Math.round(comp.length),
          effRadiusM: Number.isFinite(effR) ? Math.round(effR) : 'inf',
          speedKmh: Number(speedKmh.toFixed(1)),
        };
      });

    console.log('[Phase 4.0b Yokkaichi 21 Mainline Curve Limits]', JSON.stringify(mainlineTable));

    const byCode = new Map(mainlineTable.map((r) => [r.code, r.speedKmh]));
    for (const code of ['M2-1', 'M2-2', 'M6-3', 'M10-1', 'M10-2', 'M11-1', 'M11-2']) {
      expect(byCode.get(code), `${code} should be >= 65 km/h`).toBeGreaterThanOrEqual(65);
    }
    // Curved Shiohama branch remains realistically capped below 60 km/h
    expect(byCode.get('SH1')).toBeLessThan(60);

    // Port / industrial tight curves still protected below 60 km/h
    for (const code of ['CS15', 'CM1-3', 'PT2-3']) {
      const e = map.edges.find((x) => x.code === code);
      expect(e).toBeDefined();
      const v = getEdgeCurveSpeedLimitMps(compiled[e!.id]) * 3.6;
      expect(v, `${code} tight curve should stay < 60 km/h`).toBeLessThan(60);
    }
  });

  it('recovers outbound_pickup locomotive cleanly when target cut vanishes and uses awaitingHazmatFix flag instead of 99999', () => {
    // Part A: Missing target cut during entering_yard -> auto-depart light loco
    const state = createSimulationState(makeStraightMainlineMap(800));
    state.consists.push({
      id: 'PICKUP_LOCO',
      name: '提货DF200',
      vehicles: [makeJpVehicle('DF200-P', 'df200', true)],
      chain: [{ edgeId: 'E_MAIN', dir: 1 }],
      headS: 80,
      speed: 0,
      maxSpeedMps: 30,
      accelMps2: 0.9,
      decelMps2: 1.0,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
      controlMode: 'external_ai',
      externalMission: {
        kind: 'outbound_pickup',
        targetConsistId: 'MISSING_CUT',
        exitPortalNodeId: 'N_E',
        phase: 'entering_yard',
        trainNumber: '貨4999',
      },
    });
    enqueueTask(state, 'PICKUP_LOCO', {
      type: 'couple',
      targetConsistId: 'MISSING_CUT',
      label: '连挂消失车组',
    });

    stepSimulation(state, 0.1);
    const loco = state.consists.find((c) => c.id === 'PICKUP_LOCO')!;
    expect(loco.externalMission?.phase).toBe('departing');
    const dispatchTask = loco.tasks[0];
    expect(dispatchTask?.type).toBe('dispatch');
    if (dispatchTask?.type === 'dispatch') {
      expect(dispatchTask.portalNodeId).toBe('N_E');
    }

    // Part B: Hazmat block sets explicit awaitingHazmatFix flag (never serviceTimerSec = 99999)
    const hazState = createSimulationState(makeStraightMainlineMap(800));
    hazState.consists.push({
      id: 'HAZ_LOCO',
      name: '危化提货DF200',
      vehicles: [
        makeJpVehicle('DF200-H', 'df200', true),
        makeJpVehicle('TAKI-H1', 'taki', false),
        // A mixed formation still needs a buffer at the locomotive end in JP.
        { ...makeJpVehicle('BOX', 'taki', false), kind: 'boxcar', cargoType: 'general' },
      ],
      chain: [{ edgeId: 'E_MAIN', dir: 1 }],
      headS: 200,
      speed: 0,
      maxSpeedMps: 30,
      accelMps2: 0.9,
      decelMps2: 1.0,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
      controlMode: 'external_ai',
      externalMission: {
        kind: 'outbound_pickup',
        exitPortalNodeId: 'N_E',
        phase: 'servicing',
        serviceTimerSec: 0.05,
        trainNumber: '貨4888',
      },
    });

    stepSimulation(hazState, 0.1);
    const hazLoco = hazState.consists.find((c) => c.id === 'HAZ_LOCO')!;
    expect(hazLoco.externalMission?.awaitingHazmatFix).toBe(true);
    expect(hazLoco.externalMission?.serviceTimerSec).toBe(0);
    expect(hazLoco.externalMission?.hazmatBlockedReason).toBeTruthy();

    // Subsequent ticks must NOT spam logs while awaiting hazmat fix
    const logCountAfter = hazState.logs.length;
    for (let i = 0; i < 10; i++) stepSimulation(hazState, 0.1);
    expect(hazState.logs.length).toBe(logCountAfter);
  });
});
