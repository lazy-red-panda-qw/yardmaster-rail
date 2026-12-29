import { describe, expect, it } from 'vitest';
import oak from '../public/maps/industrial_branch_yard.json';
import ground from '../public/maps/trackwork_proving_ground.json';
import {
  RewindHistory, cancelInterlockedRoute, commandThrowSwitch, computeAllGeometries, createSimulationState,
  devSpawnConsistOnEdge, devUnlockAllTech, evaluateConsistGeometry, getCompiledEdges, getConsistEndpoints,
  getFouledNodeMap, getFreightCarSpec, isSwitchLockedByRoute, kickPreview, parseMapJson, planKick,
  predictKickTrajectory, releaseIdleLockedRoutes, releaseKick, requestKick, restoreRuntimeSnapshot,
  serializeRuntimeSnapshot, setFreightLoad, setManualThrottle, setTargetSkate, stepSimulation,
  syncRailOccupancy, type SimState, type Vehicle,
} from '../src/core';

function run(s: SimState, seconds: number, until?: () => boolean) {
  for (let i = 0; i < seconds * 20 && !until?.(); i++) stepSimulation(s, 0.05);
}
function setup() {
  const s = createSimulationState(parseMapJson(JSON.stringify(oak)));
  s.nextThroughTrainSec = 1e5;
  s.consists = [];
  const l = devSpawnConsistOnEdge(s, 'E_HS1', 'shunter', 1, 130)!;
  for (let i = 0; i < 3; i++) {
    const v: Vehicle = { ...getFreightCarSpec('CN', 'general'), id: 'v' + i, code: 'P-' + i,
      cargoLoaded: true, isLocomotive: false, flipped: false };
    setFreightLoad(v, true, 'CN');
    l.vehicles.push(v);
  }
  syncRailOccupancy(s, computeAllGeometries(s));
  return { s, l };
}

