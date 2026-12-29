import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  CURRENT_SCHEMA_VERSION,
  PULL_LOOKOUT_SIGHT_M,
  PUSH_LOOKOUT_SIGHT_M,
  YardMapData,
  acceptContract,
  checkPortalBlockConflict,
  commandGrantExternalClearance,
  commandRerouteExternalTrain,
  computeAllGeometries,
  computeDynamicConsistLimits,
  createSimulationState,
  enqueueTask,
  exportSaveJson,
  migrateSimState,
  parseMapJson,
  recordCargoServiceInIndustry,
  refillAvailableContracts,
  stepSimulation,
} from '../src/core';

const goldenJson = JSON.stringify(goldenData);

function runFor(state: ReturnType<typeof createSimulationState>, sec: number) {
  const step = 0.05;
  for (let i = 0; i < Math.ceil(sec / step); i++) {
    stepSimulation(state, step);
  }
}

describe('Phase 2.3 industry chain, manual block clearance & graded lookout', () => {
  it('processes unloaded P1 coal into P2 finished goods and scales consist limits on large maps', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    const coalBefore = state.industry.depots['depot_p1_coal'].stock;
    const goodsBefore = state.industry.depots['depot_p2_goods'].stock;

    // Simulate unloading 2 coal cars at P1 (+40 units)
    recordCargoServiceInIndustry(state, 'E_P1', 'coal', 'inbound', 40);
    expect(state.industry.depots['depot_p1_coal'].stock).toBeGreaterThan(coalBefore);

    // Advance 80s (> 2 cycles of 35s recipe) -> P2 finished goods must grow
    runFor(state, 80);
    expect(state.industry.depots['depot_p2_goods'].stock).toBeGreaterThan(goodsBefore);

    // Dynamic contracts generated with high P2 goods stock should include outbound goods or dynamic shippers
    state.industry.depots['depot_p2_goods'].stock = 110;
    state.contracts = state.contracts.filter((c) => c.status !== 'available');
    refillAvailableContracts(state);
    const avail = state.contracts.filter((c) => c.status === 'available');
    expect(avail.length).toBeGreaterThanOrEqual(4);
    expect(avail.every((c) => Boolean(c.shipper))).toBe(true);
    expect(avail.some((c) => c.kind === 'outbound')).toBe(true);

    // Simulate a large 500m OSM yard: dynamic max cars scales far beyond branch yard cap
    const bigMap: YardMapData = JSON.parse(goldenJson);
    delete bigMap.industryConfig;
    const shiftRight = (id: string, dx: number) => {
      const n = bigMap.nodes.find((x) => x.id === id);
      if (n) n.pos.x += dx;
    };
    shiftRight('N_BUF_HS1', 420);
    shiftRight('SW_XO_N', 200);
    shiftRight('SW_Y1_E', 420);
    shiftRight('SW_Y2_E', 420);
    shiftRight('N_BUF_P1', -400);
    shiftRight('N_BUF_P2', -400);
    shiftRight('N_BUF_P3', -400);
    const oakLimits = computeDynamicConsistLimits(parseMapJson(goldenJson));
    const bigLimits = computeDynamicConsistLimits(bigMap);
    expect(oakLimits.maxCars).toBeGreaterThanOrEqual(2);
    expect(oakLimits.maxCars).toBeLessThanOrEqual(7);
    expect(bigLimits.maxCars).toBeGreaterThanOrEqual(15);
  });

  it('holds external trains in awaiting_clearance, blocks single-track conflict, reserves distinct sidings & reroutes live', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    const avail = state.contracts.filter((c) => c.status === 'available');
    expect(avail.length).toBeGreaterThanOrEqual(2);

    // Accept two contracts back-to-back -> must stay awaiting_clearance and get non-conflicting sidings!
    acceptContract(state, avail[0].id);
    acceptContract(state, avail[1].id);
    const n1 = state.externalTrains[0];
    const n2 = state.externalTrains[1];
    expect(n1.status).toBe('awaiting_clearance');
    expect(n2.status).toBe('awaiting_clearance');
    expect(n1.targetYardEdgeId).not.toBe(n2.targetYardEdgeId);

    // Advancing sim time must NOT auto-spawn trains while awaiting clearance
    runFor(state, 5);
    expect(state.consists.some((c) => c.controlMode === 'external_ai')).toBe(false);

    // Force same entry portal & occupy E_M_W -> conflict guard MUST block release
    n1.entryPortalNodeId = 'N_PORTAL_W';
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    shunter.chain = [{ edgeId: 'E_M_W', dir: 1 }];
    shunter.headS = 30;
    const conflict = checkPortalBlockConflict(state, 'N_PORTAL_W', n1.id);
    expect(conflict.blocked).toBe(true);
    expect(commandGrantExternalClearance(state, n1.id).ok).toBe(false);

    // Clear E_M_W -> grant clearance succeeds and spawns activeRoute
    shunter.chain = [{ edgeId: 'E_Y1_E', dir: -1 }];
    shunter.headS = 50;
    expect(commandGrantExternalClearance(state, n1.id).ok).toBe(true);
    const ext = state.consists.find((c) => c.id === n1.consistId)!;
    expect(ext).toBeDefined();
    expect(ext.activeRoute).not.toBeNull();

    // Live reroute target yard edge while waiting on approach -> updates activeRoute destination
    const newTarget = n1.targetYardEdgeId === 'E_Y2_W' ? 'E_Y2_E' : 'E_Y2_W';
    expect(commandRerouteExternalTrain(state, n1.id, { targetYardEdgeId: newTarget }).ok).toBe(true);
    const lastLeg = ext.activeRoute!.legs[ext.activeRoute!.legs.length - 1];
    expect(lastLeg.stopEdgeId).toBe(newTarget);
  });

  it('enforces pulling (90m) vs shoving (22m) graded lookout, stops cleanly in waiting_obstacle, and resumes when clear', () => {
    expect(PULL_LOOKOUT_SIGHT_M).toBe(90);
    expect(PUSH_LOOKOUT_SIGHT_M).toBe(22);
    expect(PUSH_LOOKOUT_SIGHT_M).toBeLessThan(PULL_LOOKOUT_SIGHT_M);

    const state = createSimulationState(parseMapJson(goldenJson));
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    // Locomotive pulling west toward stationary TRAIN_402 on E_Y1_W (headS=115, east end at s=115)
    enqueueTask(state, 'SHUNTER_01', {
      type: 'move',
      targetEdgeId: 'E_Y1_W',
      targetS: 60,
      label: '牵引接近静止车组',
    });
    runFor(state, 30);

    // Must stop safely before TRAIN_402 with ZERO collision and waiting_obstacle state!
    expect(state.incidents.length).toBe(0);
    expect(shunter.aiState).toBe('waiting_obstacle');
    expect(shunter.waitReason).toContain('瞭望停车');
    const geos = computeAllGeometries(state);
    const shunterX = geos[shunter.id].vehiclePoses[0].x;
    const t402EastX = geos['TRAIN_402'].vehiclePoses[0].x;
    expect(Math.abs(shunterX - t402EastX)).toBeGreaterThan(14); // center-to-center >= ~7m clear + half lengths

    // Move blocking TRAIN_402 out of the way -> shunter automatically resumes and finishes move!
    const t402 = state.consists.find((c) => c.id === 'TRAIN_402')!;
    t402.chain = [{ edgeId: 'E_Y2_W', dir: 1 }];
    t402.headS = 100;
    runFor(state, 30);
    expect(state.incidents.length).toBe(0);
    expect(shunter.aiState).toBe('idle');
    expect(shunter.chain[0].edgeId).toBe('E_Y1_W');
  });

  it('migrates legacy Phase 2.2 saves lacking industry state into v3 cleanly', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    const raw = JSON.parse(exportSaveJson(state)) as Record<string, unknown>;
    raw.schemaVersion = 2;
    delete raw.industry;
    const migrated = migrateSimState(raw);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.industry).toBeDefined();
    expect(Object.keys(migrated.industry.depots).length).toBeGreaterThan(0);
    expect(migrated.industry.computedMaxCars).toBeGreaterThanOrEqual(2);
  });
});
