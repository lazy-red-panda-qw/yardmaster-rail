import { describe, expect, it } from 'vitest';
import { resourceView } from '../src/core/dispatch';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import oakridge from '../public/maps/industrial_branch_yard.json';
import proving from '../public/maps/trackwork_proving_ground.json';
import {
  RewindHistory, acceptContract, callMainlinePickup, cancelTasks, commandGrantExternalClearance, computeConsistLength,
  cancelInterlockedRoute, devDeleteConsist, setInterlockedRoute,
  createSimulationState, devSpawnConsistOnEdge, devUnlockAllTech, enqueueTask,
  exportSaveJson, getCompiledEdges, getEdgeCode, getFoulingTopology, getFreightCarSpec, getNodeEntryFoulingDistance,
  getRailNetwork, importSaveJson, invalidateMapCaches, isDeadEndTrack, parseMapJson, pickupPrecheck,
  portalPool, rankAvailableYardEdges, restoreRuntimeSnapshot, scheduleExternalTrain, serializeRuntimeSnapshot,
  stepSimulation, type SimState,
} from '../src/core';

const load = (map: unknown) => createSimulationState(parseMapJson(JSON.stringify(map)));

function run(state: SimState, seconds: number) {
  for (let i = 0; i < seconds * 4; i++) stepSimulation(state, 0.25);
}

function opposing() {
  const state = load(yokkaichi);
  const id = (code: string) => state.map.edges.find((e) => e.code === code)!.id;
  const entry = state.map.edges.find((e) => e.code === 'SH1')!.toNodeId;
  const exit = state.map.nodes.find((n) => n.name === '名古屋上行')!.id;
  const notice = scheduleExternalTrain(state, {
    kind: 'inbound_dropoff', entryPortalNodeId: entry, exitPortalNodeId: exit,
    delaySec: 0, requireManualClearance: false, label: '塩浜到达', targetYardEdgeId: id('Y15'),
    contractId: state.contracts[0].id,
    carSpecs: [{ ...getFreightCarSpec('JP', 'general'), count: 1, targetPlatformEdgeId: id('FT1') }],
  });
  stepSimulation(state, 0.05);
  const incoming = state.consists.find((c) => c.id === notice.consistId)!;
  expect(incoming.vehicles).toHaveLength(2);
  expect(incoming.pbs?.stage).toBe('intent');
  expect(state.dispatch!.intents[0].request.agentLengthM).toBe(computeConsistLength(incoming.vehicles));
  expect(state.dispatch!.intents[0].request.nextTarget?.entries?.[0].berthId)
    .toBe(incoming.activeRoute!.legs[1].stopEdgeId);
  expect(state.dispatch!.reservations).toEqual([]);
  expect(state.lockedRoutes).toEqual([]);
  const leaving = devSpawnConsistOnEdge(state, id('M4-3'), 'mainline_loco', 1)!;
  leaving.chain[0].dir = -1;
  leaving.headS = 90;
  leaving.controlMode = 'external_ai';
  leaving.externalMission = { kind: 'inbound_dropoff', exitPortalNodeId: entry, phase: 'departing' };
  enqueueTask(state, leaving.id, { type: 'dispatch', portalNodeId: entry, label: '塩浜出站' });
  // Place the manual unit on the planned track one dispatch cycle before commitment.
  const manual = state.consists[0];
  manual.chain = [{ edgeId: id('Y15'), dir: 1 }];
  manual.headS = 220;
  return { state, leaving, incoming, manual, notice, id, exit };
}

