import { afterEach, describe, expect, it, vi } from 'vitest';
import oak from '../../../public/maps/industrial_branch_yard.json';
import jr from '../../../public/maps/yokkaichi_jr_yard.json';
import proving from '../../../public/maps/trackwork_proving_ground.json';
import {
  computeAllGeometries, createSimulationState, devSpawnConsistOnEdge, devUnlockAllTech,
  enqueueTask, exportSaveJson, getFreightCarSpec, parseMapJson, requestKick, RewindHistory,
  serializeRuntimeSnapshot, setFreightLoad, stepSimulation, syncRailOccupancy,
  type SimState, type Vehicle,
} from '../../core';
import { describeCar } from '../../renderer/vehicleMaterials';
import { MapLibrary, SessionRequest } from '../mapSessions';

const maps = [oak, jr, proving];
const entries = maps.map((m) => ({ id: m.id, label: m.name, url: '/' + m.id }));
const fresh = (map: unknown) => createSimulationState(parseMapJson(JSON.stringify(map)));
afterEach(() => vi.unstubAllGlobals());

describe('map sessions', () => {
  it('shares only requested static data, keeps live states isolated and checks map identity', async () => {
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(maps.find(m => '/' + m.id === url))));
    vi.stubGlobal('fetch', fetcher);
    const library = new MapLibrary(entries);
    expect(fetcher).not.toHaveBeenCalled();
    for (const [index, data] of maps.entries()) {
      const [map, copy] = await Promise.all([library.get(data.id), library.get(data.id)]);
      expect(copy).toBe(map);
      expect(fetcher).toHaveBeenCalledTimes(index + 1);
      const s = createSimulationState(map);
      const raw = library.encode(s);
      expect(JSON.parse(raw).map).toBeUndefined();
      const restored = await library.restore(raw, map.id);
      expect(restored.map).toBe(map);
      expect(restored.consists).not.toBe(s.consists);
      expect(restored.lockedRoutes).toEqual(s.lockedRoutes);
      await expect(library.restore(raw, 'wrong')).rejects.toThrow();
      const full = await library.restore(exportSaveJson(s));
      expect(full.map.id).toBe(map.id);
      expect(JSON.parse(library.encode(full)).map).toEqual(JSON.parse(exportSaveJson(s)).map);
    }
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('ignores late results and removes failed requests from the cache', async () => {
    const owner = new SessionRequest();
    const first = owner.begin(), next = owner.begin();
    expect(first()).toBe(false);
    expect(next()).toBe(true);
    owner.cancel();
    expect(next()).toBe(false);
    const lib = new MapLibrary(entries);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('error', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(jr))));
    await expect(lib.get(jr.id)).rejects.toThrow('503');
    expect((await lib.get(jr.id)).id).toBe(jr.id);
  });
});

function rolling() {
  const s = fresh(oak);
  s.nextThroughTrainSec = 1e5;
  s.consists = [];
  const loco = devSpawnConsistOnEdge(s, 'E_HS1', 'shunter', 1, 130)!;
  for (let i = 0; i < 3; i++) {
    const car: Vehicle = { ...getFreightCarSpec('CN', 'general'), id: 'v' + i, code: 'P-' + i,
      cargoLoaded: true, isLocomotive: false, flipped: false };
    setFreightLoad(car, true, 'CN');
    loco.vehicles.push(car);
  }
  syncRailOccupancy(s, computeAllGeometries(s));
  devUnlockAllTech(s);
  expect(requestKick(s, loco.id, { edgeId: 'E_Y2_W', count: 1 }).ok).toBe(true);
  for (let i = 0; i < 900 && loco.kick; i++) stepSimulation(s, 0.05);
  expect(s.consists.at(-1)!.kick?.phase).toBe('rolling');
  expect(s.dispatch!.reservations.length).toBeGreaterThan(0);
  return s;
}

function charging() {
  const s = fresh(proving);
  const loco = s.consists.find(c => c.id === 'T18')!;
  const cut = devSpawnConsistOnEdge(s, 'TEST', 'flatcar', 1, 100)!;
  enqueueTask(s, loco.id, { type: 'couple', targetConsistId: cut.id, label: '连挂' });
  for (let i = 0; i < 800 && !loco.charging; i++) stepSimulation(s, 0.05);
  expect(loco.brakePrepState).toBe('charging');
  return s;
}

const appearance = (s: SimState) => s.consists.map(c =>
  c.vehicles.map((v, i) => describeCar(v, i === 0, i === c.vehicles.length - 1)));

it.each([rolling, charging])('restores %s via quick save and ten 15-second rewinds', async (make) => {
  const s = make();
  const history = new RewindHistory();
  history.reset(s);
  const raw = serializeRuntimeSnapshot(s);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(s.map)));
  const quick = await new MapLibrary(entries).restore(raw);
  expect(appearance(quick)).toEqual(appearance(s));
  expect(quick.dispatch?.reservations).toEqual(s.dispatch?.reservations);
  for (let i = 0; i < 600; i++) {
    stepSimulation(s, 0.25);
    history.capture(s);
    stepSimulation(quick, 0.25);
  }
  expect(serializeRuntimeSnapshot(quick)).toBe(serializeRuntimeSnapshot(s));
  let back = s;
  for (let i = 0; i < 10; i++) back = history.rewind(back)!;
  expect(s.simTimeSec - back.simTimeSec).toBeCloseTo(150);
  expect(serializeRuntimeSnapshot(back)).toBe(raw);
});
