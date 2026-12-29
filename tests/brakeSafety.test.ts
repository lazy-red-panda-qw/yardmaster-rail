import { describe, expect, it } from 'vitest';
import oakridge from '../public/maps/industrial_branch_yard.json';
import proving from '../public/maps/trackwork_proving_ground.json';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import {
  RewindHistory, callMainlinePickup, chargeDuration, commandGrantExternalClearance, commandThrowSwitch,
  commandUncoupleInPlace, commandWreckCrane, computeAllGeometries, computeConsistLength, computeConsistPhysics,
  createSimulationState, devSpawnConsistOnEdge, devUnlockAllTech, dragForce, enqueueTask,
  exportSaveJson, freightPressure, getCompiledEdges, getFoulingTopology, getNodeEntryFoulingDistance,
  getRailNetwork, importSaveJson, isRollingAway, parseMapJson, receivingPool, requestUncouple,
  restoreRuntimeSnapshot, scheduleExternalTrain, serializeRuntimeSnapshot, setInterlockedRouteForConsist,
  setManualThrottle, setSecurement, stepSimulation, upcomingTrips, type SimState,
} from '../src/core';

const fresh = (data: unknown = proving) => createSimulationState(parseMapJson(JSON.stringify(data)));
function run(s: SimState, seconds: number, stop?: () => boolean) {
  for (let i = 0; i < Math.round(seconds * 20) && !stop?.(); i++) stepSimulation(s, 0.05);
}
function rig() {
  const s = fresh();
  const loco = s.consists.find((c) => c.id === 'T18')!;
  const cut = devSpawnConsistOnEdge(s, 'TEST', 'boxcar', 1, 100)!;
  function couple() {
    enqueueTask(s, loco.id, { type: 'couple', targetConsistId: cut.id, label: '连挂' });
    run(s, 40, () => !!loco.charging);
    expect(loco.vehicles).toHaveLength(2);
  }
  return { s, loco, cut, couple };
}

