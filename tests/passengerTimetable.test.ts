import { describe, it, expect } from 'vitest';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import oakridge from '../public/maps/industrial_branch_yard.json';
import {
  RewindHistory, clockfaceTrip, createSimulationState, computeConsistLength, delayPenalty,
  devDeleteConsist, devSpawnConsistOnEdge, enqueueTask, exportSaveJson, getEdgeCode,
  getRailNetwork, gtfsRows, gtfsTime, importSaveJson, parseMapJson, platformLimits,
  rankAvailableYardEdges, restoreRuntimeSnapshot, scheduleExternalTrain, serializeRuntimeSnapshot,
  serviceConflict, servicePath, stepSimulation, upcomingTrips, type SimState,
} from '../src/core';

const fresh = (data: unknown = yokkaichi) => createSimulationState(parseMapJson(JSON.stringify(data)));
function run(s: SimState, seconds: number) {
  for (let step = 0; step < seconds * 4; step++) stepSimulation(s, 0.25);
}
const edge = (state: SimState, code: string) => state.map.edges.find((e) => e.code === code)!.id;
function service(s: SimState, sequence: number, time = 1) {
  s.nextThroughTrainSec = 100000;
  const trip = clockfaceTrip(s, sequence, time);
  const notice = scheduleExternalTrain(s, { kind: 'through_pass', label: trip.trainNumber, trip });
  return { trip, notice };
}