describe('shared dispatch on the built-in layouts', () => {
  it('keeps the remote exit free and extends a through movement within the braking window', () => {
    const s = load(yokkaichi);
    const entry = s.map.nodes.find((n) => n.name === '南四日市・龟山')!.id;
    const exit = s.map.nodes.find((n) => n.name === '名古屋上行')!.id;
    const sw = s.map.nodes.find((n) => n.name === 'SW9')!.id;
    const notice = scheduleExternalTrain(s, { kind: 'through_pass', entryPortalNodeId: entry,
      exitPortalNodeId: exit, delaySec: 0, isPassenger: true, label: '正线直通' });
    stepSimulation(s, 0.05);
    const train = s.consists.find((c) => c.id === notice.consistId)!;
    expect(s.dispatch!.intents[0].request.target.poolId).toBe('through');
    expect(s.dispatch!.intents[0].request.nextTarget?.poolId).toBe(portalPool(exit));
    expect(s.lockedRoutes).toHaveLength(0);
    run(s, 3);
    expect(s.lockedRoutes.length).toBeGreaterThan(0);
    expect(s.lockedRoutes.every((r) => !(sw in r.switchPositions))).toBe(true);
    expect(s.dispatch!.reservations[0].sections.some((v) => v.entryRoute?.nodeId === sw)).toBe(false);
    let extended = false;
    for (let i = 0; i < 400 && !train.dispatched; i++) {
      stepSimulation(s, 0.25);
      if (s.lockedRoutes.some((r) => sw in r.switchPositions)) extended = true;
      if (!train.dispatched) expect(Math.abs(train.speed)).toBeGreaterThan(1);
    }
    expect(extended).toBe(true);
    expect(notice.status).toBe('completed');
    expect(s.incidents).toEqual([]);
  });

  it('stops outside a newly full pool without acquiring even a partial lock and retries', () => {
    const s = load(oakridge);
    devUnlockAllTech(s);
    const order = s.contracts.find((o) => o.kind === 'inbound' && o.status === 'available')!;
    acceptContract(s, order.id);
    const n = s.externalTrains[0];
    Object.assign(n, { entryPortalNodeId: 'N_PORTAL_W', exitPortalNodeId: 'N_PORTAL_E', targetYardEdgeId: 'E_Y2_W' });
    expect(commandGrantExternalClearance(s, n.id).ok).toBe(true);
    const train = s.consists.find((c) => c.id === n.consistId)!;
    const blocker = devSpawnConsistOnEdge(s, 'E_Y2_W', 'shunter', 1)!;
    for (let i = 0; i < 80; i++) {
      stepSimulation(s, 0.25);
      expect(s.signals.SIG_M_W_IN.aspect).toBe('red');
      expect(s.dispatch!.reservations).toEqual([]);
      expect(s.lockedRoutes).toEqual([]);
      expect(Object.values(s.switches).some((sw) => sw.moving)).toBe(false);
    }
    expect(train.pbs?.reason).toBe('pool_full');
    expect(train.speed).toBe(0);
    expect(train.headS).toBeCloseTo(60, 0);
    devDeleteConsist(s, blocker.id);
    run(s, 120);
    expect(n.status).toBe('completed');
    expect(s.incidents).toHaveLength(0);
  });

  it('publishes and removes manual panel locks without a simulation tick', () => {
    const s = load(oakridge);
    devUnlockAllTech(s);
    const view = () => resourceView(getRailNetwork(s.map).graph, s.dispatch!);
    expect(view().berth('other', 'E_M_MID')).toHaveLength(0);
    const result = setInterlockedRoute(s, 'SIG_M_W_IN', 'E_M_MID');
    expect(result.ok).toBe(true);
    expect(view().berth('other', 'E_M_MID')[0].holder).toBe('route:' + result.route!.id);
    expect(cancelInterlockedRoute(s, result.route!.id)).toBe(true);
    expect(view().berth('other', 'E_M_MID')).toHaveLength(0);
  });

  it('compiles actual clearances, directions, roles, switch matrices and map invalidation', () => {
    const { map } = load(yokkaichi);
    const network = getRailNetwork(map);
    expect(getRailNetwork(map)).toBe(network);
    expect(map.edges.filter((e) => e.trackType === 'yard' && isDeadEndTrack(map, e.id))).toHaveLength(23);
    const foul = getFoulingTopology(map, getCompiledEdges(map));
    for (const e of map.edges) {
      const b = network.berths.get(e.id);
      if (e.passengerPlatform) expect(b?.roles).toContain('passenger_platform');
      if (e.platformCargoTypes) expect(b?.roles).toContain('industrial_spot');
      if (['SH1', 'M8', 'PT1-4', 'PT1-5'].includes(e.code)) {
        expect(b).toBeUndefined();
        expect(network.corridorByEdge.get(e.id)).toMatchObject({ capacity: 0, bidirectionalBottleneck: true });
      }
      if (e.code === 'M10-2') expect(network.segments.edges.get(e.id)?.direction).toBe(-1);
      if (e.code === 'M11-2') expect(network.segments.edges.get(e.id)?.direction).toBe(1);
      if (e.code === 'Y15') {
        const setback = [e.fromNodeId, e.toNodeId].reduce((sum, n) =>
          sum + getNodeEntryFoulingDistance(foul, e.id, n) + 1.8, 0);
        expect(b!.usableLengthM).toBeCloseTo(getCompiledEdges(map)[e.id].length - setback, 6);
      }
    }
    expect([...network.berths.values()].some((b) => b.roles.includes('passenger_platform'))).toBe(true);
    expect(rankAvailableYardEdges(load(yokkaichi)).every((id) => network.berths.get(id)?.poolId === 'receiving')).toBe(true);
    map.edges[0].maxSpeedKmh = 10;
    invalidateMapCaches(map);
    expect(getRailNetwork(map)).not.toBe(network);
    expect(getRailNetwork(map).segments.edges.get(map.edges[0].id)!.speedMps).toBeCloseTo(10 / 3.6);
    const pg = getRailNetwork(load(proving).map).segments;
    expect(pg.nodes.get('T07')!.routes).toHaveLength(3);
    expect(pg.nodes.get('T10')!.routes).toHaveLength(4);
    expect(pg.nodes.get('T13')!.routes!.every((r) => r.passive && r.conflictGroupIds?.includes('node/T13'))).toBe(true);
    expect(pg.edges.get('GA')?.conflictGroupIds).toEqual(pg.edges.get('GB')?.conflictGroupIds);
    expect(pg.edges.get('GA')?.conflictGroupIds).toHaveLength(1);
    const oak = getRailNetwork(load(oakridge).map);
    expect(oak.berths.get('E_HS1')?.roles).toContain('headshunt');
  });

  it('holds the opposing departure in place and replans an occupied SH1 arrival on the real layout', () => {
    const { state, leaving, incoming, manual, notice, exit } = opposing();
    run(state, 3);
    expect(leaving.headS).toBeCloseTo(90, 7);
    expect(leaving.pbs?.reason).toBe('yield_WaitForOpposingClear');
    expect(state.lockedRoutes.some((r) => r.consistId === leaving.id)).toBe(false);
    expect(state.dispatch!.reservations.some((r) => r.agentId === leaving.id)).toBe(false);
    expect(getEdgeCode(state.map, notice.targetYardEdgeId!)).toBe('Y33');
    expect(state.dispatch!.reservations[0].sections.map((p) => p.edgeId))
      .toEqual(state.lockedRoutes.find((r) => r.consistId === incoming.id)!.edgeIds);
    let departureReleased = false, checkedNext = false, checkedSingle = false;
    for (let i = 0; i < 1280 && (!leaving.dispatched || !incoming.dispatched); i++) {
      stepSimulation(state, 0.25);
      const grant = state.dispatch!.reservations.find((r) => r.agentId === incoming.id);
      if (grant && grant.berthId === notice.targetYardEdgeId) {
        expect(grant.nextTarget?.poolId).toBe(portalPool(exit));
        expect(grant.nextTarget?.minRequiredLengthM).toBe(incoming.vehicles[0].length);
        checkedNext = true;
      }
      if (incoming.externalMission!.phase === 'departing' && grant) {
        expect(incoming.vehicles).toHaveLength(1);
        checkedSingle = true;
      }
      if (leaving.speed !== 0) departureReleased = true;
      expect(state.activeDeadlocks).toEqual([]);
      expect(state.lockedRoutes.every((r) => !r.guardSignalId)).toBe(true);
    }
    expect({ departureReleased, checkedNext, checkedSingle }).toEqual({
      departureReleased: true, checkedNext: true, checkedSingle: true,
    });
    expect(leaving.dispatched && incoming.dispatched).toBe(true);
    expect(notice.status).toBe('completed');
    expect(manual.headS).toBe(220);
    expect(state.incidents).toEqual([]);
    expect(state.dispatch!.reservations).toEqual([]);
  }, 20000);

  it('selects only a safe authorized coupling end, carrying full departure length in nextTarget', () => {
    const s = load(oakridge);
    devUnlockAllTech(s);
    const cut = s.consists.find((c) => c.id === 'CUT_P3')!;
    cut.chain = [{ edgeId: 'E_Y2_W', dir: 1 }];
    cut.headS = 110;
    const order = s.contracts.find((o) => o.id === 'ord_starter_out')!;
    expect(callMainlinePickup(s, order.id).ok).toBe(true);
    const n = s.externalTrains[0];
    const check = pickupPrecheck(s, n);
    expect(check.ends!.east.reason).toContain('净空');
    expect(check.ends!.west.valid).toBe(true);
    Object.assign(cut.vehicles[1], { kind: 'tankcar', cargoType: 'fuel', cargoLoaded: true });
    const before = s.nextId;
    expect(commandGrantExternalClearance(s, n.id).ok).toBe(false);
    expect(s.nextId).toBe(before);
    expect(s.dispatch!.reservations).toHaveLength(0);
    Object.assign(cut.vehicles[1], { kind: 'flatcar', cargoType: 'container' });
    expect(commandGrantExternalClearance(s, n.id).ok).toBe(true);
    const loco = s.consists.find((c) => c.id === n.consistId)!;
    const req = s.dispatch!.intents.find((i) => i.request.agentId === loco.id)!.request;
    expect(req.target.contact).toMatchObject({ occupantId: cut.id, berthId: 'E_Y2_W', direction: 1 });
    expect(req.agentLengthM).toBe(loco.vehicles[0].length);
    expect(req.nextTarget?.minRequiredLengthM).toBe(computeConsistLength([...loco.vehicles, ...cut.vehicles]));
    expect(resourceView(getRailNetwork(s.map).graph, s.dispatch!).berth('other', 'E_Y2_W')).not.toHaveLength(0);
    run(s, 2);
    expect(s.dispatch!.reservations.some((r) => r.agentId === loco.id)).toBe(true);
    cancelTasks(s, loco.id);
    expect(s.dispatch!.reservations).toHaveLength(0);
    expect(s.lockedRoutes).toHaveLength(0);
  });

  it('restores simultaneous grants, old saves, F5/F8 snapshots and ten rewind steps', () => {
    const { state, incoming, leaving } = opposing();
    for (let t = 0; t < 100 && state.dispatch!.reservations.length < 2; t++) run(state, 1);
    expect(state.dispatch!.reservations).toHaveLength(2);
    expect(state.dispatch!.reservations.some((r) => r.clearedSections > 0)).toBe(true);
    expect(state.dispatch!.occupants.length).toBeGreaterThan(0);
    const json = serializeRuntimeSnapshot(state);
    const bytes = new TextEncoder().encode(json).length;
    expect(bytes).toBeLessThan(80000);
    expect(JSON.parse(json).map).toBeUndefined();
    const restored = restoreRuntimeSnapshot(json, state.map);
    const old = JSON.parse(exportSaveJson(state));
    delete old.dispatch;
    delete old.dispatchTick;
    delete old.deadlockClock;
    for (const c of old.consists) delete c.pbs;
    const legacy = importSaveJson(JSON.stringify(old));
    expect(legacy.dispatch!.reservations.map((r) => r.agentId).sort()).toEqual([incoming.id, leaving.id].sort());
    expect(legacy.dispatch!.unscheduled.length).toBeGreaterThan(0);
    const history = new RewindHistory();
    history.reset(state);
    for (let second = 1; second <= 150; second++) {
      run(state, 1);
      history.capture(state);
    }
    expect(history.count(state.simTimeSec)).toBe(10);
    const final = serializeRuntimeSnapshot(state);
    let rewind = state;
    for (let i = 0; i < 10; i++) rewind = history.rewind(rewind)!;
    expect(serializeRuntimeSnapshot(rewind)).toBe(json);
    run(rewind, 150);
    run(restored, 150);
    expect(serializeRuntimeSnapshot(rewind)).toBe(final);
    expect(serializeRuntimeSnapshot(restored)).toBe(final);
    run(legacy, 220);
    expect(legacy.dispatchedCount).toBe(2);
    const active = legacy.consists.filter((c) => c.externalMission && !c.dispatched);
    expect(active.map((c) => c.id)).not.toContain(incoming.id);
    expect(active.map((c) => c.id)).not.toContain(leaving.id);
    // The background service starts at 210 s and is still travelling.
    expect(active.map((c) => c.externalMission?.kind)).toEqual(['through_pass']);
    run(legacy, 80);
    expect(legacy.dispatchedCount).toBe(3);
    expect(legacy.incidents).toEqual([]);
    expect(legacy.consists.filter((c) => c.externalMission && !c.dispatched)).toHaveLength(0);
  }, 30000);
});