describe('brake preparation, securement and rolling resistance', () => {
  it('keeps PBS, ARS and manual route setting out until mainline preparation finishes', () => {
    const s = fresh(oakridge);
    devUnlockAllTech(s);
    const cut = s.consists.find((c) => c.id === 'CUT_P3')!;
    cut.chain = [{ edgeId: 'E_Y2_W', dir: 1 }];
    cut.headS = 85;
    expect(callMainlinePickup(s, 'ord_starter_out').ok).toBe(true);
    const n = s.externalTrains[0];
    expect(commandGrantExternalClearance(s, n.id).ok).toBe(true);
    const l = s.consists.find((c) => c.id === n.consistId)!;
    run(s, 250, () => !!l.charging);
    expect(l.brakePrepState).toBe('charging');
    expect(l.pipePressureKpa).toBeLessThan(500);
    expect(l.securementState).toBe('chocked');
    expect(setInterlockedRouteForConsist(s, l.id).ok).toBe(false);
    let samples = 0;
    while (l.charging && samples++ < 700) {
      expect(l.speed).toBe(0);
      expect(s.dispatch!.reservations.some((r) => r.agentId === l.id)).toBe(false);
      expect(s.lockedRoutes.some((r) => r.consistId === l.id)).toBe(false);
      expect(s.dispatch!.intents.some((i) => i.request.agentId === l.id)).toBe(false);
      stepSimulation(s, 0.05);
    }
    expect(samples).toBeGreaterThan(200);
    expect(l.brakePrepState).toBe('ready');
    expect(l.pipePressureKpa).toBe(500);
    expect(l.securementState).toBeUndefined();
    run(s, 100, () => l.pbs?.stage === 'locked');
    expect(l.pbs?.stage).toBe('locked');
    run(s, 100);
    expect(n.status).toBe('completed');
    expect(s.incidents).toEqual([]);
    expect(chargeDuration(6, false, 2600)).toBeCloseTo(chargeDuration(6, false, 1000) / 1.25);
    expect(chargeDuration(40, true, 1000)).toBe(32);
    expect(chargeDuration(40, false, 1000)).toBe(18);
  });

  it('times the operating request, preserves the exact split point and can detach on air', () => {
    const { s, loco, couple } = rig();
    couple();
    run(s, 7);
    expect(requestUncouple(s, loco.id, 0, true).ok).toBe(true);
    expect(setManualThrottle(loco, 100)).toBe(false);
    run(s, 2.95);
    expect(loco.vehicles).toHaveLength(2);
    const before = computeAllGeometries(s)[loco.id].vehiclePoses[0];
    stepSimulation(s, 0.05);
    const dropped = s.consists.at(-1)!;
    expect(loco.vehicles).toHaveLength(1);
    expect(dropped.securementState).toBe('air_holding');
    expect(computeAllGeometries(s)[dropped.id].vehiclePoses[0].x).toBeCloseTo(before.x, 4);
    run(s, 30);
    expect(dropped.speed).toBe(0);
    expect(setSecurement(s, dropped, 'chock')).toBe(true);
    run(s, 15);
    expect(dropped.speed).toBe(0);
  });

  it('keeps the motion-preserving instantaneous cut confined to the explicit kick option', () => {
    const { s, loco, couple } = rig();
    couple();
    run(s, 7);
    loco.speed = 0.6;
    expect(commandUncoupleInPlace(s, loco.id, 0).ok).toBe(false);
    expect(commandUncoupleInPlace(s, loco.id, 0, true).ok).toBe(true);
    expect(s.consists.at(-1)).toMatchObject({ speed: 0.6, securementState: 'unsecured' });
  });

  it('holds indefinitely with shoes and coasts after 35 seconds of residual air into the T18 derailer', () => {
    const { s, cut } = rig();
    run(s, 50);
    expect(cut.headS).toBe(100);
    expect(setSecurement(s, cut, 'remove')).toBe(true);
    run(s, 35);
    expect(cut.headS).toBe(100);
    expect(cut.securementState).toBe('unsecured');
    run(s, 10);
    expect(isRollingAway(cut)).toBe(true);
    expect(setSecurement(s, cut, 'chock')).toBe(false);
    run(s, 70);
    expect(cut.headS).toBeCloseTo(170, 6);
    expect(cut.derailed).toBe(true);
    expect(cut.speed).toBe(0);
    expect(s.incidents).toHaveLength(1);
    expect(s.economy!.totals.derailerRecoveryCost).toBe(s.incidents[0].recoveryFee);
    expect(s.economy!.totals.recoveryCost).toBe(0);
    expect(commandWreckCrane(s, s.incidents[0].id)).toBe(true);
    expect(cut.securementState).toBe('chocked');
  });

  it('rolls in the negative direction but stops inside the protected PT1-1 fouling limit', () => {
    const s = fresh(jr);
    const edge = s.map.edges.find((e) => e.code === 'PT1-1')!;
    const c = devSpawnConsistOnEdge(s, edge.id, 'boxcar', 1, 155)!;
    setSecurement(s, c, 'remove');
    setSecurement(s, c, 'vent');
    run(s, 170, () => c.derailed);
    expect(c.derailed).toBe(true);
    const limit = getNodeEntryFoulingDistance(getFoulingTopology(s.map, getCompiledEdges(s.map)), edge.id, edge.fromNodeId);
    expect(c.headS - computeConsistLength(c.vehicles)).toBeCloseTo(limit + 4, 4);
    expect(s.incidents[0].type).toBe('derailer');
  });

  it('returns a white exit signal to red when the runaway crosses it in stage 1', () => {
    const s = fresh(oakridge);
    s.interlockingMode = 'stage1_track_circuit';
    const c = devSpawnConsistOnEdge(s, 'E_P1', 'boxcar', 1, 78)!;
    commandThrowSwitch(s, 'SW_IND_ROOT');
    run(s, 4);
    const sig = s.signals.SIG_P1_OUT;
    sig.commandedOpen = true;
    setSecurement(s, c, 'remove');
    setSecurement(s, c, 'vent');
    run(s, 2);
    expect(sig.aspect).toBe('white');
    run(s, 58);
    expect(c.speed).toBeLessThan(-0.2);
    expect(sig.aspect).toBe('red');
    expect(s.dispatch!.unscheduled.find((o) => o.agentId === c.id)?.intervals?.[0]?.sMin).toBeLessThan(23);
  });

  it('stays on a 1‰ track without air, and catches a slowly moving cut on T18', () => {
    const data = structuredClone(proving);
    Object.assign(data.edges.find((e) => e.id === 'TEST')!, { gradePermille: 1 });
    const s = fresh(data);
    const flat = devSpawnConsistOnEdge(s, 'TEST', 'boxcar', 1, 100)!;
    setSecurement(s, flat, 'remove');
    run(s, 80);
    expect(flat).toMatchObject({ headS: 100, speed: 0, securementState: 'unsecured' });
    const r = rig();
    setSecurement(r.s, r.cut, 'remove');
    setSecurement(r.s, r.cut, 'vent');
    run(r.s, 8);
    expect(isRollingAway(r.cut)).toBe(true);
    r.couple();
    expect(r.loco.headS).toBeGreaterThan(110);
    expect(r.loco.speed).toBe(0);
    expect(r.s.incidents).toEqual([]);
  });

  it('transfers a slow axial nudge to an unbraked cut without treating it as a coupling', () => {
    const s = fresh();
    const a = devSpawnConsistOnEdge(s, 'TEST', 'boxcar', 1, 325)!;
    const b = devSpawnConsistOnEdge(s, 'TEST', 'boxcar', 1, 341)!;
    for (const c of [a, b]) {
      setSecurement(s, c, 'remove');
      setSecurement(s, c, 'vent');
    }
    a.speed = 0.85;
    run(s, 5);
    expect(b.speed).toBeGreaterThan(0.2);
    expect(b.speed).toBeLessThan(0.85);
    expect(b.headS).toBeGreaterThan(341);
    expect(a.vehicles).toHaveLength(1);
    expect(s.incidents).toEqual([]);
  });

  it('resumes mid-charge, then completes one ordinary chocked split after restoring mid-cut', () => {
    const { s, loco, couple } = rig();
    couple();
    run(s, 2);
    const live = restoreRuntimeSnapshot(serializeRuntimeSnapshot(s), s.map);
    const train = live.consists.find((c) => c.id === loco.id)!;
    expect(train.pipePressureKpa).toBe(loco.pipePressureKpa);
    run(live, 4);
    expect(train.brakePrepState).toBe('ready');
    expect(requestUncouple(live, train.id, 0).ok).toBe(true);
    run(live, 1);
    const resume = restoreRuntimeSnapshot(serializeRuntimeSnapshot(live), s.map);
    run(resume, 2);
    run(live, 2);
    expect(serializeRuntimeSnapshot(resume)).toBe(serializeRuntimeSnapshot(live));
    expect(resume.consists.at(-1)?.securementState).toBe('chocked');
  });

  it('hits the hydraulic stop above its impact threshold', () => {
    const s = fresh();
    const c = devSpawnConsistOnEdge(s, 'TEST', 'boxcar', 1, 480)!;
    setSecurement(s, c, 'remove');
    setSecurement(s, c, 'vent');
    c.speed = 2.5;
    run(s, 15);
    expect(s.incidents[0].type).toBe('buffer_strike');
    expect(c.headS).toBeCloseTo(getCompiledEdges(s.map).TEST.length - 2.5);
  });

  it.each(['air', 'chocks'] as const)('charges %s damage by actual work and brakes on demand', (mode) => {
    const { s, loco, couple } = rig();
    couple();
    const start = loco.headS;
    enqueueTask(s, loco.id, { type: 'move', targetEdgeId: 'TEST', targetS: 150, label: '牵引' });
    run(s, 1);
    expect(loco.headS).toBe(start);
    expect(loco.pbs).toBeUndefined();
    if (mode === 'air') expect(setSecurement(s, loco, 'remove')).toBe(true);
    else expect(setSecurement(s, loco, 'retain')).toBe(true);
    expect(setManualThrottle(loco, 100)).toBe(true);
    const p = computeConsistPhysics(loco.vehicles, s.map.signalSystem);
    let work = 0;
    for (let i = 0; i < 40; i++) {
      const at = loco.headS;
      stepSimulation(s, 0.05);
      work += (loco.headS - at) * dragForce(loco, p);
    }
    expect(loco.speed).toBeGreaterThan(0);
    expect(loco.speed).toBeLessThan(mode === 'air' ? 1.4 : 0.3);
    expect(loco.dragWarning).toBe(mode);
    expect(setSecurement(s, loco, 'remove')).toBe(false);
    expect(s.economy!.totals.wheelWearCost).toBeCloseTo(work * 0.24, 5);
    setManualThrottle(loco, 0);
    run(s, 5);
    expect(loco.speed).toBe(0);
    if (mode === 'chocks') expect(loco.securementState).toBe('chocked');
  });

  it('hydrates legacy cuts, then replays the leak, rollaway, interception and accounts for 150 seconds', () => {
    const { s, cut } = rig();
    const old = JSON.parse(exportSaveJson(s));
    for (const c of old.consists) {
      delete c.securementState;
      delete c.pipePressureKpa;
      delete c.brakePrepState;
    }
    delete old.economy.totals.wheelWearCost;
    const migrated = importSaveJson(JSON.stringify(old));
    const c = migrated.consists.find((v) => v.id === cut.id)!;
    expect(migrated.consists[0]).toMatchObject({ pipePressureKpa: 500, brakePrepState: 'ready' });
    expect(c.securementState).toBe('chocked');
    run(migrated, 10);
    expect(c.headS).toBe(100);
    setSecurement(migrated, c, 'remove');
    const history = new RewindHistory();
    history.reset(migrated);
    const original = serializeRuntimeSnapshot(migrated);
    for (let i = 0; i < 150; i++) { run(migrated, 1); history.capture(migrated); }
    let copy = migrated;
    for (let i = 0; i < 10; i++) copy = history.rewind(copy)!;
    expect(serializeRuntimeSnapshot(copy)).toBe(original);
    for (const replay of [copy, restoreRuntimeSnapshot(original, migrated.map)]) {
      run(replay, 150);
      expect(serializeRuntimeSnapshot(replay)).toBe(serializeRuntimeSnapshot(migrated));
    }
  }, 30000);
});

