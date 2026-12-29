import { describe, expect, it } from 'vitest';
import oakridge from '../public/maps/industrial_branch_yard.json';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import {
  acceptContract, callMainlinePickup, commandGrantExternalClearance, commandRerouteExternalTrain,
  computeAllGeometries, createSimulationState, devRefreshContracts, devUnlockAllTech, enqueueTask,
  getCompiledEdges, getFreightCarSpec, getSignalAspect, parseMapJson, pickupPrecheck, PICKUP_BUFFER_MESSAGE,
  planCoupleRoute, restoreRuntimeSnapshot, serializeRuntimeSnapshot, stepSimulation,
  validateHazmatFormation, type SimState, type Vehicle,
} from '../src/core';

function advance(state: SimState, seconds: number, stop?: () => boolean) {
  for (let i = 0; i < seconds * 20 && !stop?.(); i++) stepSimulation(state, 0.05);
}

function loadFuel(v: Vehicle) {
  v.kind = 'tankcar';
  v.cargoType = 'fuel';
  v.cargoLoaded = true;
}

function yard(jp = false) {
  const map = parseMapJson(JSON.stringify(oakridge));
  if (jp) map.signalSystem = 'JP';
  const state = createSimulationState(map);
  devUnlockAllTech(state);
  const cut = state.consists.find((c) => c.id === 'CUT_P3')!;
  cut.chain = [{ edgeId: 'E_Y2_W', dir: 1 }];
  cut.headS = 85;
  loadFuel(cut.vehicles[1]);
  const order = state.contracts.find((c) => c.id === 'ord_starter_out')!;
  expect(callMainlinePickup(state, order.id).ok).toBe(true);
  const notice = state.externalTrains[0];
  const release = () => {
    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(true);
    return state.consists.find((c) => c.id === notice.consistId)!;
  };
  return { state, cut, order, notice, release };
}