describe('controlled fly shunting', () => {
  it.each(['T01', 'T02'])('rolls less far across the actual %s diverging route than straight', (node) => {
    const s = createSimulationState(parseMapJson(JSON.stringify(ground)));
    const car = setup().l.vehicles[1];
    function predict(exit: string) {
      return predictKickTrajectory(s, [car], [{ edgeId: node + 'A', dir: 1 }, { edgeId: node + exit, dir: 1 }],
        { count: 1, launchMps: 1.65, releaseS: 92, eventS: 0, phase: 'rolling', manual: false, massTons: car.massTons! });
    }
    const main = predict('B'), side = predict('C');
    expect(main.speed).toBeCloseTo(0);
    expect(side.edgeId).toBe(node + 'C');
    expect(side.distance).toBeLessThan(main.distance);
  });

  it('protects the moving cut, releases only behind its rear and launches a second cut before it stops', () => {
    const { s, l } = setup();
    devUnlockAllTech(s);
    const opts = { edgeId: 'E_Y2_W', count: 1 };
    const before = serializeRuntimeSnapshot(s);
    const plan = planKick(s, l, opts);
    if (typeof plan === 'string') throw Error(plan);
    expect(serializeRuntimeSnapshot(s)).toBe(before);
    expect(requestKick(s, l.id, opts).ok).toBe(true);
    expect(l.vehicles.filter((v) => v.kickVented)).toHaveLength(1);
    expect(setTargetSkate(s, opts.edgeId)).toBe(false);
    run(s, 45, () => !l.kick);
    const cut = s.consists.at(-1)!;
    expect(cut.kick?.phase).toBe('rolling');
    const lock = s.lockedRoutes.find((r) => r.consistId === cut.id)!;
    expect(s.dispatch!.reservations.map((r) => r.agentId)).toEqual([cut.id]);
    expect(cancelInterlockedRoute(s, lock.id)).toBe(false);
    expect(commandThrowSwitch(s, 'SW_Y1_E')).toBe(false);
    expect(releaseIdleLockedRoutes(s, computeAllGeometries(s)).releasedCount).toBe(0);
    let sawFouling = false;
    for (let i = 0; i < 1600 && isSwitchLockedByRoute(s, 'SW_Y1_E'); i++) {
      const geos = computeAllGeometries(s);
      if (getFouledNodeMap(s, geos).get('SW_Y1_E')?.foulingConsistIds.includes(cut.id)) {
        sawFouling = true;
        expect(commandThrowSwitch(s, 'SW_Y1_E')).toBe(false);
      }
      stepSimulation(s, 0.05);
    }
    expect(sawFouling).toBe(true);
    expect(cut.speed).toBeGreaterThan(0);
    expect(l.speed).toBe(0);
    expect(getConsistEndpoints(l, getCompiledEdges(s.map)).bEnd.s).toBeGreaterThan(0);
    expect(isSwitchLockedByRoute(s, 'SW_Y1_E')).toBe(false);
    expect(isSwitchLockedByRoute(s, 'SW_Y2_E')).toBe(true);
    expect(commandThrowSwitch(s, 'SW_Y2_E')).toBe(false);
    expect(s.dispatch!.reservations[0].clearedSections).toBeGreaterThanOrEqual(3);
    const second = { edgeId: 'E_Y1_E', count: 1 };
    expect(requestKick(s, l.id, second).ok).toBe(true);
    expect(s.dispatch!.reservations).toHaveLength(2);
    run(s, 180);
    expect(cut.headS).toBeCloseTo(plan.forecast.s, 4);
    expect(cut.securementState).toBe('chocked');
    expect(s.consists.at(-1)!.chain[0].edgeId).toBe(second.edgeId);
    expect(s.consists.at(-1)!.securementState).toBe('chocked');
    expect(s.lockedRoutes).toEqual([]);
    expect(s.dispatch!.reservations).toEqual([]);
    expect(s.incidents).toEqual([]);
  }, 25000);

  it('replays a mid-flight lock and a preplaced wheel skate through 150 seconds of F5/F8 and rewind', () => {
    const { s, l } = setup();
    expect(setTargetSkate(s, 'E_Y2_W', 72)).toBe(true);
    expect(requestKick(s, l.id, { count: 2, edgeId: 'E_Y2_W' }).ok).toBe(true);
    run(s, 45, () => !l.kick);
    const json = serializeRuntimeSnapshot(s), history = new RewindHistory();
    history.reset(s);
    for (let i = 0; i < 150; i++) { run(s, 1); history.capture(s); }
    const end = serializeRuntimeSnapshot(s);
    const cut = s.consists.at(-1)!;
    expect(cut.headS).toBeCloseTo(72 - 2.2 - 1 / 1.44, 1);
    expect(cut.securementState).toBe('chocked');
    expect(s.skates?.E_Y2_W).toBeUndefined();
    let rewound = s;
    for (let i = 0; i < 10; i++) rewound = history.rewind(rewound)!;
    expect(serializeRuntimeSnapshot(rewound)).toBe(json);
    for (const restored of [rewound, restoreRuntimeSnapshot(json, s.map)]) {
      run(restored, 150);
      expect(serializeRuntimeSnapshot(restored)).toBe(end);
    }
  }, 30000);

  it('couples gently, preserves momentum, then brakes on the receiving chocks', () => {
    const { s, l } = setup();
    const target = devSpawnConsistOnEdge(s, 'E_Y2_W', 'boxcar', 1, 62)!;
    const opts = { count: 1, edgeId: 'E_Y2_W', targetId: target.id };
    const p = planKick(s, l, opts);
    if (typeof p === 'string') throw Error(p);
    expect(p.forecast.impactMps).toBeGreaterThan(0.8);
    expect(p.forecast.impactMps).toBeLessThan(1.2);
    expect(requestKick(s, l.id, opts).ok).toBe(true);
    run(s, 220, () => !s.consists.includes(target));
    const merged = s.consists.at(-1)!;
    expect(merged.vehicles).toHaveLength(2);
    expect(merged.speed).toBeCloseTo(p.forecast.impactMps! / 2, 4);
    expect(merged.kick?.phase).toBe('braking');
    run(s, 5);
    expect(merged.speed).toBe(0);
    expect(merged.securementState).toBe('chocked');
    expect(s.economy!.totals.impactDamageCost).toBe(0);
    expect(s.incidents).toEqual([]);
  });

  it('predicts the extra coast on unchocked contact and rejects an overrun before committing', () => {
    const { s, l } = setup();
    const t = devSpawnConsistOnEdge(s, 'E_Y2_W', 'boxcar', 1, 39)!;
    t.securementState = 'unsecured';
    const opts = { count: 1, edgeId: 'E_Y2_W', targetId: t.id };
    expect(requestKick(s, l.id, opts).ok).toBe(false);
    expect(s.lockedRoutes).toHaveLength(0);
    expect(s.dispatch!.reservations).toHaveLength(0);
    t.headS = 68;
    const plan = planKick(s, l, opts);
    if (typeof plan === 'string') throw Error(plan);
    expect(requestKick(s, l.id, opts).ok).toBe(true);
    run(s, 215);
    const merged = s.consists.at(-1)!;
    expect(merged.headS).toBeCloseTo(plan.forecast.mergedStopS!, 4);
    expect(merged.vehicles.some((v) => v.kickVented)).toBe(false);
    expect(merged.securementState).toBe('chocked');
    expect(s.incidents).toEqual([]);
  });

  it.each([['E_Y2_W', 4.1, false], ['E_Y1_E', 4.99, true]] as const)(
    'uses the actual manual release speed on %s for damage vs collision', (edgeId, speed, accident) => {
      const { s, l } = setup();
      const t = devSpawnConsistOnEdge(s, edgeId, 'boxcar', 1, 60)!;
      expect(requestKick(s, l.id, { count: 1, edgeId, targetId: t.id, manual: true }).ok).toBe(true);
      expect(setManualThrottle(l, 100)).toBe(true);
      run(s, 40, () => Math.abs(l.speed) > speed);
      expect(Math.abs(l.speed)).toBeLessThanOrEqual(5);
      const preview = kickPreview(s, l)!;
      expect(preview.forecast.impactMps!).toBeGreaterThan(1.4);
      expect(preview.forecast.impactMps! > 4).toBe(accident);
      expect(releaseKick(s, l.id).ok).toBe(true);
      run(s, 180);
      expect(s.incidents.length).toBe(Number(accident));
      expect(s.economy!.totals.impactDamageCost > 0).toBe(!accident);
      if (accident) expect(s.incidents[0].type).toBe('collision');
    });

  it('preserves the route and the car positions on a rejected command', () => {
    const { s, l } = setup();
    const start = evaluateConsistGeometry(l, getCompiledEdges(s.map)).vehiclePoses;
    expect(requestKick(s, l.id, { count: 1, edgeId: 'E_Y2_W', targetS: 3 }).ok).toBe(false);
    expect(s.dispatch!.reservations).toEqual([]);
    expect(s.lockedRoutes).toEqual([]);
    expect(evaluateConsistGeometry(l, getCompiledEdges(s.map)).vehiclePoses).toEqual(start);
  });
});
