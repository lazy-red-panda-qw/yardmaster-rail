import { describe, expect, it } from 'vitest';
import yokkaichiData from '../public/maps/yokkaichi_jr_yard.json';
import {
  YardMapData,
  cancelTasks,
  commandToggleHoldSignal,
  computeAllGeometries,
  createSimulationState,
  enqueueTask,
  parseMapJson,
  setInterlockedRoute,
  setInterlockedRouteForConsist,
  spawnTestThroughTrain,
  stepInterlocking,
  stepSimulation,
} from '../src/core';

function createInterlockingCrossMap(): YardMapData {
  return {
    id: 'test_ars_cross',
    name: 'ARS 冲突测试场',
    description: 'Two perpendicular routes crossing at X1 with switches',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage2_interlocking',
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -140, maxX: 140, minY: -120, maxY: 120 },
    nodes: [
      { id: 'N_W', kind: 'buffer', pos: { x: -120, y: 0 } },
      { id: 'N_E', kind: 'buffer', pos: { x: 120, y: 0 } },
      { id: 'N_N', kind: 'buffer', pos: { x: 0, y: -100 } },
      { id: 'N_S', kind: 'buffer', pos: { x: 0, y: 100 } },
      {
        id: 'N_X',
        name: 'X1',
        kind: 'crossing',
        pos: { x: 0, y: 0 },
        crossingConfig: { pairA: ['E_W', 'E_E'], pairB: ['E_N', 'E_S'] },
      },
    ],
    edges: [
      { id: 'E_W', code: 'W1', name: '西', fromNodeId: 'N_W', toNodeId: 'N_X', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_E', code: 'E1', name: '东', fromNodeId: 'N_X', toNodeId: 'N_E', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_N', code: 'N1', name: '北', fromNodeId: 'N_N', toNodeId: 'N_X', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_S', code: 'S1', name: '南', fromNodeId: 'N_X', toNodeId: 'N_S', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'SIG_W', name: 'W', kind: 'main', edgeId: 'E_W', s: 80, direction: 1, initialAspect: 'red' },
      { id: 'SIG_N', name: 'N', kind: 'main', edgeId: 'E_N', s: 70, direction: 1, initialAspect: 'red' },
    ],
    initialConsists: [
      {
        id: 'LOCO_W',
        name: 'L-W',
        edgeId: 'E_W',
        headS: 45,
        dir: 1,
        maxSpeedMps: 10,
        vehicles: [
          {
            id: 'v_w',
            code: 'DE10-1',
            kind: 'shunter',
            length: 14,
            width: 3,
            color: '#C4533A',
            cargoType: 'none',
            cargoLoaded: false,
            isLocomotive: true,
          },
        ],
      },
    ],
  };
}

describe('Phase 3.2b CTC/ARS auto-routing & one-click consist interlocking', () => {
  it('locks consist route with electric switch timing, auto-opens signal, and rejects hostile routes', () => {
    const map = createInterlockingCrossMap();
    const state = createSimulationState(map);
    expect(state.interlockingMode).toBe('stage2_interlocking');
    expect(state.upgrades.electricSwitches).toBe(true);

    // 1. Lock conflicting perpendicular route N -> S first
    const hostile = setInterlockedRoute(state, 'SIG_N', 'E_S');
    expect(hostile.ok).toBe(true);

    // 2. Try one-click route W -> E across X1 -> MUST BE REJECTED
    enqueueTask(state, 'LOCO_W', {
      type: 'move',
      targetEdgeId: 'E_E',
      targetS: 60,
      label: '穿越交叉',
    });
    const denied = setInterlockedRouteForConsist(state, 'LOCO_W', {
      geos: computeAllGeometries(state),
    });
    expect(denied.ok).toBe(false);
    expect(denied.reason).toContain('X1');
    expect(denied.conflict?.kind).toBe('crossing_locked');
    expect(denied.conflict?.nodeId).toBe('N_X');
    expect(state.signals['SIG_W'].aspect).toBe('red');

    // 3. Cancel hostile route and lock LOCO_W route cleanly
    state.lockedRoutes = [];
    const ok = setInterlockedRouteForConsist(state, 'LOCO_W', {
      geos: computeAllGeometries(state),
    });
    expect(ok.ok).toBe(true);
    expect(ok.route?.consistId).toBe('LOCO_W');
    expect(ok.route?.governedSignalIds).toContain('SIG_W');

    // Advance one tick so stepInterlocking opens SIG_W (buffer-terminated E_E -> yellow caution)
    stepSimulation(state, 0.1);
    expect(state.signals['SIG_W'].aspect).toBe('yellow');
  });

  it('ARS opens green-wave automatically for Yokkaichi through passenger train, and respects holdSignal', () => {
    // Case A: ARS ON, no holdSignal -> auto-locks route and cruises past home signal
    const mapA = parseMapJson(JSON.stringify(yokkaichiData));
    const stateA = createSimulationState(mapA);
    expect(stateA.upgrades.arsAutoRouting).toBe(true);
    expect(stateA.arsMainlineEnabled).toBe(true);

    const paxA = spawnTestThroughTrain(stateA, true);
    paxA.spawnAtSec = stateA.simTimeSec;
    stepSimulation(stateA, 0.2);

    const cA = stateA.consists.find((c) => c.id === paxA.consistId)!;
    expect(cA).toBeDefined();

    // Run 2.0s so ARS fires (0.6s interval) & electric switches throw (0.4s) & signals open
    for (let i = 0; i < 20; i++) stepSimulation(stateA, 0.1);
    const lockedA = stateA.lockedRoutes.find((r) => r.consistId === cA.id);
    expect(lockedA).toBeDefined();
    const openedAny = (lockedA?.governedSignalIds ?? []).some(
      (sid) => stateA.signals[sid]?.aspect !== 'red'
    );
    expect(openedAny || lockedA?.trainEntered).toBe(true);

    // Case B: holdSignal = true -> ARS refuses to lock/open signal, train stops safely at red
    const mapB = parseMapJson(JSON.stringify(yokkaichiData));
    const stateB = createSimulationState(mapB);
    const paxB = spawnTestThroughTrain(stateB, true);
    paxB.spawnAtSec = stateB.simTimeSec;
    stepSimulation(stateB, 0.1);
    const cB = stateB.consists.find((c) => c.id === paxB.consistId)!;
    expect(commandToggleHoldSignal(stateB, cB.id)).toBe(true);
    expect(cB.holdSignal).toBe(true);

    for (let i = 0; i < 250; i++) stepSimulation(stateB, 0.1);
    expect(stateB.lockedRoutes.some((r) => r.consistId === cB.id)).toBe(false);
    expect(cB.dispatched).not.toBe(true);
    expect(cB.aiState === 'waiting_signal' || Math.abs(cB.speed) < 0.2).toBe(true);
  });
});

