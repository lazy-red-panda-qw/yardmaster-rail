import { describe, expect, it } from 'vitest';
import oak from '../public/maps/industrial_branch_yard.json';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import {
  canAdmitExternalTrainAtPortal, catalogFor, clockfaceTrip, computeConsistLength,
  computeConsistPhysics, createSimulationState, createVehicle, exportSaveJson, getFreightCarSpec,
  getPurchasableShunters, getRailNetwork, getRetireEligibility, importSaveJson, parseMapJson,
  passagePool, passengerFormation, purchaseShunter, resolveVehicleSpec, restoreRuntimeSnapshot,
  retireShunter, scheduleExternalTrain, serializeRuntimeSnapshot, stepSimulation,
} from '../src/core';
import { bodyOffsets, splitOffset } from '../src/rolling-stock/geometry';
import { describeCar } from '../src/renderer/vehicleMaterials';
import { stampSpec } from '../src/renderer/stampAtlas';

const fresh = (data: unknown = oak) => createSimulationState(parseMapJson(JSON.stringify(data)));

describe('vehicle identity and rules', () => {
  it.each(['quick', 'full'])('pins pre-version %s saves and preserves instance overrides', mode => {
    const s = fresh();
    const raw = JSON.parse(mode === 'quick' ? serializeRuntimeSnapshot(s) : exportSaveJson(s));
    delete raw.vehicleRulesVersion;
    const v = raw.consists[0].vehicles[0];
    delete v.modelId;
    v.length = 11.25;
    v.powerKw = 1700;
    v.code = '改号';
    const load = () => mode === 'quick' ? restoreRuntimeSnapshot(JSON.stringify(raw), s.map)
      : importSaveJson(JSON.stringify(raw));
    const loaded = load();
    expect(loaded.vehicleRulesVersion).toBe('5A');
    const starter = loaded.consists[0].vehicles[0];
    expect(starter).toMatchObject({ modelId: 'SW-07', length: 11.25, width: 3.1 });
    expect(computeConsistPhysics([starter], loaded).totalPowerKw).toBe(1700);
    const bought = purchaseShunter(loaded, { modelId: 'DF7G' });
    expect(loaded.consists.find(c => c.id === bought.consistId)?.vehicles[0])
      .toMatchObject({ modelId: 'DF7G', code: 'SW-08', width: 3.05 });
    raw.vehicleRulesVersion = 'future';
    expect(load).toThrow(/车辆规则版本/);
  });

  it('keeps the fictional switcher independent of the regional default and leaves map JSON intact', () => {
    const s = fresh();
    const starter = s.consists[0].vehicles[0];
    expect(s.map.initialConsists[0].vehicles[0].modelId).toBeUndefined();
    expect(resolveVehicleSpec(starter, s)).toMatchObject({ modelId: 'SW-07', length: 11.5, width: 3.1 });
    expect(computeConsistPhysics([starter], s)).toMatchObject({
      totalMassTons: 135, totalPowerKw: 1840, maxTractiveEffortKn: 324, structuralMaxSpeedKmh: 80,
    });
    for (const cargo of ['coal', 'ore'] as const) {
      const spec = getFreightCarSpec('JP', cargo);
      expect(resolveVehicleSpec(createVehicle(spec, 'id', 'code', true, false), 'JP')).toBe(spec);
    }
  });

  it.each(['CN', 'JP', 'US', 'EU'] as const)('derives %s shop models from the session catalog', region => {
    const s = fresh({ ...oak, signalSystem: region });
    for (const item of getPurchasableShunters(s).models) {
      const spec = catalogFor(s).find(item.modelId)!;
      expect(item).toMatchObject({ length: spec.length, width: spec.width, powerKw: spec.powerKw,
        codePrefix: spec.codePrefix, tractiveEffortKn: spec.maxTractiveEffortKn, maxSpeedMps: spec.maxSpeedKmh / 3.6 });
    }
  });

  it.each([[1, 81.8, 77], [2, 73.8, 77], [3, 39.6, 42]] as const)(
    'uses the actual consist in admission for service %i', (sequence, length, available) => {
      const s = fresh(jr);
      const trip = clockfaceTrip(s, sequence, 1);
      const notice = scheduleExternalTrain(s, { kind: 'through_pass', label: 'test', trip });
      const cars = passengerFormation(s, trip.route.serviceClass);
      expect(computeConsistLength(cars)).toBeCloseTo(length);
      const berths = getRailNetwork(s.map).pools.get(passagePool)!.berths;
      const original = berths.map(b => b.usableLengthM);
      for (const b of berths) b.usableLengthM = available;
      expect(canAdmitExternalTrainAtPortal(s, notice).allowed).toBe(length <= available);
      berths.forEach((b, i) => { b.usableLengthM = original[i]; });
      for (let i = 0; i < 12; i++) stepSimulation(s, 0.25);
      const actual = s.consists.find(c => c.id === notice.consistId)!.vehicles;
      expect(actual.map(v => v.modelId)).toEqual(cars.map(v => v.modelId));
      expect(computeConsistLength(actual)).toBeCloseTo(length);
    }
  );

  it('uses the same body ends for bogies, cuts and reversed cars', () => {
    const cars = fresh().consists.flatMap(c => c.vehicles);
    for (const sequence of [cars, [...cars].reverse()]) {
      let start = 0;
      sequence.forEach((v, i) => {
        const loc = bodyOffsets(v, start);
        expect(loc.start).toBeCloseTo(splitOffset(sequence, i));
        expect(loc.end).toBeCloseTo(computeConsistLength(sequence.slice(0, i + 1)));
        expect(loc.frontBogie - loc.start).toBeCloseTo(loc.end - loc.rearBogie);
        expect(loc.next - loc.end).toBeCloseTo(0.6);
        start = loc.next;
      });
    }
  });

  it('separates shapes and size variants while sharing the reversed body', () => {
    const s = fresh();
    const keys = new Set<string>();
    for (const id of ['SW-07', 'DF7G', 'HXN3B', 'JRC_HC85', 'JRC_KIHA75', 'JRC_LOCAL']) {
      const v = createVehicle(catalogFor(s).find(id)!, id, id, false, true);
      const art = describeCar(v, true, false);
      keys.add(art.stamp.shape);
      const spec = stampSpec(art.stamp, 2, 96);
      expect(spec).toMatchObject({ length: v.length, width: v.width });
      for (const override of [{ length: v.length + 1 }, { width: v.width - 0.1 }]) {
        expect(stampSpec(describeCar({ ...v, ...override }, true, false).stamp, 2, 96).key).not.toBe(spec.key);
      }
      const reverse = describeCar({ ...v, flipped: true }, false, true);
      expect(reverse.reverse).toBe(true);
      expect(reverse.stamp).toEqual(art.stamp);
    }
    expect(keys.size).toBe(6);
  });
});

