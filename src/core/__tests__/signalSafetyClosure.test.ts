import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  Consist,
  YardMapData,
  cancelInterlockedRoute,
  commandToggleSignal,
  computeAllGeometries,
  computeAllSignalAspects,
  createSimulationState,
  devSetInterlockingStage,
  enqueueTask,
  exportSaveJson,
  getRollingStockPreset,
  getFoulingTopology,
  getNodeEntryFoulingDistance,
  getSignalAspect,
  importSaveJson,
  parseMapJson,
  restoreRuntimeSnapshot,
  serializeRuntimeSnapshot,
  setInterlockedRoute,
  setInterlockedRouteForConsist,
  stepInterlocking,
  stepSimulation,
  syncAllSignalAspects,
} from '../index';

function makeJPTrain(id: string, kind: 'loco' | 'car' | 'dmu', count = 1) {
  const jp = getRollingStockPreset('JP');
  if (kind === 'dmu') {
    return Array.from({ length: count }, (_, i) => ({
      id: `${id}_v${i}`,
      code: `KIHA-${i + 1}`,
      modelId: jp.passengerCoach.modelId,
      kind: jp.passengerCoach.kind,
      length: jp.passengerCoach.length,
      width: jp.passengerCoach.width,
      color: jp.passengerCoach.color,
      cargoType: jp.passengerCoach.cargoType,
      cargoLoaded: true,
      isLocomotive: i === 0,
      flipped: false,
    }));
  }
  if (kind === 'car') {
    return Array.from({ length: count }, (_, i) => ({
      id: `${id}_v${i}`,
      code: `TAKI-${i + 1}`,
      modelId: jp.freightByCargo.fuel.modelId,
      kind: jp.freightByCargo.fuel.kind,
      length: jp.freightByCargo.fuel.length,
      width: jp.freightByCargo.fuel.width,
      color: jp.freightByCargo.fuel.color,
      cargoType: jp.freightByCargo.fuel.cargoType,
      cargoLoaded: true,
      isLocomotive: false,
      flipped: false,
    }));
  }
  return [
    {
      id: `${id}_loco`,
      code: id,
      modelId: jp.mainlineLoco.modelId,
      kind: jp.mainlineLoco.kind,
      length: jp.mainlineLoco.length,
      width: jp.mainlineLoco.width,
      color: jp.mainlineLoco.color,
      cargoType: jp.mainlineLoco.cargoType,
      cargoLoaded: false,
      isLocomotive: true,
      flipped: false,
    },
  ];
}

