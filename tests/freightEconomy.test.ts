import { describe, expect, it } from 'vitest';
import oakridge from '../public/maps/industrial_branch_yard.json';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import {
  abandonContract, acceptContract, accrueDwell, accrueRent, accrueTraction, callMainlinePickup,
  chargeImpact, closureSpeed, commandGrantExternalClearance, commandRerouteExternalTrain, commandUncoupleInPlace, computeAllGeometries,
  computeConsistLength, computeConsistPhysics, computeTractionAccelMps2, createSimulationState, dailyRent, devRefreshContracts,
  devUnlockAllTech, enqueueTask, exportSaveJson, freightLength, getEconomy, getRailNetwork, getSpottingZones,
  importSaveJson, maxReceivingLength, parseMapJson, pbsLookaheadM, purchaseShunter, rateShippers,
  restoreRuntimeSnapshot, serializeRuntimeSnapshot, setFreightLoad, settleContractOnDeparture,
  stepContracts, stepSimulation, type Consist, type FreightContract, type SimState,
} from '../src/core';

function fresh(data: unknown = yokkaichi) {
  const s = createSimulationState(parseMapJson(JSON.stringify(data)));
  s.nextThroughTrainSec = 100000;
  return s;
}

function advance(s: SimState, seconds: number, done?: () => boolean) {
  for (let i = 0; i < seconds * 4 && !done?.(); i++) stepSimulation(s, 0.25);
}

function deliver(s: SimState, o: FreightContract) {
  expect(acceptContract(s, o.id).ok).toBe(true);
  const notice = s.externalTrains.at(-1)!;
  expect(commandGrantExternalClearance(s, notice.id).ok).toBe(true);
  expect(o.handshakeSec).toBe(s.simTimeSec);
  advance(s, 750, () => notice.status === 'completed');
  expect(notice.status).toBe('completed');
  const cut = s.consists.find((c) => c.vehicles.some((v) => v.contractId === o.id))!;
  expect(cut.vehicles.length).toBe(o.carCount);
  return cut;
}

function collect(s: SimState, o: FreightContract) {
  const funds = s.funds;
  expect(o.status).toBe('ready_for_pickup');
  expect(callMainlinePickup(s, o.id).ok).toBe(true);
  const pickup = s.externalTrains.at(-1)!;
  expect(pickup.kind).toBe('outbound_pickup');
  if (o.flow === 'transit_reblock') {
    expect(commandRerouteExternalTrain(s, pickup.id, { exitPortalNodeId: o.originPortalNodeId }).ok).toBe(false);
    expect(pickup.exitPortalNodeId).toBe(o.exitPortalNodeId);
  }
  expect(commandGrantExternalClearance(s, pickup.id).ok).toBe(true);
  advance(s, 950, () => pickup.status === 'completed');
  expect(pickup.status).toBe('completed');
  expect(s.incidents).toHaveLength(0);
  expect(o.status).toBe('completed');
  expect(s.funds).toBeGreaterThan(funds);
  expect(getEconomy(s).totals.freightRevenue).toBe(o.baseReward);
  expect(settleContractOnDeparture(s, o.id)).toBe(0);
}

