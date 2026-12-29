import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  YardMapData,
  commandGrantExternalClearance,
  computeAllGeometries,
  createSimulationState,
  enqueueTask,
  getCompiledEdges,
  getRouteLockedEdgeIds,
  getRouteSectionStatus,
  isSwitchLockedByRoute,
  parseMapJson,
  setInterlockedRouteForConsist,
  spawnTestThroughTrain,
  stepInterlocking,
  stepSimulation,
} from '../index';

function createFourSectionCorridorMap(): YardMapData {
  return {
    id: 'test_sectional_release',
    name: '逐段解锁测试走廊',
    description: '4-section corridor with intermediate switch to verify sectional release',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage2_interlocking',
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -20, maxX: 460, minY: -80, maxY: 80 },
    nodes: [
      { id: 'N0', kind: 'buffer', pos: { x: 0, y: 0 } },
      { id: 'N1', kind: 'junction', pos: { x: 100, y: 0 } },
      {
        id: 'SW_MID',
        name: 'SW1',
        kind: 'switch',
        pos: { x: 200, y: 0 },
        switchConfig: {
          facingEdgeId: 'E2',
          straightEdgeId: 'E3',
          divergingEdgeId: 'E_SPUR',
          initialState: 'straight',
          throwDurationSec: 0.4,
        },
      },
      { id: 'N_SPUR', kind: 'buffer', pos: { x: 280, y: 40 } },
      { id: 'N3', kind: 'junction', pos: { x: 320, y: 0 } },
      { id: 'N4', kind: 'buffer', pos: { x: 440, y: 0 } },
    ],
    edges: [
      { id: 'E1', code: 'B1', name: '1区', fromNodeId: 'N0', toNodeId: 'N1', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E2', code: 'B2', name: '2区', fromNodeId: 'N1', toNodeId: 'SW_MID', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E3', code: 'B3', name: '3区', fromNodeId: 'SW_MID', toNodeId: 'N3', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E4', code: 'B4', name: '4区', fromNodeId: 'N3', toNodeId: 'N4', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_SPUR', code: 'S1', name: '侧线', fromNodeId: 'SW_MID', toNodeId: 'N_SPUR', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'SIG_1', name: 'S1', kind: 'main', edgeId: 'E1', s: 82, direction: 1, initialAspect: 'red' },
      { id: 'SIG_2', name: 'S2', kind: 'main', edgeId: 'E2', s: 82, direction: 1, initialAspect: 'red' },
      { id: 'SIG_3', name: 'S3', kind: 'main', edgeId: 'E3', s: 102, direction: 1, initialAspect: 'red' },
    ],
    initialConsists: [
      {
        id: 'TRAIN_A',
        name: 'T-A',
        edgeId: 'E1',
        headS: 55,
        dir: 1,
        maxSpeedMps: 10,
        vehicles: [
          { id: 'a1', code: 'DF200-1', kind: 'mainline_loco', length: 18, width: 3, color: '#B84B39', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
          { id: 'a2', code: 'TAKI-1', kind: 'tankcar', length: 12, width: 3, color: '#D9D2C5', cargoType: 'fuel', cargoLoaded: true, isLocomotive: false },
          { id: 'a3', code: 'TAKI-2', kind: 'tankcar', length: 12, width: 3, color: '#D9D2C5', cargoType: 'fuel', cargoLoaded: true, isLocomotive: false },
        ],
      },
      {
        id: 'SHUNTER_B',
        name: 'DE10-B',
        edgeId: 'E1',
        headS: 10,
        dir: 1,
        maxSpeedMps: 8,
        vehicles: [
          { id: 'b1', code: 'DE10-B', kind: 'shunter', length: 14, width: 3, color: '#C4533A', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
    ],
  };
}

function createHeadOnThroatMap(): YardMapData {
  return {
    id: 'test_head_on_throat',
    name: 'Y6-M7 咽喉防对顶测试场',
    description: 'Single-track throat connecting Y6 and M7 with opposing trains',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage2_interlocking',
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -20, maxX: 420, minY: -80, maxY: 80 },
    nodes: [
      { id: 'N_W', kind: 'buffer', pos: { x: 0, y: 0 } },
      { id: 'N_J1', kind: 'junction', pos: { x: 130, y: 0 } },
      { id: 'N_J2', kind: 'junction', pos: { x: 250, y: 0 } },
      { id: 'N_E', kind: 'portal', pos: { x: 400, y: 0 }, portalConfig: { label: '东干线', direction: 'east' } },
    ],
    edges: [
      { id: 'E_Y6', code: 'Y6', name: '6道', fromNodeId: 'N_W', toNodeId: 'N_J1', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_T1', code: 'T1', name: '单线咽喉', fromNodeId: 'N_J1', toNodeId: 'N_J2', trackType: 'lead', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_M7', code: 'M7', name: 'M7正线', fromNodeId: 'N_J2', toNodeId: 'N_E', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'SIG_Y6_OUT', name: 'Y6出', kind: 'shunt', edgeId: 'E_Y6', s: 112, direction: 1, initialAspect: 'red' },
      { id: 'SIG_T1_E', name: 'T1东', kind: 'main', edgeId: 'E_T1', s: 102, direction: 1, initialAspect: 'red' },
      { id: 'SIG_M7_IN', name: 'M7进', kind: 'main', edgeId: 'E_M7', s: 20, direction: -1, initialAspect: 'red' },
      { id: 'SIG_T1_W', name: 'T1西', kind: 'shunt', edgeId: 'E_T1', s: 18, direction: -1, initialAspect: 'red' },
    ],
    initialConsists: [
      {
        id: 'C_4107',
        name: '货4107',
        edgeId: 'E_Y6',
        headS: 80,
        dir: 1,
        maxSpeedMps: 8,
        vehicles: [
          { id: 'l1', code: 'DF200-1', kind: 'mainline_loco', length: 18, width: 3, color: '#B84B39', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
      {
        id: 'C_4301',
        name: '货4301',
        edgeId: 'E_M7',
        headS: 70,
        dir: -1,
        maxSpeedMps: 10,
        vehicles: [
          { id: 'l2', code: 'DF200-2', kind: 'mainline_loco', length: 18, width: 3, color: '#B84B39', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
    ],
  };
}

describe('Phase 3.2f sectional route release, arrival cleanup & anti-head-on guard', () => {
  it('releases E1 & E2 immediately after tail clears while keeping E3 & E4 locked', () => {
    const state = createSimulationState(createFourSectionCorridorMap());
    // Remove SHUNTER_B temporarily so we isolate TRAIN_A's movement, then put SHUNTER_B behind E1
    const shunterB = state.consists.find((c) => c.id === 'SHUNTER_B')!;
    state.consists = state.consists.filter((c) => c.id !== 'SHUNTER_B');

    enqueueTask(state, 'TRAIN_A', {
      type: 'move',
      targetEdgeId: 'E4',
      targetS: 100,
      label: 'E1->E4',
    });

    const lockRes = setInterlockedRouteForConsist(state, 'TRAIN_A', {
      geos: computeAllGeometries(state),
    });
    expect(lockRes.ok).toBe(true);
    const route = lockRes.route!;
    expect(route.edgeIds).toEqual(['E1', 'E2', 'E3', 'E4']);

    // Move TRAIN_A nose into E2 while tail STILL sits on E1 -> E1 must stay occupied & locked!
    const trainA = state.consists.find((c) => c.id === 'TRAIN_A')!;
    trainA.chain = [
      { edgeId: 'E2', dir: 1 },
      { edgeId: 'E1', dir: 1 },
    ];
    trainA.headS = 20; // 43.2m train -> tail is still inside E1!
    stepInterlocking(state, computeAllGeometries(state));
    expect(getRouteSectionStatus(route, 'E1')).toBe('occupied');
    expect(getRouteLockedEdgeIds(route)).toContain('E1');
    expect(isSwitchLockedByRoute(state, 'SW_MID')).toBe(true);

    // Move TRAIN_A fully into E3 (tail completely past E1, E2, and SW_MID)
    trainA.chain = [{ edgeId: 'E3', dir: 1 }];
    trainA.headS = 90; // tail at ~46.8m inside E3 (completely past SW_MID!)
    stepInterlocking(state, computeAllGeometries(state));
    expect(getRouteSectionStatus(route, 'E1')).toBe('cleared');
    expect(getRouteSectionStatus(route, 'E2')).toBe('cleared');
    expect(getRouteSectionStatus(route, 'E3')).toBe('occupied');
    expect(getRouteSectionStatus(route, 'E4')).toBe('pending');
    expect(isSwitchLockedByRoute(state, 'SW_MID')).toBe(false);
    expect(getRouteLockedEdgeIds(route)).toEqual(['E3', 'E4']);

    // SHUNTER_B can now safely enter & lock E1 -> E2 while TRAIN_A still holds E3 -> E4!
    state.consists.push(shunterB);
    enqueueTask(state, 'SHUNTER_B', {
      type: 'move',
      targetEdgeId: 'E2',
      targetS: 60,
      label: 'B: E1->E2',
    });
    const followRes = setInterlockedRouteForConsist(state, 'SHUNTER_B', {
      geos: computeAllGeometries(state),
    });
    expect(followRes.ok).toBe(true);
    expect(state.lockedRoutes.length).toBe(2);
  });

  it('clears stale arrival route lock once inbound mainline train reaches yard track and uncouples', () => {
    const map = createHeadOnThroatMap();
    const state = createSimulationState(map);
    // Remove C_4107 so Y6 is empty for arrival
    state.consists = state.consists.filter((c) => c.id !== 'C_4107');

    const train = state.consists.find((c) => c.id === 'C_4301')!;
    train.controlMode = 'external_ai';
    train.vehicles.push({
      id: 'car_1',
      code: 'HOKI-1',
      kind: 'gondola',
      length: 12,
      width: 3,
      color: '#5F6E57',
      cargoType: 'coal',
      cargoLoaded: true,
      isLocomotive: false,
      flipped: false,
    });
    train.externalMission = {
      kind: 'inbound_dropoff',
      targetYardEdgeId: 'E_Y6',
      exitPortalNodeId: 'N_E',
      phase: 'entering_yard',
      trainNumber: '货4107',
    };

    enqueueTask(state, 'C_4301', {
      type: 'move',
      targetEdgeId: 'E_Y6',
      targetS: 30,
      label: '进站甩车至 [Y6]',
    });
    const arrRes = setInterlockedRouteForConsist(state, 'C_4301', {
      geos: computeAllGeometries(state),
    });
    expect(arrRes.ok).toBe(true);
    expect(state.lockedRoutes.some((r) => r.destEdgeId === 'E_Y6')).toBe(true);

    // Run until arrival + servicing + uncoupling + transition to departing
    for (let i = 0; i < 650; i++) {
      stepSimulation(state, 0.1);
      if (train.externalMission?.phase === 'departing') break;
    }

    expect(train.externalMission?.phase).toBe('departing');
    const staleArrivalLock = state.lockedRoutes.find(
      (r) => r.consistId === 'C_4301' && r.destEdgeId === 'E_Y6'
    );
    expect(staleArrivalLock).toBeUndefined();
  });

  it('refuses progressive fallback into a single-track throat when opposing train needs the same corridor', () => {
    const state = createSimulationState(createHeadOnThroatMap());

    enqueueTask(state, 'C_4107', {
      type: 'dispatch',
      portalNodeId: 'N_E',
      label: '出站至东干线',
    });
    enqueueTask(state, 'C_4301', {
      type: 'move',
      targetEdgeId: 'E_Y6',
      targetS: 60,
      label: '进站至 [Y6]',
    });

    // Both trains request routes traversing the same single-track throat T1 in opposite directions.
    // Progressive Fallback would otherwise truncate either train INSIDE T1, causing a nose-to-nose deadlock.
    // The anti-head-on guard MUST refuse BOTH harmful partial locks and keep T1 free!
    const r4301 = setInterlockedRouteForConsist(state, 'C_4301', {
      geos: computeAllGeometries(state),
    });
    expect(r4301.ok).toBe(false);
    expect(r4301.partial).not.toBe(true);
    expect(r4301.reason).toContain('对向');
    expect(r4301.reason).toContain('货4107');

    const r4107 = setInterlockedRouteForConsist(state, 'C_4107', {
      geos: computeAllGeometries(state),
    });
    expect(r4107.ok).toBe(false);
    expect(r4107.partial).not.toBe(true);
    expect(r4107.reason).toContain('对向');
    expect(r4107.reason).toContain('货4301');

    // Neither train locked the single-track throat T1!
    expect(state.lockedRoutes).toHaveLength(0);
  });

  it('validates JR Yokkaichi subdivided blocks and runs a 120s multi-train ARS smoke test cleanly', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const compiled = getCompiledEdges(map);

    // All mainline & lead edges strictly <= 220m; auto-split fragments never < 60m
    for (const e of map.edges) {
      const len = compiled[e.id].length;
      if (e.trackType === 'mainline' || e.trackType === 'lead') {
        expect(len, `${e.code} length ${len.toFixed(1)}m > 220m`).toBeLessThanOrEqual(220.5);
      }
      if (/_S\d+$/.test(e.id)) {
        expect(len, `subdivided fragment ${e.code} too short (${len.toFixed(1)}m)`).toBeGreaterThanOrEqual(60);
      }
    }

    // Platforms & yard tracks stay intact (never split by auto-block subdivision)
    const splitNonThrough = map.edges.filter(
      (e) => /_S\d+$/.test(e.id) && (e.trackType === 'yard' || e.trackType === 'platform')
    );
    expect(splitNonThrough).toEqual([]);

    // Multi-train headless ARS run for 120s
    const state = createSimulationState(map);
    spawnTestThroughTrain(state, true);
    const notice = spawnTestThroughTrain(state, false);
    if (notice.status === 'awaiting_clearance') {
      commandGrantExternalClearance(state, notice.id);
    }

    const de10 = state.consists[0];
    const targetYard = map.edges.find(
      (e) => e.id !== de10.chain[0].edgeId && e.trackType === 'yard'
    );
    if (targetYard) {
      enqueueTask(state, de10.id, {
        type: 'move',
        targetEdgeId: targetYard.id,
        label: '多车联动测试调车',
      });
    }

    for (let i = 0; i < 1200; i++) {
      stepSimulation(state, 0.1);
    }

    expect(state.incidents.length).toBe(0);
    for (const c of state.consists) {
      expect(Number.isFinite(c.headS)).toBe(true);
      expect(Number.isFinite(c.speed)).toBe(true);
      expect(c.derailed).toBe(false);
    }
    // No stale locks owned by dispatched/removed consists
    const activeIds = new Set(state.consists.filter((c) => !c.dispatched).map((c) => c.id));
    for (const r of state.lockedRoutes) {
      if (r.consistId) {
        expect(activeIds.has(r.consistId)).toBe(true);
      }
    }
  }, 15000);
});