describe('mainline pickup safety', () => {
  it('picks up the generated JP oil order from Y15 without reversing in the Cosmo bottleneck', () => {
    const map = parseMapJson(JSON.stringify(yokkaichi));
    const state = createSimulationState(map);
    const fuelOrder = () => state.contracts.find((o) => o.cargoType === 'fuel' && o.kind === 'outbound');
    for (let i = 0; i < 20 && !fuelOrder(); i++) devRefreshContracts(state);
    const order = fuelOrder()!;
    expect(order.requiresHazmatBuffer).toBe(false);
    expect(order.carSpecs.every((s) => s.kind === 'tankcar')).toBe(true);
    const track = map.edges.find((e) => e.code === 'Y15')!;
    const approach = map.signals.find((s) => s.name === 'CS1-2 闭' && s.direction === -1)!;
    const vehicles = Array.from({ length: order.carCount }, (_, i) => ({
      ...getFreightCarSpec('JP', 'fuel'), id: `taki_${i}`, code: `タキ-${i}`,
      contractId: order.id, loadingProgress: 1, cargoLoaded: true, isLocomotive: false, flipped: false,
    }));
    state.consists.push({
      id: 'OIL', name: '石油専列', vehicles, chain: [{ edgeId: track.id, dir: 1 }],
      headS: getCompiledEdges(map)[track.id].length / 2 + 43, speed: 0,
      maxSpeedMps: 0, accelMps2: 0, decelMps2: 1, aiState: 'idle',
      activeRoute: null, tasks: [], derailed: false, reversingTimerSec: 0,
    });
    order.status = 'ready_for_pickup';
    order.vehicleIds = vehicles.map((v) => v.id);
    order.loadingProgress = 1;
    expect(callMainlinePickup(state, order.id).ok).toBe(true);
    const notice = state.externalTrains[0];
    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(true);
    const loco = state.consists.find((c) => c.id === notice.consistId)!;
    let sawProtectedApproach = false;
    for (let i = 0; i < 7000 && !loco.dispatched; i++) {
      stepSimulation(state, 0.1);
      if (!sawProtectedApproach && loco.chain[0].edgeId === approach.edgeId && loco.speed < 0 &&
          state.signals[approach.id].aspect === 'white') {
        const other = structuredClone(state);
        other.lockedRoutes.find((r) => r.consistId === loco.id)!.consistId = 'unrelated';
        expect(getSignalAspect(other, approach.id).aspect).toBe('red');
        expect(Math.abs(loco.speed) * 3.6).toBeLessThanOrEqual(35.01);
        sawProtectedApproach = true;
      }
    }
    expect(sawProtectedApproach).toBe(true);
    expect(loco.vehicles).toHaveLength(1 + order.carCount);
    expect(order.status).toBe('completed');
    expect(notice.status).toBe('completed');
    expect(state.incidents).toHaveLength(0);
  }, 20000);

  it.each(['inbound', 'outbound'] as const)('supplies a real CN buffer for %s fuel contracts', (kind) => {
    const state = createSimulationState(parseMapJson(JSON.stringify(oakridge)));
    devUnlockAllTech(state);
    const findFuel = () => state.contracts.find((c) => c.kind === kind && c.cargoType === 'fuel');
    for (let i = 0; i < 20 && !findFuel(); i++) devRefreshContracts(state);
    const order = findFuel()!;
    expect(order.requiresHazmatBuffer).toBe(true);
    expect(order.carSpecs[0].cargoType).not.toBe('fuel');
    expect(order.carCount).toBeLessThanOrEqual(state.industry.computedMaxCars);
    expect(acceptContract(state, order.id).ok).toBe(true);
    const t = state.externalTrains[0];
    expect(commandGrantExternalClearance(state, t.id).ok).toBe(true);
    const train = state.consists.find((c) => c.id === t.consistId)!;
    expect(train.vehicles).toHaveLength(order.carCount + 1);
    expect(train.vehicles[1]).toMatchObject({ isLocomotive: false, cargoType: 'none', cargoLoaded: false });
    expect(train.vehicles[2]).toMatchObject({ cargoType: 'fuel', cargoLoaded: kind === 'inbound' });
    expect(validateHazmatFormation(train.vehicles, 'CN').valid).toBe(true);
  });

  it('permits a JP Taki unit train to couple and depart, but protects mixed and non-JP trains', () => {
    const { state, cut, order, notice, release } = yard(true);
    for (const v of cut.vehicles) Object.assign(v, getFreightCarSpec('JP', 'fuel'), { cargoLoaded: true });
    expect(pickupPrecheck(state, notice).ends?.west.valid).toBe(true);
    const loco = release();
    const formation = [...loco.vehicles, ...cut.vehicles];
    expect(validateHazmatFormation(formation, 'JP').valid).toBe(true);
    expect(validateHazmatFormation(formation, 'US').valid).toBe(false);
    expect(validateHazmatFormation([...formation, { ...cut.vehicles[0], kind: 'boxcar', cargoType: 'general' }], 'JP').valid).toBe(false);
    advance(state, 200, () => loco.dispatched === true);
    expect(state.incidents).toHaveLength(0);
    expect(order.status).toBe('completed');
    expect(notice.status).toBe('completed');
  });

  it.each([false, true])('rejects the west end and hauls east after reversing on the mainline (busy=%s)', (busy) => {
    const { state, cut, notice, order, release } = yard();
    state.consists.push({
      ...cut, id: 'R1', vehicles: [{ ...cut.vehicles[0], id: 'R1-V', contractId: undefined }],
      chain: [{ edgeId: 'E_R1_MID', dir: 1 }], headS: 60,
    });
    const check = pickupPrecheck(state, notice);
    expect(check.ends?.west.reason).toContain('隔离车');
    expect(check.ends?.east.valid).toBe(true);
    expect(commandRerouteExternalTrain(state, notice.id, { preferredCoupleEnd: 'west' }).ok).toBe(false);
    if (busy) {
      state.consists.push({
        ...cut, id: 'MAIN', vehicles: [{ ...cut.vehicles[0], id: 'MAIN-V', contractId: undefined }],
        chain: [{ edgeId: 'E_M_MID', dir: 1 }], headS: 140,
      });
    }
    const loco = release();
    expect(planCoupleRoute(state.map, getCompiledEdges(state.map), loco, cut, 'west')).toBeNull();
    if (busy) {
      advance(state, 50);
      expect(loco.aiState).toBe('waiting_signal');
      expect(loco.headS).toBeLessThan(state.map.signals.find((s) => s.id === 'SIG_M_W_IN')!.s);
      expect(loco.tasks[0]).toMatchObject({ pickupEnd: 'east' });
      state.consists.find((c) => c.id === 'MAIN')!.dispatched = true;
      advance(state, 3);
    }
    expect(loco.activeRoute?.legs[0].steps.map((s) => s.edgeId)).toContain('E_M_MID');
    expect(loco.activeRoute?.legs.at(-1)?.steps.at(-1)?.dir).toBe(-1);
    advance(state, 180, () => loco.dispatched === true);
    expect(loco.vehicles.map((v) => v.cargoType)).toEqual(['none', 'container', 'fuel']);
    expect(order.status).toBe('completed');
    expect(notice.status).toBe('completed');
    expect(state.incidents).toHaveLength(0);
  });

  it('prefers the exit-facing east end even though both ends are safe and the west end is nearer', () => {
    const { state, cut, release } = yard();
    Object.assign(cut.vehicles[1], { kind: 'flatcar', cargoType: 'container' });
    const loco = release();
    expect(loco.tasks[0]).toMatchObject({ pickupEnd: 'east' });
    expect(loco.activeRoute?.switchbackCount).toBeGreaterThan(0);
    expect(pickupPrecheck(state, state.externalTrains[0]).ends?.west.valid).toBe(true);
  });

  it('blocks tank-box-tank in both the precheck and the clearance command, but allows yard shunting', () => {
    const { state, cut, notice } = yard();
    cut.vehicles.unshift({ ...cut.vehicles[1], id: 'EXTRA' });
    Object.assign(cut.vehicles[1], { kind: 'boxcar', cargoType: 'general' });
    expect(pickupPrecheck(state, notice).reason).toBe(PICKUP_BUFFER_MESSAGE);
    expect(commandGrantExternalClearance(state, notice.id)).toEqual({ ok: false, reason: PICKUP_BUFFER_MESSAGE });
    expect(notice.status).toBe('awaiting_clearance');
    expect(notice.consistId).toBeUndefined();
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    shunter.chain = [{ edgeId: 'E_Y2_W', dir: -1 }];
    shunter.headS = 118;
    expect(planCoupleRoute(state.map, getCompiledEdges(state.map), shunter, cut)).not.toBeNull();
    enqueueTask(state, shunter.id, { type: 'couple', targetConsistId: cut.id, label: '重编' });
    advance(state, 30);
    expect(shunter.vehicles).toHaveLength(4);
    expect(state.incidents).toHaveLength(0);
    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(false);
  });

  it('stops 12 m from the new tank, releases locks and resumes after reassembly under a new ID', () => {
    const { state, cut, notice, release } = yard();
    const loco = release();
    const gap = () => {
      const geo = computeAllGeometries(state)[loco.id];
      return geo.tailEdgeId === 'E_Y2_W' ? geo.tailS - cut.headS : Infinity;
    };
    advance(state, 130, () => gap() <= 15.1);
    expect(gap()).toBeGreaterThan(14.9);
    expect(gap()).toBeLessThanOrEqual(15.1);
    expect(Math.abs(loco.speed)).toBeLessThanOrEqual(1.81);
    loadFuel(cut.vehicles[0]);
    advance(state, 10);
    expect(gap()).toBeCloseTo(12, 0);
    expect(loco.speed).toBe(0);
    expect(loco.waitReason).toBe('待垫隔离车');
    expect(loco.vehicles).toHaveLength(1);
    expect(state.consists).toContain(cut);
    expect(state.lockedRoutes.some((r) => r.consistId === loco.id)).toBe(false);
    const saved = restoreRuntimeSnapshot(serializeRuntimeSnapshot(state), state.map);
    const edited = saved.consists.find((c) => c.id === cut.id)!;
    edited.id = 'REBUILT';
    edited.vehicles.unshift({
      ...edited.vehicles[0], id: 'B', code: 'B', kind: 'boxcar', cargoType: 'none',
      cargoLoaded: false, contractId: undefined,
    });
    const resumed = saved.consists.find((c) => c.id === loco.id)!;
    advance(saved, 150, () => resumed.dispatched === true);
    expect(resumed.vehicles[1].id).toBe('B');
    expect(saved.externalTrains.find((t) => t.id === notice.id)?.status).toBe('completed');
    expect(saved.incidents).toHaveLength(0);
  });
});