describe('physical freight cycles', () => {
  it('issues one pickup and settles both complete same-exit groups only once', () => {
    const s = fresh(oakridge);
    devUnlockAllTech(s);
    const cut = s.consists.find((c) => c.id === 'CUT_P3')!;
    const first = s.contracts.find((o) => o.id === 'ord_starter_out')!;
    const second: FreightContract = { ...first, id: 'extra', code: 'extra', carCount: 1,
      vehicleIds: [cut.vehicles[1].id], flow: 'transit_reblock', exitPortalNodeId: 'N_PORTAL_W' };
    first.vehicleIds = [cut.vehicles[0].id];
    first.carCount = 1;
    cut.vehicles[1].contractId = second.id;
    s.contracts.push(second);
    cut.chain = [{ edgeId: 'E_Y2_W', dir: 1 }];
    cut.headS = 85;
    expect(callMainlinePickup(s, first.id).ok).toBe(false);
    second.exitPortalNodeId = first.exitPortalNodeId;
    expect(callMainlinePickup(s, first.id).ok).toBe(true);
    expect(callMainlinePickup(s, second.id).ok).toBe(false);
    const notice = s.externalTrains[0];
    expect(notice.pickupOrderIds).toEqual([first.id, second.id]);
    expect(commandGrantExternalClearance(s, notice.id).ok).toBe(true);
    advance(s, 300, () => notice.status === 'completed');
    expect([first.status, second.status]).toEqual(['completed', 'completed']);
    expect(getEconomy(s).totals.freightRevenue).toBe(first.baseReward + second.baseReward);
    expect(s.incidents).toHaveLength(0);
  }, 15000);

  it('uses real commands for the full refinery transfer, switching mass and braking at the rack', () => {
    const s = fresh();
    const o = s.contracts.find((c) => c.cargoType === 'fuel' && c.kind === 'outbound')!;
    const cut = deliver(s, o);
    const power = s.consists.find((c) => c.id === 'SHUNTER_DE10_2')!;
    const move = (targetEdgeId: string, targetS: number) => {
      enqueueTask(s, power.id, { type: 'move', targetEdgeId, targetS, label: '试验取送' });
      advance(s, 400, () => !power.tasks.length);
      expect(power.tasks).toHaveLength(0);
      expect(power.chain[0].edgeId).toBe(targetEdgeId);
    };
    enqueueTask(s, power.id, { type: 'couple', targetConsistId: cut.id, preferredEnd: 'east', label: '取空罐车' });
    advance(s, 300, () => !power.tasks.length);
    expect(power.vehicles).toHaveLength(1 + o.carCount);
    const empty = computeConsistPhysics(power.vehicles, 'JP');
    const horizon = pbsLookaheadM({ ...power, speed: 15, decelMps2: empty.serviceDecelMps2 });
    expect(power.vehicles[1]).toMatchObject({ loadState: 'empty', massTons: 16.9, cargoMassTons: 0 });
    move(o.targetPlatformEdgeId, 163);
    advance(s, 80, () => o.status === 'ready_for_pickup');
    const loaded = computeConsistPhysics(power.vehicles, 'JP');
    expect(power.vehicles[1]).toMatchObject({ loadState: 'loaded', massTons: 61.9, cargoMassTons: 45 });
    expect(loaded.totalMassTons - empty.totalMassTons).toBeCloseTo(45 * o.carCount);
    expect(computeTractionAccelMps2(loaded, 5)).toBeLessThan(computeTractionAccelMps2(empty, 5) * 0.8);
    expect(loaded.serviceDecelMps2).toBeLessThan(empty.serviceDecelMps2 * 0.9);
    expect(pbsLookaheadM({ ...power, speed: 15 })).toBeGreaterThan(horizon);
    move('E_37', 154);
    expect(commandUncoupleInPlace(s, power.id, 0).ok).toBe(true);
    move('E_100', 95);
    collect(s, o);
    expect(s.economy!.totals.surcharge).toBeGreaterThan(0);
    expect(s.economy!.totals.onTimeBonus).toBe(o.onTimeBonus);
    expect(s.economy!.totals.impactDamageCost).toBe(0);
    expect(s.economy!.fuelCost).toBeGreaterThan(0);
    expect(s.economy!.shippers.find((x) => x.id === 'コスモ石油')!.reputation).toBe(66);
  }, 30000);

  it.each(['cement', 'mixed_manifest', 'transit_reblock'])('dispatches %s through a distinct pickup train', (kind) => {
    const s = fresh();
    const o = s.contracts.find((v) => kind === 'cement' ? v.cargoType === 'cement' : v.flow === kind)!;
    const cut = deliver(s, o);
    const before = s.industry.shippedUnits + s.industry.deliveredUnits;
    if (kind === 'transit_reblock') {
      expect(o.originPortalNodeId).not.toBe(o.exitPortalNodeId);
      expect(o.carSpecs.every((v) => !v.targetPlatformEdgeId && v.service === 'transfer')).toBe(true);
      expect(o.status).toBe('ready_for_pickup');
    } else {
      // Fixture represents the operator sorting cuts onto different plant tracks.
      const tracks = [...new Set(cut.vehicles.map((v) => v.targetPlatformEdgeId!))];
      expect(tracks.length).toBe(kind === 'cement' ? 1 : 2);
      const parts = tracks.map((id) => ({
        ...cut, id: 'part-' + id, vehicles: cut.vehicles.filter((v) => v.targetPlatformEdgeId === id),
        chain: [{ edgeId: id, dir: 1 as const }], headS: getSpottingZones(s.map).get(id)!.spotMaxS - 3,
      }));
      s.consists = s.consists.filter((c) => c !== cut).concat(parts);
      if (kind === 'cement') {
        expect(cut.vehicles[0]).toMatchObject({ modelId: 'TAKI_1300', loadState: 'loaded', cargoMassTons: 39 });
        advance(s, o.serviceDurationPerCarSec + 1);
        expect(cut.vehicles.some((v) => v.loadState === 'empty')).toBe(true);
        expect(cut.vehicles.some((v) => v.loadState === 'loaded')).toBe(true);
      }
      advance(s, 165, () => o.status === 'ready_for_pickup');
      expect(callMainlinePickup(s, o.id).ok).toBe(false);
      for (const v of cut.vehicles) {
        expect(v.loadState).toBe(v.service === 'load' ? 'loaded' : 'empty');
        if (v.service === 'unload') expect(v.massTons).toBe(v.tareMassTons);
      }
      expect(s.industry.shippedUnits + s.industry.deliveredUnits).toBeGreaterThan(before);
      s.consists = s.consists.filter((c) => !c.id.startsWith('part-'));
      s.consists.push(cut);
    }
    cut.chain = [{ edgeId: 'E_37', dir: 1 }];
    cut.headS = 242;
    collect(s, o);
    if (kind === 'transit_reblock') expect(s.industry.shippedUnits + s.industry.deliveredUnits).toBe(before);
  }, 30000);
});