describe('background freight metering', () => {
  it('defers automatic freight, preserves the passenger clock and does not throttle explicit requests', () => {
    const s = fresh(jr);
    const preview = upcomingTrips(s);
    s.simTimeSec = 209;
    for (let i = 0; i < 3; i++) scheduleExternalTrain(s, {
      label: '待放行货车', kind: 'inbound_dropoff', requireManualClearance: true,
    });
    expect(freightPressure(s)).toContain('3');
    run(s, 155);
    expect(s.serviceClock?.deferredFreight?.count).toBe(1);
    expect(s.externalTrains.find((n) => n.isPassenger)?.trip).toEqual(preview[1]);
    const extra = scheduleExternalTrain(s, { label: '显式车次', kind: 'through_pass', delaySec: 0 });
    expect(s.externalTrains).toContain(extra);
    const open = fresh(jr);
    open.simTimeSec = 209;
    const pool = getRailNetwork(open.map).pools.get(receivingPool)!;
    const cuts = pool.berths.map((b) => devSpawnConsistOnEdge(open, b.edgeId, 'boxcar', 1)!);
    expect(freightPressure(open)).toContain('到发');
    run(open, 2);
    expect(open.serviceClock?.deferredFreight?.count).toBe(1);
    for (const cut of cuts) cut.dispatched = true;
    run(open, 31);
    expect(open.serviceClock?.deferredFreight).toBeUndefined();
    expect(open.externalTrains[0].trip?.tripId).toBe(preview[0].tripId);
  });
});
