import { describe, expect, it } from 'vitest';
import {
  YardMapData,
  createSimulationState,
  enqueueTask,
  getCompiledEdges,
  getLegalNextEdges,
  planMoveRoute,
  setInterlockedRoute,
  stepSimulation,
  validateMap,
} from '../src/core';

function createDiamondCrossingMap(): YardMapData {
  return {
    id: 'test_crossing_map',
    name: '菱形交叉测试场',
    description: 'Minimal 4-way diamond crossing test fixture',
    version: '1.0.0',
    signalSystem: 'JP',
    bounds: { minX: -120, maxX: 120, minY: -120, maxY: 120 },
    nodes: [
      { id: 'N_W', kind: 'buffer', pos: { x: -100, y: 0 } },
      { id: 'N_E', kind: 'buffer', pos: { x: 100, y: 0 } },
      { id: 'N_N', kind: 'buffer', pos: { x: 0, y: -100 } },
      { id: 'N_S', kind: 'buffer', pos: { x: 0, y: 100 } },
      {
        id: 'N_X',
        name: 'X1',
        kind: 'crossing',
        pos: { x: 0, y: 0 },
        crossingConfig: {
          pairA: ['E_W', 'E_E'],
          pairB: ['E_N', 'E_S'],
        },
      },
    ],
    edges: [
      { id: 'E_W', code: 'W1', name: '西', fromNodeId: 'N_W', toNodeId: 'N_X', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
      { id: 'E_E', code: 'E1', name: '东', fromNodeId: 'N_X', toNodeId: 'N_E', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
      { id: 'E_N', code: 'N1', name: '北', fromNodeId: 'N_N', toNodeId: 'N_X', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
      { id: 'E_S', code: 'S1', name: '南', fromNodeId: 'N_X', toNodeId: 'N_S', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'SIG_W', name: 'W', kind: 'main', edgeId: 'E_W', s: 70, direction: 1, initialAspect: 'green' },
      { id: 'SIG_N', name: 'N', kind: 'main', edgeId: 'E_N', s: 70, direction: 1, initialAspect: 'green' },
    ],
    initialConsists: [
      {
        id: 'LOCO_W',
        name: 'L1',
        edgeId: 'E_W',
        headS: 50,
        dir: 1,
        maxSpeedMps: 10,
        vehicles: [
          {
            id: 'v_l1',
            code: 'L1',
            kind: 'shunter',
            length: 14,
            width: 3.0,
            color: '#9E4B3B',
            cargoType: 'none',
            cargoLoaded: false,
            isLocomotive: true,
          },
        ],
      },
    ],
  };
}

describe('4-way diamond crossing support', () => {
  it('validates crossing topology and rejects malformed crossings', () => {
    const valid = createDiamondCrossingMap();
    expect(validateMap(valid).valid).toBe(true);

    const broken = structuredClone(valid);
    broken.nodes.find((n) => n.id === 'N_X')!.crossingConfig = {
      pairA: ['E_W', 'E_E'],
      pairB: ['E_N', 'E_N'], // duplicate edge
    };
    expect(validateMap(broken).valid).toBe(false);
  });

  it('routes strictly straight-through pairA/pairB without cross-track leakage', () => {
    const map = createDiamondCrossingMap();
    const wNext = getLegalNextEdges(map, 'E_W', 1);
    expect(wNext.map((o) => o.edgeId)).toEqual(['E_E']);
    expect(wNext[0].isSwitch).toBe(false);

    const eNext = getLegalNextEdges(map, 'E_E', -1);
    expect(eNext.map((o) => o.edgeId)).toEqual(['E_W']);

    const nNext = getLegalNextEdges(map, 'E_N', 1);
    expect(nNext.map((o) => o.edgeId)).toEqual(['E_S']);

    const sNext = getLegalNextEdges(map, 'E_S', -1);
    expect(sNext.map((o) => o.edgeId)).toEqual(['E_N']);
  });

  it('plans A* move and physically drives consist straight across crossing', () => {
    const map = createDiamondCrossingMap();
    const state = createSimulationState(map);
    const compiled = getCompiledEdges(map);

    const route = planMoveRoute(map, compiled, state.consists[0], 'E_E', 60);
    expect(route).not.toBeNull();
    expect(route!.legs[0].steps.map((s) => s.edgeId)).toEqual(['E_W', 'E_E']);

    enqueueTask(state, 'LOCO_W', {
      type: 'move',
      targetEdgeId: 'E_E',
      targetS: 60,
      label: '穿越菱形交叉',
    });

    for (let i = 0; i < 300; i++) {
      stepSimulation(state, 0.1);
    }

    const loco = state.consists[0];
    expect(loco.derailed).toBe(false);
    expect(loco.chain[0].edgeId).toBe('E_E');
    expect(loco.headS).toBeCloseTo(60, 0);
  });

  it('blocks simultaneous hostile Stage 2 routes sharing a crossing node', () => {
    const map = createDiamondCrossingMap();
    map.initialUpgrades = ['interlocking'];
    const state = createSimulationState(map);
    expect(state.interlockingMode).toBe('stage2_interlocking');

    const r1 = setInterlockedRoute(state, 'SIG_W', 'E_E');
    expect(r1.ok).toBe(true);
    expect(r1.route?.crossingNodeIds).toEqual(['N_X']);

    const r2 = setInterlockedRoute(state, 'SIG_N', 'E_S');
    expect(r2.ok).toBe(false);
    expect(r2.reason).toContain('N_X');
  });
});