describe('depot sale', () => {
  it('books a single payment and frees a parked berth while paused, including after a reload', () => {
    const s = fresh();
    s.paused = true;
    const buy = purchaseShunter(s, { modelId: 'HXN3B' });
    const id = buy.consistId!;
    expect(s.dispatch!.occupants.some(r => r.agentId === id)).toBe(true);
    const loaded = importSaveJson(exportSaveJson(s));
    const prior = loaded.funds;
    expect(retireShunter(loaded, id)).toMatchObject({ ok: true, refund: 16800 });
    expect(retireShunter(loaded, id).ok).toBe(false);
    const restored = restoreRuntimeSnapshot(serializeRuntimeSnapshot(loaded), s.map);
    expect(restored.funds).toBe(prior + 16800);
    expect(restored.dispatch!.unscheduled.some(r => r.agentId === id)).toBe(false);
    expect(restored.dispatch!.occupants.some(r => r.agentId === id)).toBe(false);
    expect(getRetireEligibility(restored, restored.consists[0].id).eligible).toBe(false);
  });

  it('rechecks operation and incoming coupling guards at the time of sale', () => {
    const s = fresh();
    const target = s.consists[0];
    const buy = purchaseShunter(s, { modelId: 'DF7G' });
    const other = s.consists.find(c => c.id === buy.consistId)!;
    const prior = s.funds;
    expect(getRetireEligibility(s, target.id).eligible).toBe(true);
    target.brakePrepState = 'charging';
    expect(retireShunter(s, target.id).ok).toBe(false);
    target.brakePrepState = 'ready';
    other.tasks.push({ id: 'link', type: 'couple', targetConsistId: target.id, label: '连挂' });
    expect(retireShunter(s, target.id).ok).toBe(false);
    expect(s.funds).toBe(prior);
    other.tasks = [];
    expect(retireShunter(s, target.id).refund).toBe(9600);
  });
});