describe('clockface passenger and freight services', () => {
  it('previews the actual deterministic departures and represents times after midnight', () => {
    const s = fresh();
    const first = upcomingTrips(s);
    expect(first.map((t) => t.scheduledEntrySec)).toEqual([210, 360, 720, 1080]);
    expect(gtfsTime(16 * 3600 + 9)).toBe('24:00:09');
    expect(gtfsRows(first[1]).stopTimes.map((r) => [r.stop_sequence, r.pickup_type]))
      .toEqual([[1, 1], [2, 0], [3, 1]]);
    expect(upcomingTrips(s)).toEqual(first);
    run(s, 361);
    expect(s.externalTrains.map((n) => n.trip)).toEqual(first.slice(0, 2));
    expect(upcomingTrips(s)[0]).toEqual(first[2]);
  });

  it.each([[1, 'JRC_HC85', 'M6-2'], [2, 'JRC_KIHA75', 'M4-2'], [3, 'JRC_LOCAL', 'M6-2']] as const)(
    'holds the full %i service at the stopping mark until dwell AND scheduled departure', (seq, model, platform) => {
      const s = fresh();
      const { trip, notice } = service(s, seq);
      const stop = trip.stopTimes[1];
      run(s, 80);
      const c = s.consists.find((v) => v.id === notice.consistId)!;
      expect(c.vehicles[0].modelId).toBe(model);
      expect(c.externalMission?.phase).toBe('servicing');
      expect(enqueueTask(s, s.consists[0].id, { type: 'couple', targetConsistId: c.id, label: '挂在站客车' })).toBeNull();
      expect(c.speed).toBe(0);
      const track = c.chain[0];
      expect(getEdgeCode(s.map, track.edgeId)).toBe(platform);
      expect(getRailNetwork(s.map).berths.get(track.edgeId)?.roles).toContain('passenger_platform');
      const limits = platformLimits(s.map, track.edgeId)!;
      const tail = c.headS - track.dir * computeConsistLength(c.vehicles);
      expect(Math.min(tail, c.headS)).toBeGreaterThanOrEqual(limits.lo);
      expect(Math.max(tail, c.headS)).toBeLessThanOrEqual(limits.hi);
      expect(notice.actualArrivalSec).toBeLessThan(stop.scheduledArrivalSec);
      expect(notice.actualDepartureSec).toBeUndefined();
      run(s, 175);
      expect(notice.actualDepartureSec!).toBeGreaterThanOrEqual(stop.scheduledDepartureSec);
      expect(notice.actualDepartureSec! - notice.actualArrivalSec!).toBeGreaterThanOrEqual(stop.minDwellSec);
      expect(notice.status).toBe('completed');
      expect(s.serviceClock?.onTime).toBe(1);
      expect(s.incidents).toEqual([]);
    }
  );

  it('excludes platforms from shunting stops and freight reception, and rejects a non-platform passenger target', () => {
    const s = fresh();
    const id = edge(s, 'M6-2');
    expect(enqueueTask(s, s.consists[0].id, { type: 'move', label: '占站台', targetEdgeId: id })).toBeNull();
    expect(s.consists[0].tasks).toHaveLength(0);
    for (const e of s.map.edges.filter((e) => e.passengerPlatform)) {
      expect(rankAvailableYardEdges(s, {})).not.toContain(e.id);
    }
    const trip = clockfaceTrip(s, 1, 1);
    trip.stopTimes[1].preferredPlatformEdgeId = edge(s, 'M7-2');
    expect(servicePath(s.map, trip)).toBeNull();
  });

  it('yields in a siding for a northbound express 75 seconds out, then clears the south single line', () => {
    const s = fresh();
    const { trip, notice } = service(s, 1, 75);
    const c = devSpawnConsistOnEdge(s, edge(s, 'M7-1'), 'mainline_loco', 1)!;
    c.chain[0].dir = -1;
    c.headS = 90;
    c.controlMode = 'external_ai';
    c.externalMission = { kind: 'inbound_dropoff', phase: 'departing', exitPortalNodeId: trip.entryPortalNodeId };
    enqueueTask(s, c.id, { type: 'dispatch', portalNodeId: trip.entryPortalNodeId, label: '南口出站' });
    run(s, 70);
    expect(c.pbs?.reason).toBe('yield_for_priority');
    expect(c.headS).toBe(90);
    expect(s.lockedRoutes.some((r) => r.consistId === c.id)).toBe(false);
    expect(s.dispatch!.intents.some((i) => i.request.agentId === c.id)).toBe(false);
    run(s, 305);
    expect(notice.status).toBe('completed');
    expect(c.dispatched).toBe(true);
    expect(s.activeDeadlocks).toEqual([]);
    expect(s.incidents).toEqual([]);
  });

  it.each([41, 75])('times the Y33 reversal requested at %i seconds against the shared M12 throat', (at) => {
    const s = fresh();
    const { notice } = service(s, 1);
    run(s, at);
    const c = devSpawnConsistOnEdge(s, edge(s, 'Y33'), 'mainline_loco', 1)!;
    c.chain[0].dir = 1;
    c.headS = 160;
    c.controlMode = 'external_ai';
    const dest = s.map.edges.find((e) => e.code === 'SH1')!.toNodeId;
    c.externalMission = { kind: 'inbound_dropoff', phase: 'departing', exitPortalNodeId: dest };
    enqueueTask(s, c.id, { type: 'dispatch', portalNodeId: dest, label: '塩浜折返' });
    expect(c.activeRoute!.legs[0].steps.map((v) => v.edgeId)).toContain(edge(s, 'M12'));
    if (at === 41) {
      run(s, 74);
      expect(notice.actualDepartureSec).toBeUndefined();
      expect(c.headS !== 160 || c.chain[0].edgeId !== edge(s, 'Y33')).toBe(true);
      expect(c.activeRoute!.currentLegIndex).toBeGreaterThan(0);
      expect(c.chain.some((st) => st.edgeId === edge(s, 'M12'))).toBe(false);
      expect(s.lockedRoutes.some((r) => r.consistId === c.id && r.sectionStates?.[edge(s, 'M12')] === 'occupied')).toBe(false);
    } else {
      run(s, 56);
      expect(c.pbs?.reason).toBe('yield_for_priority');
      expect(c.headS).toBe(160);
      expect(s.lockedRoutes.some((r) => r.consistId === c.id)).toBe(false);
      expect(s.dispatch!.reservations.some((r) => r.agentId === c.id)).toBe(false);
    }
    run(s, 300);
    expect(notice.delaySec).toBe(0);
    expect(s.activeDeadlocks).toEqual([]);
    expect(notice.status).toBe('completed');
    expect(c.dispatched).toBe(true);
    expect(s.incidents).toEqual([]);
  });

  it('keeps the signal red at a blocked throat, bills once, and departs promptly after minimum dwell', () => {
    const s = fresh();
    const { trip, notice } = service(s, 1);
    const manual = devSpawnConsistOnEdge(s, edge(s, 'M1'), 'shunter', 1)!;
    expect(serviceConflict(s, trip)).toBe(true);
    run(s, 88);
    expect(s.economy!.totals.mainlineDelayPenalty).toBe(0);
    run(s, 29);
    const c = s.consists.find((v) => v.id === notice.consistId)!;
    expect(c.speed).toBe(0);
    const signal = s.map.signals.find((v) => v.name === 'M8 进')!;
    expect(s.signals[signal.id].aspect).toBe('red');
    expect(c.chain[0].edgeId).toBe(signal.edgeId);
    expect((signal.s - c.headS) * signal.direction).toBeGreaterThan(0);
    expect(notice.delaySec).toBe(49);
    expect(s.economy!.totals.mainlineDelayPenalty).toBe(2900);
    expect(delayPenalty('local_passenger', 50)).toBe(1000);
    expect(delayPenalty('rapid', 50)).toBe(2000);
    expect(delayPenalty('limited_express', 50)).toBe(3000);
    expect(delayPenalty('limited_express', 900)).toBe(20000);
    devDeleteConsist(s, manual.id);
    run(s, 245);
    const stopped = notice.actualDepartureSec! - notice.actualArrivalSec!;
    expect(stopped).toBeGreaterThanOrEqual(trip.stopTimes[1].minDwellSec);
    expect(stopped).toBeLessThan(trip.stopTimes[1].minDwellSec + 5);
    expect(notice.status).toBe('completed');
    expect(s.economy!.totals.mainlineDelayPenalty).toBe(delayPenalty('limited_express', notice.delaySec!));
  });

  it('runs optional rapid passage and both Oakridge directions without a clearance card', () => {
    const s = fresh();
    s.map.trafficProfile!.rapidPassThrough = true;
    const { notice } = service(s, 5);
    run(s, 200);
    expect(notice.actualArrivalSec).toBeGreaterThan(0);
    expect(notice.actualArrivalSec).toBe(notice.actualDepartureSec);
    const cn = fresh(oakridge);
    expect(cn.interlockingMode).toBe('stage0_manual');
    expect(servicePath(cn.map, upcomingTrips(cn)[0])!.inbound.map((v) => getEdgeCode(cn.map, v.edgeId)))
      .toEqual(['M1-W', 'M1', 'M1-E']);
    run(cn, 810);
    expect(cn.serviceClock?.onTime).toBe(2);
    expect(cn.incidents).toEqual([]);
  });

  it('replays 150 seconds of a held passenger, its fines and all dispatch state byte for byte', () => {
    const s = fresh();
    service(s, 1);
    devSpawnConsistOnEdge(s, edge(s, 'M1'), 'shunter', 1);
    run(s, 50);
    const json = serializeRuntimeSnapshot(s);
    const saved = restoreRuntimeSnapshot(json, s.map);
    const history = new RewindHistory();
    history.reset(s);
    for (let i = 0; i < 150; i++) { run(s, 1); history.capture(s); }
    const end = serializeRuntimeSnapshot(s);
    expect(s.economy!.totals.mainlineDelayPenalty).toBeGreaterThan(0);
    let restoring = s;
    for (let i = 0; i < 10; i++) restoring = history.rewind(restoring)!;
    expect(serializeRuntimeSnapshot(restoring)).toBe(json);
    for (const copy of [restoring, saved]) {
      run(copy, 150);
      expect(serializeRuntimeSnapshot(copy)).toBe(end);
    }
    const old = JSON.parse(exportSaveJson(fresh()));
    delete old.serviceClock;
    const upgraded = importSaveJson(JSON.stringify(old));
    expect(upcomingTrips(upgraded)).toEqual(upcomingTrips(fresh()));
  });
});