function makeThreeBlockStage2Map(): YardMapData {
  return {
    id: 'test_stage2_safety',
    name: 'Stage 2 占压复红安全测试线',
    description: '3-block straight line with long first section signal at s=40m',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage2_interlocking',
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -20, maxX: 900, minY: -30, maxY: 30 },
    nodes: [
      { id: 'N_W', kind: 'portal', pos: { x: 0, y: 0 }, portalConfig: { label: '西', direction: 'west' } },
      { id: 'N1', kind: 'junction', pos: { x: 250, y: 0 } },
      { id: 'N2', kind: 'junction', pos: { x: 500, y: 0 } },
      { id: 'N_E', kind: 'portal', pos: { x: 800, y: 0 }, portalConfig: { label: '东', direction: 'east' } },
    ],
    edges: [
      { id: 'E1', code: 'M1', name: '1闭塞', fromNodeId: 'N_W', toNodeId: 'N1', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
      { id: 'E2', code: 'M2', name: '2闭塞', fromNodeId: 'N1', toNodeId: 'N2', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
      { id: 'E3', code: 'M3', name: '3闭塞', fromNodeId: 'N2', toNodeId: 'N_E', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'S1', name: 'S1', kind: 'main', edgeId: 'E1', s: 40, direction: 1, initialAspect: 'red' },
      { id: 'S2', name: 'S2', kind: 'main', edgeId: 'E2', s: 120, direction: 1, initialAspect: 'red' },
      { id: 'S3', name: 'S3', kind: 'main', edgeId: 'E3', s: 120, direction: 1, initialAspect: 'red' },
    ],
    initialConsists: [],
  };
}

function makeExemptionIsolationMap(mode: 'stage1_track_circuit' | 'stage2_interlocking'): YardMapData {
  return {
    id: `test_exempt_iso_${mode}`,
    name: '连挂豁免隔离测试线',
    description: 'Mainline and yard shunt lead converging onto shared track E_Y2',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: mode,
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -20, maxX: 600, minY: -60, maxY: 80 },
    nodes: [
      { id: 'N_W', kind: 'portal', pos: { x: 0, y: 0 }, portalConfig: { label: '西正线', direction: 'west' } },
      { id: 'N_SH', kind: 'buffer', pos: { x: 0, y: 50 } },
      {
        id: 'SW1',
        name: 'SW1',
        kind: 'switch',
        pos: { x: 200, y: 0 },
        switchConfig: {
          facingEdgeId: 'E_Y2',
          straightEdgeId: 'E_MAIN',
          divergingEdgeId: 'E_LEAD',
          initialState: 'straight',
          throwDurationSec: 0.4,
        },
      },
      { id: 'N_E', kind: 'portal', pos: { x: 500, y: 0 }, portalConfig: { label: '东正线', direction: 'east' } },
    ],
    edges: [
      { id: 'E_MAIN', code: 'M1', name: '正线', fromNodeId: 'N_W', toNodeId: 'SW1', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
      { id: 'E_LEAD', code: 'L1', name: '调车牵出线', fromNodeId: 'N_SH', toNodeId: 'SW1', trackType: 'lead', maxSpeedMps: 9.72, geometry: { type: 'line' } },
      { id: 'E_Y2', code: 'Y2', name: '2股道', fromNodeId: 'SW1', toNodeId: 'N_E', trackType: 'yard', maxSpeedMps: 8.33, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'S_MAIN', name: 'S_MAIN', kind: 'main', edgeId: 'E_MAIN', s: 185, direction: 1, initialAspect: 'red' },
      { id: 'S_SHUNT', name: 'SH1', kind: 'shunt', edgeId: 'E_LEAD', s: 185, direction: 1, initialAspect: 'red' },
    ],
    initialConsists: [],
  };
}

function parked(id: string, edgeId: string, headS: number, dir: 1 | -1 = 1): Consist {
  return {
    id, name: id, vehicles: makeJPTrain(id, 'car'), chain: [{ edgeId, dir }], headS,
    speed: 0, maxSpeedMps: 0, accelMps2: 0, decelMps2: 1, tasks: [], activeRoute: null,
    aiState: 'idle', reversingTimerSec: 0, derailed: false,
  };
}

describe('Phase 4.0a P0 signal safety closure & runtime snapshot stabilization', () => {
  it.each([1, -1] as const)('replaces a controlled signal on the same edge in direction %i', (dir) => {
    const map = makeThreeBlockStage2Map();
    const sig = map.signals[0];
    sig.direction = dir;
    sig.s = 110;
    const state = createSimulationState(map);
    const train = parked('C', sig.edgeId, sig.s - dir * 0.01, dir);
    state.consists.push(train);
    expect(setInterlockedRoute(state, sig.id, sig.edgeId).ok).toBe(true);
    const tick = () => stepInterlocking(state, computeAllGeometries(state));
    tick();
    expect(state.signals.S1.aspect).not.toBe('red');
    train.headS = sig.s + dir * 0.02;
    expect(getSignalAspect(state, sig.id).aspect).toBe('red');
    tick();
    expect(state.signals.S1).toMatchObject({ aspect: 'red', commandedOpen: false });
    train.dispatched = true;
    tick();
    expect(state.signals.S1).toMatchObject({ aspect: 'red', commandedOpen: false });
    expect(state.lockedRoutes).toHaveLength(0);
  });

  it.each(['main', 'shunt'] as const)('recovers an automatic %s after clearing, including reverse direction', (kind) => {
    const map = makeThreeBlockStage2Map();
    map.signals = [
      { ...map.signals[0], name: 'M1 闭', s: 180, direction: -1, kind, initialAspect: 'green' },
      { ...map.signals[1], edgeId: 'E1', s: 80, direction: -1, kind },
    ];
    const state = createSimulationState(map);
    const wagon = parked('C', 'E1', 182, -1);
    state.consists.push(wagon);
    const tick = () => stepInterlocking(state, computeAllGeometries(state));
    tick();
    const clear = kind === 'main' ? 'yellow' : 'white';
    expect(state.signals.S1.aspect).toBe(clear);
    wagon.headS = 175;
    tick();
    expect(state.signals.S1.aspect).toBe('red');
    expect(computeAllSignalAspects(state).S1).toBe('red');
    wagon.headS = 45;
    tick();
    expect(getSignalAspect(state, 'S1').aspect).toBe(clear);
    expect(state.signals.S1.aspect).toBe(clear);
    expect(state.signals.S2.aspect).toBe('red');
  });

  it('rejects a fouling car on the other switch leg even with an open Stage 2 route', () => {
    const state = createSimulationState(makeExemptionIsolationMap('stage2_interlocking'));
    expect(setInterlockedRoute(state, 'S_MAIN', 'E_Y2').ok).toBe(true);
    stepInterlocking(state, computeAllGeometries(state));
    expect(state.signals.S_MAIN.aspect).not.toBe('red');
    state.consists.push(parked('FOUL', 'E_LEAD', 205));
    expect(getSignalAspect(state, 'S_MAIN').reason).toContain('侵限');
    expect(computeAllSignalAspects(state).S_MAIN).toBe('red');
    stepInterlocking(state, computeAllGeometries(state));
    expect(state.signals.S_MAIN.aspect).toBe('red');
  });

  it('lets an upstream train leave M6-3 inside its own SW9 approach clearance, then replaces the mast', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);
    const mast = map.signals.find((s) => s.name === 'M6-3 正A')!;
    const portal = map.nodes.find((n) => n.name === '名古屋上行')!;
    const c = parked('JR', mast.edgeId, mast.s - 6.5);
    c.controlMode = 'external_ai';
    c.vehicles = makeJPTrain('JR', 'dmu', 2);
    state.consists.push(c);
    enqueueTask(state, c.id, { type: 'dispatch', portalNodeId: portal.id, label: '名古屋上行' });
    for (let i = 0; i < 500; i++) stepSimulation(state, 0.05);
    expect(c.chain[0].edgeId).not.toBe(mast.edgeId);
    expect(state.signals[mast.id]).toMatchObject({ aspect: 'red', commandedOpen: false });
    expect(state.incidents).toHaveLength(0);
  });

  it.each(['stage1_track_circuit', 'stage2_interlocking'] as const)(
    'does not exempt even the owner on a normal mainline block in %s', (mode) => {
      const map = makeThreeBlockStage2Map();
      map.initialInterlockingMode = mode;
      const state = createSimulationState(map);
      const loco = parked('A', 'E1', 25);
      loco.vehicles = makeJPTrain('A', 'loco');
      state.consists.push(loco, parked('X', 'E2', 90));
      enqueueTask(state, 'A', { type: 'couple', targetConsistId: 'X', label: '连挂' });
      expect(loco.activeRoute?.legs.at(-1)?.stopEdgeId).toBe('E2');
      if (mode === 'stage2_interlocking') {
        expect(setInterlockedRouteForConsist(state, 'A', { geos: computeAllGeometries(state) }).ok).toBe(true);
        stepInterlocking(state, computeAllGeometries(state));
      } else {
        commandToggleSignal(state, 'S1');
      }
      expect(getSignalAspect(state, 'S1').reason).toContain('占用');
      expect(state.signals.S1.aspect).toBe('red');
    }
  );
  it('auto-replaces Stage 2 signal to red immediately at sig.s + 2m on long edge without self-braking the passing train', () => {
    const map = makeThreeBlockStage2Map();
    const state = createSimulationState(map);

    state.consists.push({
      id: 'T1',
      name: '快速T1',
      controlMode: 'external_ai',
      vehicles: makeJPTrain('T1', 'dmu', 2),
      chain: [{ edgeId: 'E1', dir: 1 }],
      headS: 32,
      speed: 8,
      maxSpeedMps: 33.33,
      accelMps2: 0.9,
      decelMps2: 1.0,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    });
    enqueueTask(state, 'T1', { type: 'dispatch', portalNodeId: 'N_E', label: '直通东端' });

    const r = setInterlockedRouteForConsist(state, 'T1', { geos: computeAllGeometries(state) });
    expect(r.ok).toBe(true);
    stepInterlocking(state, computeAllGeometries(state));

    // Before crossing S1 (s=40m): S1 must be open (green/yellow/yellow_green)
    expect(state.signals['S1'].aspect).not.toBe('red');
    expect(state.signals['S1'].commandedOpen).toBe(true);

    // Move train nose to s=42m (only +2m past S1, still 208m BEFORE E2!)
    const t1 = state.consists.find((c) => c.id === 'T1')!;
    t1.headS = 42;
    stepInterlocking(state, computeAllGeometries(state));

    // Automatic Replacement: S1 MUST drop to red and clear commandedOpen immediately
    expect(state.signals['S1'].aspect).toBe('red');
    expect(state.signals['S1'].commandedOpen).toBe(false);

    // Continuing simulation must NOT self-brake T1 at S1 — it cruises cleanly onward!
    for (let i = 0; i < 60; i++) stepSimulation(state, 0.1);
    const t1After = state.consists.find((c) => c.id === 'T1')!;
    expect(t1After.speed).toBeGreaterThan(10);
    expect(t1After.headS > 42 || t1After.chain[0].edgeId !== 'E1').toBe(true);
    expect(state.incidents).toHaveLength(0);
  });

  it('forces Stage 2 signal red on third-party occupancy, rejects occupied manual routes, and blocks ungoverned manual open', () => {
    const map = makeThreeBlockStage2Map();
    const state = createSimulationState(map);

    // Place a third-party consist occupying E1 downstream of S1 (s=150m)
    state.consists.push({
      id: 'OCC',
      name: '占线车',
      vehicles: makeJPTrain('OCC', 'car', 2),
      chain: [{ edgeId: 'E1', dir: 1 }],
      headS: 150,
      speed: 0,
      maxSpeedMps: 0,
      accelMps2: 0,
      decelMps2: 0,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    });

    // 1. Manual toggle of ungoverned main signal in Stage 2 MUST be refused
    expect(commandToggleSignal(state, 'S1')).toBe(false);
    expect(state.signals['S1'].aspect).toBe('red');
    expect(state.signals['S1'].commandedOpen).toBeFalsy();

    // 2. Manual route creation into occupied E1 MUST be rejected
    const r = setInterlockedRoute(state, 'S1', 'E2');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('占用');

    // 3. Even if a route record/signal state were forcibly opened, getSignalAspect MUST return red
    state.lockedRoutes.push({
      id: 'forced_r',
      originSignalId: 'S1',
      governedSignalIds: ['S1', 'S2'],
      destEdgeId: 'E2',
      edgeIds: ['E1', 'E2'],
      switchPositions: {},
      crossingNodeIds: [],
      createdAtSec: 0,
      trainEntered: false,
      signalOpened: true,
      label: 'forced',
    });
    state.signals['S1'].aspect = 'green';
    state.signals['S1'].commandedOpen = true;
    state.signals['S2'].aspect = 'green';
    state.signals['S2'].commandedOpen = true;

    expect(getSignalAspect(state, 'S1').aspect).toBe('red');
    // Calling without geos must also use accurate span geometry (not degraded chain check)
    const occ = state.consists.find((c) => c.id === 'OCC')!;
    occ.headS = 35; // now behind S1 (s=40m)
    expect(getSignalAspect(state, 'S1').aspect).not.toBe('red');
  });

  it('isolates coupling-target exemption so unrelated mainline signals stay red in Stage 1 & Stage 2', () => {
    for (const mode of ['stage1_track_circuit', 'stage2_interlocking'] as const) {
      const state = createSimulationState(makeExemptionIsolationMap(mode));

      // Car X parked on E_Y2
      state.consists.push({
        id: 'CAR_X',
        name: '车厢X',
        vehicles: makeJPTrain('CAR_X', 'car', 1),
        chain: [{ edgeId: 'E_Y2', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 0,
        accelMps2: 0,
        decelMps2: 0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
      });

      // Shunter A on E_LEAD intending to couple CAR_X
      state.consists.push({
        id: 'SHUNTER_A',
        name: '调机A',
        vehicles: makeJPTrain('SHUNTER_A', 'loco', 1),
        chain: [{ edgeId: 'E_LEAD', dir: 1 }],
        headS: 80,
        speed: 0,
        maxSpeedMps: 15,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
      });
      enqueueTask(state, 'SHUNTER_A', {
        type: 'couple',
        targetConsistId: 'CAR_X',
        label: '连挂车厢X',
      });

      // Mainline train B approaching S_MAIN (unrelated to SHUNTER_A)
      state.consists.push({
        id: 'TRAIN_B',
        name: '干线车B',
        vehicles: makeJPTrain('TRAIN_B', 'dmu', 2),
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
      });

      if (mode === 'stage1_track_circuit') {
        state.signals['S_MAIN'].commandedOpen = true;
        state.signals['S_MAIN'].aspect = 'green';
        syncAllSignalAspects(state);
        expect(getSignalAspect(state, 'S_MAIN').aspect).toBe('red');
      } else {
        state.lockedRoutes.push({
          id: 'r_b',
          consistId: 'TRAIN_B',
          originSignalId: 'S_MAIN',
          governedSignalIds: ['S_MAIN'],
          destEdgeId: 'E_Y2',
          edgeIds: ['E_MAIN', 'E_Y2'],
          switchPositions: { SW1: 'straight' },
          crossingNodeIds: [],
          createdAtSec: 0,
          trainEntered: false,
          signalOpened: true,
          label: 'B进Y2',
        });
        state.signals['S_MAIN'].aspect = 'green';
        state.signals['S_MAIN'].commandedOpen = true;
        expect(getSignalAspect(state, 'S_MAIN').aspect).toBe('red');
      }
    }
  });

  it('clears all governedSignalIds on cancel and purges stale locks/signals on cross-stage switch', () => {
    const state = createSimulationState(makeThreeBlockStage2Map());
    state.consists.push({
      id: 'T1',
      name: '列车T1',
      vehicles: makeJPTrain('T1', 'loco', 1),
      chain: [{ edgeId: 'E1', dir: 1 }],
      headS: 20,
      speed: 0,
      maxSpeedMps: 33.33,
      accelMps2: 0.9,
      decelMps2: 1.0,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    });
    enqueueTask(state, 'T1', { type: 'dispatch', portalNodeId: 'N_E', label: '出站' });

    const r = setInterlockedRouteForConsist(state, 'T1', { geos: computeAllGeometries(state) });
    expect(r.ok).toBe(true);
    stepInterlocking(state, computeAllGeometries(state));
    const govIds = r.route!.governedSignalIds ?? [];
    expect(govIds.length).toBeGreaterThanOrEqual(2);
    for (const sid of govIds) {
      expect(state.signals[sid].aspect).not.toBe('red');
    }

    // Cancel multi-block route -> ALL governed signals MUST drop to red + commandedOpen = false
    cancelInterlockedRoute(state, r.route!.id);
    for (const sid of govIds) {
      expect(state.signals[sid].aspect).toBe('red');
      expect(state.signals[sid].commandedOpen).toBe(false);
    }

    // Stage 2 -> Stage 1 switch clears lockedRoutes and resets stale signals
    const r2 = setInterlockedRouteForConsist(state, 'T1', { geos: computeAllGeometries(state) });
    expect(r2.ok).toBe(true);
    expect(state.lockedRoutes.length).toBe(1);
    devSetInterlockingStage(state, 'stage1_track_circuit');
    expect(state.lockedRoutes).toHaveLength(0);
    for (const sid of govIds) {
      expect(state.signals[sid].aspect).toBe('red');
      expect(state.signals[sid].commandedOpen).toBe(false);
    }

    // Stage 1 -> Stage 2 closes ungoverned open main signals
    commandToggleSignal(state, 'S1');
    expect(state.signals['S1'].aspect).not.toBe('red');
    devSetInterlockingStage(state, 'stage2_interlocking');
    expect(state.signals['S1'].aspect).toBe('red');
    expect(state.signals['S1'].commandedOpen).toBe(false);
  });

  it.each([
    { gap: 350, leadSpeed: 22 },
    { gap: 120, leadSpeed: 20 },
  ])('follows a moving leader without emergency braking at $gap m spacing', ({ gap, leadSpeed }) => {
    const straightMap: YardMapData = {
      id: 'test_follow',
      name: '同向跟驰测试线',
      description: 'Straight line for same-direction following',
      version: '1.0.0',
      signalSystem: 'JP',
      initialInterlockingMode: 'stage1_track_circuit',
      bounds: { minX: -20, maxX: 1600, minY: -30, maxY: 30 },
      nodes: [
        { id: 'N_W', kind: 'portal', pos: { x: 0, y: 0 }, portalConfig: { label: '西', direction: 'west' } },
        { id: 'N_E', kind: 'portal', pos: { x: 1500, y: 0 }, portalConfig: { label: '东', direction: 'east' } },
      ],
      edges: [
        { id: 'E1', code: 'M1', name: '正线', fromNodeId: 'N_W', toNodeId: 'N_E', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
      ],
      signals: [],
      initialConsists: [],
    };
    const followState = createSimulationState(straightMap);
    followState.consists.push(
      {
        id: 'LEAD',
        name: '前车',
        controlMode: 'external_ai',
        vehicles: makeJPTrain('LEAD', 'dmu', 2),
        chain: [{ edgeId: 'E1', dir: 1 }],
        headS: 100 + gap,
        speed: leadSpeed,
        maxSpeedMps: 33.33,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
      },
      {
        id: 'TRAIL',
        name: '后车',
        controlMode: 'external_ai',
        vehicles: makeJPTrain('TRAIL', 'dmu', 2),
        chain: [{ edgeId: 'E1', dir: 1 }],
        headS: 100,
        speed: 20,
        maxSpeedMps: 33.33,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
      }
    );
    enqueueTask(followState, 'LEAD', { type: 'dispatch', portalNodeId: 'N_E', label: '出站' });
    enqueueTask(followState, 'TRAIL', { type: 'dispatch', portalNodeId: 'N_E', label: '出站' });

    let minTrailSpeed = Infinity;
    for (let i = 0; i < 40; i++) {
      stepSimulation(followState, 0.1);
      const tr = followState.consists.find((c) => c.id === 'TRAIL');
      if (tr) minTrailSpeed = Math.min(minTrailSpeed, tr.speed);
    }
    expect(minTrailSpeed).toBeGreaterThanOrEqual(20);
    expect(followState.incidents).toHaveLength(0);
  });

  it.each([0, 2])('stops safely for an obstacle initially moving at %i m/s', (leadSpeed) => {
    const map = makeThreeBlockStage2Map();
    map.signals = [];
    const state = createSimulationState(map);
    const trail = parked('TRAIL', 'E1', 60);
    trail.vehicles = makeJPTrain(trail.id, 'dmu', 2);
    trail.controlMode = 'external_ai';
    trail.speed = 12;
    state.consists.push(trail);
    enqueueTask(state, trail.id, { type: 'dispatch', portalNodeId: 'N_E', label: '跟驰' });
    const lead = parked('LEAD', 'E1', 160);
    lead.vehicles = makeJPTrain(lead.id, 'loco');
    lead.speed = leadSpeed;
    state.consists.push(lead);
    for (let i = 0; i < 350; i++) stepSimulation(state, 0.05);
    expect(state.incidents).toHaveLength(0);
    expect(trail.speed).toBe(0);
    expect(trail.headS).toBeGreaterThan(120);
    expect(lead.headS - lead.vehicles[0].length - trail.headS).toBeGreaterThan(5);
  });

  it.each([12, 350])('holds 25 km/h until the rear clears, with a green signal %i m past SW1', (greenS) => {
    const mapDiv: YardMapData = {
      id: 'test_div_latch',
      name: '侧股限速保持测试线',
      description: 'Diverging turnout followed by a distant green signal',
      version: '1.0.0',
      signalSystem: 'JP',
      initialInterlockingMode: 'stage1_track_circuit',
      initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
      bounds: { minX: -20, maxX: 900, minY: -30, maxY: 80 },
      nodes: [
        { id: 'N_W', kind: 'portal', pos: { x: 0, y: 0 }, portalConfig: { label: '西', direction: 'west' } },
        {
          id: 'SW1',
          name: 'SW1',
          kind: 'switch',
          pos: { x: 100, y: 0 },
          switchConfig: {
            facingEdgeId: 'E1',
            straightEdgeId: 'E_STR',
            divergingEdgeId: 'E_DIV',
            initialState: 'diverging',
            throwDurationSec: 0.4,
          },
        },
        { id: 'N_STR', kind: 'buffer', pos: { x: 400, y: 0 } },
        { id: 'N_DIV', kind: 'portal', pos: { x: 700, y: 40 }, portalConfig: { label: '东', direction: 'east' } },
      ],
      edges: [
        { id: 'E1', code: 'M1', name: '接近', fromNodeId: 'N_W', toNodeId: 'SW1', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
        { id: 'E_STR', code: 'S_STR', name: '直股', fromNodeId: 'SW1', toNodeId: 'N_STR', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
        { id: 'E_DIV', code: 'M_DIV', name: '侧股正线', fromNodeId: 'SW1', toNodeId: 'N_DIV', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
      ],
      signals: [
        { id: 'S1', name: 'S1', kind: 'main', edgeId: 'E1', s: 80, direction: 1, initialAspect: 'green' },
        { id: 'S2', name: 'S2', kind: 'main', edgeId: 'E_DIV', s: greenS, direction: 1, initialAspect: 'green' },
      ],
      initialConsists: [],
    };
    const divState = createSimulationState(mapDiv);
    divState.signals['S1'].commandedOpen = true;
    divState.signals['S2'].commandedOpen = true;
    syncAllSignalAspects(divState);
    expect(getSignalAspect(divState, 'S1').aspect).toBe('yellow_diverging');
    expect(getSignalAspect(divState, 'S2').aspect).toBe('green');

    divState.consists.push({
      id: 'DMU',
      name: '快速DMU',
      controlMode: 'external_ai',
      vehicles: makeJPTrain('DMU', 'dmu', 2),
      chain: [{ edgeId: 'E1', dir: 1 }],
      headS: 75,
      speed: 6.5,
      maxSpeedMps: 33.33,
      accelMps2: 0.9,
      decelMps2: 1.0,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    });
    enqueueTask(divState, 'DMU', { type: 'dispatch', portalNodeId: 'N_DIV', label: '侧股正线出站' });

    const zone = getNodeEntryFoulingDistance(getFoulingTopology(mapDiv), 'E_DIV', 'SW1');
    let sawRestriction = false;
    let sawRelease = false;
    for (let i = 0; i < 300; i++) {
      stepSimulation(divState, 0.1);
      const d = divState.consists.find((c) => c.id === 'DMU')!;
      if (d.chain[0].edgeId !== 'E_DIV' || d.headS <= 15) continue;
      const geo = computeAllGeometries(divState)[d.id];
      if (geo.tailEdgeId !== 'E_DIV' || geo.tailS < zone) {
        sawRestriction = true;
        expect(d.activeSignalAspect).toBe('yellow_diverging');
        expect(d.activeSignalLimitMps).toBeCloseTo(25 / 3.6, 3);
        expect(d.speed * 3.6).toBeLessThanOrEqual(26.0);
      }
      if (geo.tailEdgeId === 'E_DIV' && geo.tailS > zone + 5) {
        expect(d.activeSignalLimitMps).toBeUndefined();
        expect(d.speed * 3.6).toBeGreaterThan(25);
        sawRelease = true;
        break;
      }
    }
    expect(sawRestriction).toBe(true);
    expect(sawRelease).toBe(true);
  });

  it('serializes lightweight runtime snapshots (< 50 KB) on JR Yokkaichi and restores identically', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);
    state.funds = 87654;
    state.simTimeSec = 123.4;

    const fullJson = exportSaveJson(state);
    const runtimeJson = serializeRuntimeSnapshot(state);

    expect(fullJson.length).toBeGreaterThan(500_000);
    expect(runtimeJson.length).toBeLessThan(50_000);

    const restoredFull = importSaveJson(fullJson);
    const restored = restoreRuntimeSnapshot(runtimeJson, state.map);
    expect(restored.funds).toBe(87654);
    expect(restored.simTimeSec).toBe(123.4);
    expect(restored.map).toBe(state.map);
    expect(restored.consists).toEqual(restoredFull.consists);
    expect(restored.switches).toEqual(restoredFull.switches);
    expect(restored.signals).toEqual(restoredFull.signals);
    expect(restored.lockedRoutes).toEqual(restoredFull.lockedRoutes);
    expect(restored.activeDeadlocks).toEqual(restoredFull.activeDeadlocks);
  });
});
