import { connectionGeometry } from '../src/rolling-stock/connections';
import { describe, expect, it, vi } from 'vitest';
import oak from '../public/maps/industrial_branch_yard.json';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import lab from '../public/maps/trackwork_proving_ground.json';
import {
  canAdmitExternalTrainAtPortal, catalogFor, clockfaceTrip, commandUncoupleInPlace, computeAllGeometries,
  computeConsistLength, computeSwitchbackStopS, createNewGame, createSimulationState, createVehicle,
  exportSaveJson, getCompiledEdges, getFreightCarSpec, getMaxVehicleWidthForMap, getPurchasableShunters,
  getRailNetwork, importSaveJson, parseMapJson, passagePool, passengerFormation, purchaseShunter,
  restoreRuntimeSnapshot, retireShunter, RewindHistory, scheduleExternalTrain, serializeRuntimeSnapshot, stepSimulation,
  type SimState,
} from '../src/core';
import { bodyOffsets, couplerReach, splitOffset } from '../src/rolling-stock/geometry';
import { describeCar } from '../src/renderer/vehicleMaterials';
import { MapLibrary } from '../src/ui/mapSessions';

const map = (data: unknown) => parseMapJson(JSON.stringify(data));
const fresh = (data: unknown) => createNewGame(map(data));

function service(s: SimState, sequence: number) {
  const trip = clockfaceTrip(s, sequence, 1);
  return scheduleExternalTrain(s, { kind: 'through_pass', label: trip.trainNumber, trip });
}

describe('5A.1b player games', () => {
  it('separates map clearance caches, including when switching rules with F8', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(oak)));
    try {
      const library = new MapLibrary([{ id: oak.id, label: oak.name, url: '/oak' }]);
      const base = await library.get(oak.id);
      const old = createSimulationState(base), game = createNewGame(base);
      expect(old.vehicleRulesVersion).toBe('5A');
      expect(game.vehicleRulesVersion).toBe('5A.1b');
      expect(getMaxVehicleWidthForMap(old.map)).toBe(3.15);
      expect(getMaxVehicleWidthForMap(game.map)).toBe(3.285);
      for (const [s, other] of [[old, game], [game, old]]) {
        const raw = library.encode(s);
        expect(JSON.parse(raw).map).toBeUndefined();
        expect((await library.restore(raw)).map).toBe(s.map);
        expect(restoreRuntimeSnapshot(raw, other.map).map).toBe(s.map);
        const full = importSaveJson(exportSaveJson(s));
        expect(full.vehicleRulesVersion).toBe(s.vehicleRulesVersion);
        expect(getPurchasableShunters(full).models).toEqual(getPurchasableShunters(s).models);
      }
      expect(game.consists[0].vehicles[0]).toMatchObject({ modelId: 'SW-07', length: 11.5, width: 3.1 });
      expect(getMaxVehicleWidthForMap(fresh(jr).map)).toBe(2.978);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps all 19 trial engines inside their berths and leaves the source untouched', () => {
    const original = map(lab);
    const game = createNewGame(original);
    expect(game.dispatch!.occupants).toHaveLength(19);
    for (const c of game.consists) {
      expect(computeConsistLength(c.vehicles)).toBe(19.4);
      expect(c.vehicles[0].length).toBe(18.4);
      if (['T14', 'T15', 'GA', 'GB'].includes(c.id)) {
        expect(original.initialConsists.find(t => t.id === c.id)!.headS).toBe(18);
        expect(c.headS).toBe(24);
        expect(computeAllGeometries(game)[c.id].tailS).toBeCloseTo(4.6);
      }
    }
    expect(createSimulationState(original).consists[0].vehicles[0].length).toBe(11.5);
  });

  it.each([['DF7G', 19.4, 18.4, 9600], ['HXN3B', 22.25, 21.25, 16800]] as const)(
    'uses the full %s delivery envelope and retains resale after a round trip', (modelId, length, body, refund) => {
      const s = fresh(oak);
      const purchase = purchaseShunter(s, { modelId, preferredEdgeId: 'E_Y2_E' });
      expect(purchase.ok).toBe(true);
      const c = s.consists.find(v => v.id === purchase.consistId)!;
      expect(c.vehicles[0].length).toBe(body);
      expect(computeAllGeometries(s)[c.id].totalLength).toBeCloseTo(length);
      const p70 = getFreightCarSpec(s, 'general');
      const y2 = getRailNetwork(s.map).berths.get('E_Y2_E')!;
      expect(computeConsistLength([...c.vehicles, p70])).toBeGreaterThan(y2.usableLengthM);
      const hs = getCompiledEdges(s.map).E_HS1;
      const stop = (count: number) => computeSwitchbackStopS(hs, 1,
        computeConsistLength([...c.vehicles, ...Array(count).fill(p70)]), s.map);
      expect(stop(7)).not.toBeNull();
      expect(stop(8)).toBeNull();
      const loaded = importSaveJson(exportSaveJson(s));
      expect(retireShunter(loaded, c.id)).toMatchObject({ ok: true, refund });
    }
  );

  it.each([true, false])('preserves both positions on a mixed cut, locomotive first = %s', first => {
    const s = fresh(oak);
    const c = s.consists[0];
    const loco = createVehicle(catalogFor(s).find('DF7G')!, 'df', 'df', false, true);
    const car = createVehicle(getFreightCarSpec(s, 'general'), 'p', 'p', false, false);
    c.vehicles = first ? [loco, car] : [car, loco];
    c.chain = [{ edgeId: 'E_HS1', dir: 1 }];
    c.headS = 100;
    const [v, w] = c.vehicles;
    const distance = splitOffset(c.vehicles, 1);
    expect(computeConsistLength(c.vehicles)).toBeCloseTo(34.2);
    expect(bodyOffsets(w, distance).start - bodyOffsets(v, 0, w).end).toBeCloseTo(0.8);
    const before = computeAllGeometries(s)[c.id].vehiclePoses;
    expect(commandUncoupleInPlace(s, c.id, 0).ok).toBe(true);
    const after = computeAllGeometries(s);
    for (const [index, vehicle] of [v, w].entries()) {
      const pose = after[s.consists.find(t => t.vehicles.includes(vehicle))!.id].vehiclePoses[0];
      expect(pose.x).toBeCloseTo(before[index].x, 8);
      expect(pose.y).toBeCloseTo(before[index].y, 8);
    }
  });

  it.each([[1, 'JRC_HC85', 85.2, 77, 'F--R'], [2, 'JRC_KIHA75', 85.2, 77, 'FRFR'],
    [3, 'JRC_313_1300', 40.2, 42, 'FR'], [6, 'JRC_313_1300', 40.2, 42, 'FR']] as const)(
    'matches stop preflight and physical cab ends for slot %i', (seq, model, expected, limit, ends) => {
      const s = fresh(jr);
      const n = service(s, seq);
      const plan = passengerFormation(s, n.trip!.route.serviceClass);
      expect(computeConsistLength(plan)).toBeCloseTo(expected);
      const tracks = getRailNetwork(s.map).pools.get(passagePool)!.berths;
      const sizes = tracks.map(t => t.usableLengthM);
      tracks.forEach(t => { t.usableLengthM = limit; });
      expect(canAdmitExternalTrainAtPortal(s, n).allowed).toBe(expected <= limit);
      tracks.forEach((t, i) => { t.usableLengthM = sizes[i]; });
      for (let i = 0; i < 12; i++) stepSimulation(s, 0.25);
      const cars = s.consists.find(t => t.id === n.consistId)!.vehicles;
      expect(cars.every(c => c.modelId === model)).toBe(true);
      expect(computeConsistLength(cars)).toBeCloseTo(expected);
      const art = cars.map((v, i) => describeCar(v, i === 0, i === cars.length - 1));
      expect(art.map(a => a.stamp.cab ? a.reverse ? 'R' : 'F' : '-').join('')).toBe(ends);
      if (seq === 3 || seq === 6) {
        expect(art.map(a => a.stamp.pantographs)).toEqual(seq === 6 ? [true, false] : [false, true]);
      }
      for (const [i, car] of cars.entries()) {
        const d = bodyOffsets(car, splitOffset(cars, i));
        expect(d.rearBogie - d.frontBogie).toBeCloseTo(car.dimensions!.bogieCenters);
        expect(d.end + couplerReach(car)).toBeCloseTo(d.next);
      }
    }
  );

  it('replays the first future express and ten rewinds in both versions', () => {
    for (const s of [createSimulationState(map(jr)), fresh(jr)]) {
      for (let i=0; i<1200; i++) stepSimulation(s, 0.25);
      const history = new RewindHistory();
      history.reset(s);
      const initial = serializeRuntimeSnapshot(s);
      for (let i=0; i<600; i++) {
        stepSimulation(s, 0.25);
        history.capture(s);
      }
      const express = s.consists.find(c => c.vehicles[0].modelId === 'JRC_HC85')!;
      expect(computeConsistLength(express.vehicles)).toBeCloseTo(s.vehicleRulesVersion === '5A' ? 81.8 : 85.2);
      let back = s;
      for (let i = 0; i < 10; i++) back = history.rewind(back)!;
      expect(serializeRuntimeSnapshot(back)).toBe(initial);
      for (let i=0; i<600; i++) stepSimulation(back, 0.25);
      expect(serializeRuntimeSnapshot(back)).toBe(serializeRuntimeSnapshot(s));
    }
  }, 20000);
});