function createMultiSignalCorridorMap(): YardMapData {
  return {
    id: 'test_progressive_corridor',
    name: '分段渐进排路测试走廊',
    description: 'E1[SIG_1] -> E2[SIG_2] -> E3[occupied]',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage2_interlocking',
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -20, maxX: 340, minY: -40, maxY: 40 },
    nodes: [
      { id: 'N0', kind: 'buffer', pos: { x: 0, y: 0 } },
      { id: 'N1', kind: 'junction', pos: { x: 100, y: 0 } },
      { id: 'N2', kind: 'junction', pos: { x: 200, y: 0 } },
      { id: 'N3', kind: 'buffer', pos: { x: 300, y: 0 } },
    ],
    edges: [
      { id: 'E1', code: 'M1', name: '一段', fromNodeId: 'N0', toNodeId: 'N1', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E2', code: 'M2', name: '二段', fromNodeId: 'N1', toNodeId: 'N2', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E3', code: 'M3', name: '三段', fromNodeId: 'N2', toNodeId: 'N3', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'SIG_1', name: 'S1', kind: 'main', edgeId: 'E1', s: 75, direction: 1, initialAspect: 'red' },
      { id: 'SIG_2', name: 'S2', kind: 'main', edgeId: 'E2', s: 80, direction: 1, initialAspect: 'red' },
    ],
    initialConsists: [
      {
        id: 'TRAIN_A',
        name: 'T-A',
        edgeId: 'E1',
        headS: 45,
        dir: 1,
        maxSpeedMps: 10,
        vehicles: [
          {
            id: 'va',
            code: 'DE10-A',
            kind: 'shunter',
            length: 14,
            width: 3,
            color: '#C4533A',
            cargoType: 'none',
            cargoLoaded: false,
            isLocomotive: true,
          },
        ],
      },
      {
        id: 'BLOCKER',
        name: 'BLK',
        edgeId: 'E3',
        headS: 60,
        dir: 1,
        maxSpeedMps: 10,
        vehicles: [
          {
            id: 'vb',
            code: 'HOKI-1',
            kind: 'gondola',
            length: 14,
            width: 3,
            color: '#5F6E57',
            cargoType: 'coal',
            cargoLoaded: true,
            isLocomotive: false,
          },
        ],
      },
    ],
  };
}