describe('spotting, accounts and customer development', () => {
  it('admits each Tier 3 formation through the live gate on both maps', () => {
    for (const data of [oakridge, yokkaichi]) {
      const s = fresh(data);
      devUnlockAllTech(s);
      for (const o of s.economy!.shippers) { o.tier = 3; o.reputation = 100; }
      devRefreshContracts(s);
      const json = serializeRuntimeSnapshot(s);
      for (const order of s.contracts.filter((o) => o.status === 'available')) {
        const test = restoreRuntimeSnapshot(json, s.map);
        expect(acceptContract(test, order.id).ok).toBe(true);
        const notice = test.externalTrains.at(-1)!;
        expect(commandGrantExternalClearance(test, notice.id).ok, order.title).toBe(true);
        const train = test.consists.find((c) => c.id === notice.consistId)!;
        const actual = computeConsistLength(train.vehicles);
        expect(actual).toBeCloseTo(freightLength(s.map, order.carSpecs));
        expect(actual).toBeLessThanOrEqual(getRailNetwork(s.map).berths.get(notice.targetYardEdgeId!)!.usableLengthM);
      }
    }
  });
  it('checks the whole car, speed, track, pause/resume and parallel capacity independently', () => {
    const s = fresh(oakridge);
    const cut = s.consists.find((c) => c.id === 'TRAIN_402')!;
    const zone = getSpottingZones(s.map).get('E_P1')!;
    cut.chain = [{ edgeId: zone.edgeId, dir: 1 }];
    const [a, b] = cut.vehicles;
    const tick = () => stepContracts(s, 1, computeAllGeometries(s));
    cut.headS = zone.spotMinS + a.length - 0.1;
    tick();
    expect(a.loadingProgress).toBe(0);
    cut.headS += 1;
    cut.speed = 0.051;
    tick();
    expect(a.loadingProgress).toBe(0);
    cut.speed = 0.05;
    tick();
    expect(a.loadingProgress).toBeGreaterThan(0);
    expect(b.loadingProgress).toBe(0);
    const prior = a.loadingProgress;
    cut.headS = zone.spotMaxS + 1;
    tick();
    expect(a.loadingProgress).toBe(prior);
    expect(b.loadingProgress).toBeGreaterThan(0);
    expect(cut.vehicles[2].loadingProgress).toBe(0);
    cut.headS = 100;
    tick();
    expect(a.loadingProgress).toBeGreaterThan(prior!);
  });

  it('charges only the car-hours beyond the free interval, with no double settlement', () => {
    const s = fresh(oakridge), o = s.contracts[0];
    const before = s.funds;
    s.simTimeSec = o.handshakeSec! + o.freeTimeSec!;
    accrueDwell(s, o, 1, 4);
    expect(o.demurrageCost).toBe(0);
    s.simTimeSec += 0.5;
    accrueDwell(s, o, 1, 4);
    expect(o.demurrageCost).toBeCloseTo(0.2);
    s.simTimeSec += 3599.5;
    accrueDwell(s, o, 3599.5, 4);
    expect(o.demurrageCost).toBeCloseTo(1440);
    expect(s.funds).toBeCloseTo(before - 1440);
    expect(s.economy!.totals.demurrageCost).toBeCloseTo(1440);
    expect(o.severeLate).toBe(true);
    expect(s.economy!.shippers[0].reputation).toBe(48);
  });

  it('prices closing speed, load, commodity and real physical contact independently', () => {
    const s = fresh(oakridge);
    const [a, b] = s.consists;
    a.speed = 2;
    b.speed = 0.7;
    expect(closureSpeed(a, b, 'AB')).toBeCloseTo(1.3);
    expect(closureSpeed(a, b, 'AA')).toBeCloseTo(2.7);
    expect(chargeImpact(s, a, b, 1.4)).toBe(0);
    expect(chargeImpact(s, a, b, 4.01)).toBe(0);
    const full = chargeImpact(s, a, b, 2.7);
    expect(full).toBeGreaterThan(0);
    for (const car of b.vehicles) setFreightLoad(car, false, 'CN');
    expect(chargeImpact(s, a, b, 2.7)).toBeLessThan(full);
    const collide = (speed: number) => {
      const state = fresh(oakridge);
      const [loco, cut] = state.consists;
      loco.chain = [{ edgeId: 'E_M_MID', dir: 1 }];
      cut.chain = [{ edgeId: 'E_M_MID', dir: -1 }];
      loco.headS = 140;
      cut.headS = 140.1;
      enqueueTask(state, loco.id, { type: 'couple', targetConsistId: cut.id, label: '连挂' });
      loco.speed = speed;
      stepSimulation(state, 0.05);
      return state;
    };
    const safe = collide(1.35), rough = collide(2.9), crash = collide(5);
    expect(safe.consists).toHaveLength(2);
    expect(safe.economy!.totals.impactDamageCost).toBe(0);
    expect(rough.consists).toHaveLength(2);
    expect(rough.incidents).toHaveLength(0);
    expect(rough.economy!.totals.impactDamageCost).toBeGreaterThan(0);
    expect(rough.economy!.entries.filter((x) => x.account === 'impactDamageCost')).toHaveLength(1);
    expect(crash.incidents[0].type).toBe('collision');
    expect(crash.economy!.totals.impactDamageCost).toBe(0);
  });

  it('accrues daily hire and integrated traction energy only while producing power', () => {
    const s = fresh(oakridge);
    const hired = purchaseShunter(s, { modelId: 'HXN3B' });
    expect(hired.ok).toBe(true);
    const heavy = s.consists.find((c) => c.id === hired.consistId)!;
    const light = s.consists[0];
    const p = computeConsistPhysics(heavy.vehicles, 'CN');
    const ledger = getEconomy(s);
    const funds = s.funds;
    accrueRent(s, 43200);
    expect(ledger.rentalCost).toBeCloseTo(dailyRent(3100) / 2);
    expect(dailyRent(3100)).toBeGreaterThan(dailyRent(1840));
    accrueTraction(s, heavy, p, 8, 7, 4, 1);
    expect(ledger.fuelCost).toBe(0);
    accrueTraction(s, heavy, p, 7, 7.5, 4, 1);
    const heavyFuel = ledger.fuelCost;
    expect(ledger.tractionKwh).toBeCloseTo((p.totalMassTons * 0.5 + 4) * 7.25 / 0.85 / 3600, 8);
    accrueTraction(s, light, computeConsistPhysics(light.vehicles, 'CN'), 7, 7.5, 4, 1);
    expect(heavyFuel).toBeGreaterThan(ledger.fuelCost - heavyFuel);
    expect(funds - s.funds).toBeCloseTo(ledger.totals.fleetOperatingCost, 5);
  });

  it('promotes and demotes independently, preserves hazard buffers and clamps actual gross length', () => {
    const s = fresh(oakridge);
    devUnlockAllTech(s);
    const ledger = getEconomy(s);
    const first = s.contracts.find((o) => o.status === 'available' && o.flow === 'unit_cycle')!;
    const owner = ledger.shippers.find((v) => first.shipperIds!.includes(v.id))!;
    for (let i = 0; i < 5; i++) {
      const o: FreightContract = { ...first, id: 'done-' + i, status: 'ready_for_pickup', deadlineSec: 100 };
      s.contracts.push(o);
      settleContractOnDeparture(s, o.id);
      if (i === 2) expect(owner.tier).toBe(2);
    }
    expect(owner.tier).toBe(3);
    expect(ledger.shippers.find((v) => v.id !== owner.id)!.reputation).toBe(60);
    for (const v of ledger.shippers) v.tier = 3;
    s.industry.computedMaxCars = 35;
    devRefreshContracts(s);
    for (const order of s.contracts.filter((o) => o.status === 'available')) {
      const length = freightLength(s.map, order.carSpecs);
      expect(length).toBeLessThanOrEqual(maxReceivingLength(s.map));
      expect(getRailNetwork(s.map).pools.get('receiving')!.berths.some((b) => b.usableLengthM >= length)).toBe(true);
      if (order.cargoType === 'fuel') expect(order.carSpecs[0].cargoType).not.toBe('fuel');
    }
    rateShippers(s, first, -25);
    expect(owner.tier).toBe(1);
    const o = s.contracts.find((v) => v.status === 'available')!;
    expect(acceptContract(s, o.id).ok).toBe(true);
    const party = ledger.shippers.find((v) => o.shipperIds!.includes(v.id))!;
    const prior = party.reputation;
    expect(abandonContract(s, o.id)).toBe(true);
    expect(party.reputation).toBe(prior - 15);
    expect(abandonContract(s, o.id)).toBe(false);
  });

  it('hydrates legacy vehicles and replays seeded offers after a lightweight restore', () => {
    const state = fresh(oakridge);
    const old = JSON.parse(exportSaveJson(state));
    delete old.economy;
    for (const c of old.consists as Consist[]) for (const v of c.vehicles) {
      delete v.massTons; delete v.loadState; delete v.tareMassTons; delete v.cargoMassTons;
    }
    const loaded = importSaveJson(JSON.stringify(old));
    expect(loaded.economy!.shippers.every((o) => o.reputation === 60 && o.tier === 1)).toBe(true);
    expect(loaded.consists[1].vehicles.every((v) => v.loadState === 'loaded')).toBe(true);
    const quick = serializeRuntimeSnapshot(loaded);
    expect(quick).not.toContain('spotMinS');
    const copy = restoreRuntimeSnapshot(quick, loaded.map);
    for (let i = 0; i < 15; i++) {
      devRefreshContracts(loaded);
      devRefreshContracts(copy);
    }
    expect(copy.contracts).toStrictEqual(loaded.contracts);
    expect(copy.economy).toStrictEqual(loaded.economy);
  });
});