it('keeps both shanks and both air hoses joined through the actual M6 approach', () => {
  const s = fresh(jr);
  const n = service(s, 1);
  let samples = 0, worst = 0, rigid = 0;
  for (let i = 0; i < 320; i++) {
    stepSimulation(s, 0.25);
    const train = s.consists.find(c => c.id === n.consistId);
    if (!train) continue;
    const poses = computeAllGeometries(s)[train.id].vehiclePoses;
    function point(index: number, step: -1 | 1, hose: number, fixed = false) {
      const v = train!.vehicles[index], other = train!.vehicles[index + step], pose = poses[index];
      const joint = connectionGeometry(v, pose, other, poses[index + step], step);
      const x = -step * (v.length / 2 + (fixed ? couplerReach(v) : joint.dx + hose * joint.nx));
      const y = fixed ? 0 : -step * (joint.dy + hose * joint.ny);
      return { x: pose.x + x * Math.cos(pose.angle) - y * Math.sin(pose.angle),
        y: pose.y + x * Math.sin(pose.angle) + y * Math.cos(pose.angle) };
    }
    for (let j = 1; j < poses.length; j++) {
      const mismatch = (hose: number, fixed = false) => {
        const a = point(j - 1, 1, hose, fixed);
        const b = point(j, -1, -hose, fixed);
        return Math.hypot(a.x - b.x, a.y - b.y);
      };
      rigid = Math.max(rigid, mismatch(0, true));
      worst = Math.max(worst, mismatch(0), mismatch(-0.45), mismatch(0.45));
      samples++;
    }
  }
  expect(samples).toBeGreaterThan(900);
  expect(rigid).toBeGreaterThan(0.35);
  expect(worst).toBeLessThan(1e-8);
});
