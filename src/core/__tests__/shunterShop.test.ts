import { describe, expect, it } from 'vitest';
import oakridgeData from '../../../public/maps/industrial_branch_yard.json';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  Consist,
  SHUNTER_SPAWN_EXTRA_CLEARANCE_M,
  computeAllGeometries,
  createSimulationState,
  findSafeShunterSpawnTracks,
  getCompiledEdges,
  getFoulingTopology,
  getNodeEntryFoulingDistance,
  getPlayerShunters,
  getPurchasableShunters,
  getRetireEligibility,
  parseMapJson,
  purchaseShunter,
  retireShunter,
  setShunterZoneLabel,
  testOBBOverlap,
} from '../index';

function loadOakridge() {
  return createSimulationState(parseMapJson(JSON.stringify(oakridgeData)));
}

function loadYokkaichi() {
  return createSimulationState(parseMapJson(JSON.stringify(yokkaichiData)));
}

describe('Phase 3.2h locomotive depot acquisition & retirement', () => {
  it('returns authentic regional models and fleet caps for Oakridge (CN) and Yokkaichi (JP)', () => {
    const oak = loadOakridge();
    const oakShop = getPurchasableShunters(oak);
    expect(oakShop.signalSystem).toBe('CN');
    expect(oakShop.fleetCap).toBe(3);
    expect(oakShop.models.map((m) => m.modelId)).toEqual(['DF7G', 'HXN3B']);
    expect(oakShop.models.every((m) => m.powerKw > 0 && m.tractiveEffortKn > 0)).toBe(true);

    const yok = loadYokkaichi();
    const yokShop = getPurchasableShunters(yok);
    expect(yokShop.signalSystem).toBe('JP');
    expect(yokShop.fleetCap).toBe(6);
    expect(yokShop.models.map((m) => m.modelId)).toEqual(['JNR_DE10', 'JRF_DF200']);
    expect(yokShop.models.every((m) => m.powerKw > 0 && m.tractiveEffortKn > 0)).toBe(true);
  });

  it('rejects occupied, route-locked, and under-length tracks in findSafeShunterSpawnTracks', () => {
    const state = loadYokkaichi();
    const locoLength = 14.2;
    const locoWidth = 2.95;

    const initialSafe = findSafeShunterSpawnTracks(state, locoLength, locoWidth);
    expect(initialSafe.length).toBeGreaterThan(0);

    // Every returned candidate satisfies usableLengthM >= locoLength + extra clearance
    const compiled = getCompiledEdges(state.map);
    const fouling = getFoulingTopology(state.map, compiled);
    for (const cand of initialSafe) {
      expect(cand.usableLengthM).toBeGreaterThanOrEqual(
        locoLength + SHUNTER_SPAWN_EXTRA_CLEARANCE_M
      );
      const edge = state.map.edges.find((e) => e.id === cand.edgeId)!;
      expect(['yard', 'headshunt', 'runaround']).toContain(edge.trackType);
      const fFrom = getNodeEntryFoulingDistance(fouling, edge.id, edge.fromNodeId);
      const fTo = getNodeEntryFoulingDistance(fouling, edge.id, edge.toNodeId);
      expect(cand.edgeLengthM - fFrom - fTo).toBeGreaterThan(locoLength);
    }

    // 1. Occupying the top candidate removes it from safe list
    const firstCand = initialSafe[0];
    const blocker: Consist = {
      id: 'BLOCKER_01',
      name: 'BLOCKER_01',
      vehicles: [
        {
          id: 'V_BLOCK_1',
          code: 'B-01',
          kind: 'boxcar',
          length: 13.5,
          width: 2.95,
          color: '#777',
          cargoType: 'general',
          cargoLoaded: false,
          isLocomotive: false,
          flipped: false,
        },
      ],
      chain: [{ edgeId: firstCand.edgeId, dir: 1 }],
      headS: firstCand.safeCenterS + 6.75,
      speed: 0,
      maxSpeedMps: 10,
      accelMps2: 1,
      decelMps2: 1,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    };
    state.consists.push(blocker);
    const afterOccupy = findSafeShunterSpawnTracks(state, locoLength, locoWidth);
    expect(afterOccupy.some((c) => c.edgeId === firstCand.edgeId)).toBe(false);

    // 2. Active route lock removes the next candidate from safe list
    const secondCand = afterOccupy[0];
    state.lockedRoutes.push({
      id: 'LR_TEST_1',
      originSignalId: 'SIG_TEST',
      destEdgeId: secondCand.edgeId,
      edgeIds: [secondCand.edgeId],
      switchPositions: {},
      crossingNodeIds: [],
      governedSignalIds: [],
      sectionStates: { [secondCand.edgeId]: 'pending' },
      trainEntered: false,
      signalOpened: false,
      label: '测试进路',
      createdAtSec: 0,
    });
    const afterLock = findSafeShunterSpawnTracks(state, locoLength, locoWidth);
    expect(afterLock.some((c) => c.edgeId === secondCand.edgeId)).toBe(false);

    // 3. Locking all remaining candidates yields empty list & refuses purchase without deducting funds
    for (const c of afterLock) {
      state.lockedRoutes.push({
        id: `LR_FILL_${c.edgeId}`,
        originSignalId: 'SIG_TEST',
        destEdgeId: c.edgeId,
        edgeIds: [c.edgeId],
        switchPositions: {},
        crossingNodeIds: [],
        governedSignalIds: [],
        sectionStates: { [c.edgeId]: 'pending' },
        trainEntered: false,
        signalOpened: false,
        label: '占线测试进路',
        createdAtSec: 0,
      });
    }
    expect(findSafeShunterSpawnTracks(state, locoLength, locoWidth)).toEqual([]);
    state.funds = 200000;
    const fundsBefore = state.funds;
    const res = purchaseShunter(state, { modelId: 'JNR_DE10' });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('暂无空闲股道');
    expect(state.funds).toBe(fundsBefore);
  });

  it('purchases shunters up to fleetCap with globally unique IDs, exact fund deduction, and zero SAT collisions', () => {
    const state = loadYokkaichi();
    state.funds = 300000;
    const shop = getPurchasableShunters(state);
    const startCount = shop.fleetCount;
    const cap = shop.fleetCap;

    const modelOrder = ['JNR_DE10', 'JRF_DF200', 'JNR_DE10', 'JRF_DF200'];
    let expectedFunds = state.funds;
    for (let i = 0; i < cap - startCount; i++) {
      const modelId = modelOrder[i % modelOrder.length];
      const spec = shop.models.find((m) => m.modelId === modelId)!;
      const res = purchaseShunter(state, { modelId, zoneLabel: '主货场' });
      expect(res.ok).toBe(true);
      expect(res.cost).toBe(spec.cost);
      expectedFunds -= spec.cost;
      expect(state.funds).toBe(expectedFunds);
    }

    // All consist IDs and vehicle codes must be globally unique
    const consistIds = state.consists.map((c) => c.id);
    expect(new Set(consistIds).size).toBe(consistIds.length);
    const vehicleCodes = state.consists.flatMap((c) => c.vehicles.map((v) => v.code));
    expect(new Set(vehicleCodes).size).toBe(vehicleCodes.length);

    // Zero SAT OBB collisions across all active consists on the yard
    const geos = computeAllGeometries(state);
    const active = state.consists.filter((c) => !c.dispatched);
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const obbsA = geos[active[i].id]?.vehicleOBBs ?? [];
        const obbsB = geos[active[j].id]?.vehicleOBBs ?? [];
        for (const a of obbsA) {
          for (const b of obbsB) {
            expect(testOBBOverlap(a, b).overlapped).toBe(false);
          }
        }
      }
    }

    // Exceeding fleetCap must fail cleanly without deducting funds
    const overRes = purchaseShunter(state, { modelId: 'JNR_DE10' });
    expect(overRes.ok).toBe(false);
    expect(overRes.reason).toContain('编制上限');
    expect(state.funds).toBe(expectedFunds);
  });

  it('rejects purchase when funds are insufficient', () => {
    const state = loadOakridge();
    state.funds = 1000;
    const res = purchaseShunter(state, { modelId: 'DF7G' });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('资金不足');
    expect(state.funds).toBe(1000);
  });

  it('enforces safe retirement guards, exact 60% refund, and zoneLabel updates', () => {
    const oak = loadOakridge();
    // Starter Oakridge has only 1 shunter -> cannot retire
    const solo = getPlayerShunters(oak)[0];
    expect(retireShunter(oak, solo.id).ok).toBe(false);
    expect(getRetireEligibility(oak, solo.id).eligible).toBe(false);

    // Zone label update works cleanly
    expect(setShunterZoneLabel(oak, solo.id, '东咽喉')).toBe(true);
    expect(solo.zoneLabel).toBe('东咽喉');
    expect(setShunterZoneLabel(oak, solo.id, '   ')).toBe(true);
    expect(solo.zoneLabel).toBeUndefined();

    // Purchase a second shunter in Yokkaichi for retirement guard tests
    const yok = loadYokkaichi();
    yok.funds = 100000;
    const buyRes = purchaseShunter(yok, { modelId: 'JNR_DE10', zoneLabel: 'コスモ石油' });
    expect(buyRes.ok).toBe(true);
    const bought = yok.consists.find((c) => c.id === buyRes.consistId)!;
    expect(bought.zoneLabel).toBe('コスモ石油');

    // Moving guard
    bought.speed = 2.0;
    expect(retireShunter(yok, bought.id).ok).toBe(false);
    bought.speed = 0;

    // Coupled freight car guard
    bought.vehicles.push({
      id: 'V_EXTRA_CAR',
      code: 'EXTRA-1',
      kind: 'boxcar',
      length: 13.8,
      width: 2.9,
      color: '#855840',
      cargoType: 'general',
      cargoLoaded: false,
      isLocomotive: false,
      flipped: false,
    });
    expect(retireShunter(yok, bought.id).ok).toBe(false);
    bought.vehicles.pop();

    // Active task queue guard
    bought.tasks.push({
      id: 'T_1',
      type: 'move',
      targetEdgeId: bought.chain[0].edgeId,
      label: '测试任务',
    });
    expect(retireShunter(yok, bought.id).ok).toBe(false);
    bought.tasks = [];

    // Active locked route guard
    yok.lockedRoutes.push({
      id: 'LR_OWN',
      originSignalId: 'SIG_X',
      destEdgeId: bought.chain[0].edgeId,
      edgeIds: [bought.chain[0].edgeId],
      switchPositions: {},
      crossingNodeIds: [],
      governedSignalIds: [],
      consistId: bought.id,
      sectionStates: { [bought.chain[0].edgeId]: 'occupied' },
      trainEntered: true,
      signalOpened: true,
      label: '本车测试进路',
      createdAtSec: 0,
    });
    expect(retireShunter(yok, bought.id).ok).toBe(false);
    yok.lockedRoutes = [];

    // Happy path: stationary solo idle shunter with > 1 fleet returns exact 60% refund
    const fundsBeforeRetire = yok.funds;
    const expectedRefund = Math.round(18000 * 0.6);
    const retRes = retireShunter(yok, bought.id);
    expect(retRes.ok).toBe(true);
    expect(retRes.refund).toBe(expectedRefund);
    expect(yok.funds).toBe(fundsBeforeRetire + expectedRefund);
    expect(yok.consists.some((c) => c.id === bought.id)).toBe(false);
  });
});