describe('Phase 3.2d deadlock GC, structured conflict diagnosis & progressive fallback', () => {
  it('garbage-collects ghost locked routes when consist task is cancelled or diverged', () => {
    const map = createInterlockingCrossMap();
    const state = createSimulationState(map);

    enqueueTask(state, 'LOCO_W', {
      type: 'move',
      targetEdgeId: 'E_E',
      targetS: 60,
      label: 'W->E',
    });
    const resA = setInterlockedRouteForConsist(state, 'LOCO_W', {
      geos: computeAllGeometries(state),
    });
    expect(resA.ok).toBe(true);
    expect(state.lockedRoutes.length).toBe(1);

    // Cancel LOCO_W task -> ghost lock should be immediately cleared (and also on stepInterlocking)
    cancelTasks(state, 'LOCO_W');
    stepInterlocking(state, computeAllGeometries(state));
    expect(state.lockedRoutes.length).toBe(0);

    // Re-lock and simulate path divergence (activeRoute changed without crossing occupied)
    enqueueTask(state, 'LOCO_W', {
      type: 'move',
      targetEdgeId: 'E_E',
      targetS: 60,
      label: 'W->E',
    });
    expect(setInterlockedRouteForConsist(state, 'LOCO_W', { geos: computeAllGeometries(state) }).ok).toBe(true);
    state.consists[0].activeRoute!.legs[0].steps = [{ edgeId: 'E_W', dir: 1 }];
    stepInterlocking(state, computeAllGeometries(state));
    expect(state.lockedRoutes.length).toBe(0);

    // Perpendicular N -> S can now lock cleanly
    const resB = setInterlockedRoute(state, 'SIG_N', 'E_S');
    expect(resB.ok).toBe(true);
  });

  it('returns structured RouteConflictInfo with exact kind, nodeId/edgeId & blockingConsistId', () => {
    const map = createInterlockingCrossMap();
    const state = createSimulationState(map);

    // Add a blocker on E_E
    state.consists.push({
      id: 'OCC_E',
      name: 'OCC',
      vehicles: [
        {
          id: 'vo',
          code: 'WAMU-1',
          kind: 'boxcar',
          length: 14,
          width: 3,
          color: '#855840',
          cargoType: 'general',
          cargoLoaded: true,
          isLocomotive: false,
          flipped: false,
        },
      ],
      chain: [{ edgeId: 'E_E', dir: 1 }],
      headS: 50,
      speed: 0,
      maxSpeedMps: 6,
      accelMps2: 0.9,
      decelMps2: 1.4,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    });

    enqueueTask(state, 'LOCO_W', {
      type: 'move',
      targetEdgeId: 'E_E',
      targetS: 80,
      label: 'W->E',
    });
    const res = setInterlockedRouteForConsist(state, 'LOCO_W', {
      geos: computeAllGeometries(state),
    });
    expect(res.ok).toBe(false);
    expect(res.reason.length).toBeGreaterThan(0);
    expect(res.conflict?.kind).toBe('edge_occupied');
    expect(res.conflict?.edgeId).toBe('E_E');
    expect(res.conflict?.blockingConsistId).toBe('OCC_E');
  });

  it('progressively locks up to the nearest protective signal before a remote conflict and keeps it RED', () => {
    const map = createMultiSignalCorridorMap();
    const state = createSimulationState(map);

    enqueueTask(state, 'TRAIN_A', {
      type: 'move',
      targetEdgeId: 'E3',
      targetS: 30,
      label: 'E1->E3',
    });
    const res = setInterlockedRouteForConsist(state, 'TRAIN_A', {
      geos: computeAllGeometries(state),
    });
    expect(res.ok).toBe(true);
    expect(res.partial).toBe(true);
    expect(res.conflict?.edgeId).toBe('E3');
    expect(res.conflict?.blockingConsistId).toBe('BLOCKER');
    expect(res.route?.governedSignalIds).toEqual(['SIG_1']);

    // Advance one tick so stepInterlocking opens SIG_1 (leading to red protective SIG_2 -> yellow) while keeping protective SIG_2 RED!
    stepSimulation(state, 0.1);
    expect(state.signals['SIG_1'].aspect).toBe('yellow');
    expect(state.signals['SIG_2'].aspect).toBe('red');
  });

  it('manual one-click routing auto-releases holdSignal, while ARS strictly obeys holdSignal', () => {
    const map = createInterlockingCrossMap();
    map.initialUpgrades = { electricSwitches: true, arsAutoRouting: true };
    const state = createSimulationState(map);

    enqueueTask(state, 'LOCO_W', {
      type: 'move',
      targetEdgeId: 'E_E',
      targetS: 60,
      label: 'W->E',
    });
    commandToggleHoldSignal(state, 'LOCO_W');
    expect(state.consists[0].holdSignal).toBe(true);

    // ARS must obey holdSignal and NOT open SIG_W
    for (let i = 0; i < 15; i++) stepSimulation(state, 0.1);
    expect(state.signals['SIG_W'].aspect).toBe('red');
    expect(state.lockedRoutes.length).toBe(0);

    // Manual one-click routing MUST auto-release holdSignal and lock route!
    const manual = setInterlockedRouteForConsist(state, 'LOCO_W', {
      geos: computeAllGeometries(state),
      isARS: false,
    });
    expect(manual.ok).toBe(true);
    expect(manual.reason).toContain('解除扣车');
    expect(state.consists[0].holdSignal).toBe(false);
    stepSimulation(state, 0.1);
    expect(state.signals['SIG_W'].aspect).toBe('yellow');
  });
});
