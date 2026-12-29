import { siteId } from './yokkaichi';
import type { ExternalTrainNotice, SimState, YardMapData } from './types';
import { createMapCache } from './mapCache';
import { listPortalConnections } from './topology';
import { getRailNetwork } from './railTopology';
import { postLedger } from './economy';

export type ServiceClass = 'limited_express' | 'rapid' | 'local_passenger' | 'mainline_freight';
export type StopBehavior = 'platform_dwell' | 'pass_through' | 'yard_work';

export interface Route {
  routeId: string;
  shortName: string;
  serviceClass: ServiceClass;
  priorityRank: number;
}
export interface StopTime {
  stopId: string;
  stopSequence: number;
  scheduledArrivalSec: number;
  scheduledDepartureSec: number;
  stopBehavior: StopBehavior;
  minDwellSec: number;
  preferredPlatformEdgeId?: string;
  platformRole?: 'passenger_platform';
}
export interface Trip {
  tripId: string;
  route: Route;
  serviceId: string;
  trainNumber: string;
  entryPortalNodeId: string;
  exitPortalNodeId: string;
  scheduledEntrySec: number;
  scheduledExitSec: number;
  stopTimes: StopTime[];
}
export interface ServiceClock {
  sequence: number;
  seed: number;
  completed: number;
  onTime: number;
  worstDelaySec: number;
  missed: number;
  deferredFreight?: { slot: number; count: number; retryAt: number; reason: string };
}

export const serviceNames: Record<ServiceClass, string> = {
  limited_express: '特急南紀', rapid: '快速みえ', local_passenger: '普通', mainline_freight: '货物',
};
export const priorityRank: Record<ServiceClass, number> = {
  limited_express: 4, rapid: 3, local_passenger: 2, mainline_freight: 1,
};
export const protectionSec = 90;
export const delayGraceSec = 20;
export const penaltyCap = 20000;
const penaltyPer30: Record<ServiceClass, number> = {
  limited_express: 3000, rapid: 2000, local_passenger: 1000, mainline_freight: 0,
};

export function initServiceClock(state: SimState) {
  if (!state.serviceClock) {
    let seed = 17;
    for (const char of siteId(state.map)) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
    state.serviceClock = { sequence: 0, seed, completed: 0, onTime: 0, worstDelaySec: 0, missed: 0 };
  }
  const profile = state.map.trafficProfile;
  if (profile?.clockface && (!Number.isFinite(state.nextThroughTrainSec) || state.nextThroughTrainSec <= 0)) {
    state.nextThroughTrainSec = state.simTimeSec + (profile.firstServiceSec ?? profile.throughTrainIntervalSec ?? 0);
  }
  return state.serviceClock;
}

export interface TripInput {
  tripId: string;
  trainNumber: string;
  serviceClass: ServiceClass;
  entryPortalNodeId: string;
  exitPortalNodeId: string;
  scheduledEntrySec: number;
  stopBehavior: StopBehavior;
  preferredPlatformEdgeId?: string;
  scheduledArrivalSec?: number;
  scheduledDepartureSec?: number;
  scheduledExitSec?: number;
  minDwellSec?: number;
}

export function createTrip(map: YardMapData, input: TripInput): Trip {
  const { serviceClass: cls, scheduledEntrySec: entry, stopBehavior, entryPortalNodeId, exitPortalNodeId } = input;
  const stop = stopBehavior === 'platform_dwell';
  const local = cls === 'local_passenger';
  const dwell = stop ? input.minDwellSec ?? (cls === 'limited_express' ? 50 : 40) : 0;
  const kansai = map.trafficProfile?.clockface === 'kansai';
  const name = map.trafficProfile?.clockface === 'oakridge' && cls !== 'mainline_freight'
    ? '干线客车' : serviceNames[cls];
  const southbound = kansai && listPortalConnections(map).find((p) => p.nodeId === entryPortalNodeId)?.role === 'inbound';
  const preferred = input.preferredPlatformEdgeId ?? (kansai && stop
    ? map.edges.find((e) => e.code === (southbound ? 'M4-2' : 'M6-2'))?.id : undefined);
  const runIn = (southbound ? 54 : 67) + (local ? 5 : 0);
  const arrival = input.scheduledArrivalSec ?? entry + (kansai ? runIn : 32);
  const departure = input.scheduledDepartureSec ?? arrival + (stop ? dwell + 10 : 0);
  const exit = input.scheduledExitSec ?? departure + (kansai ? (southbound ? 95 : 52) : 48);
  if (![entry, arrival, departure, exit, dwell].every(Number.isFinite) ||
      arrival < entry || departure < arrival || exit < departure || dwell < 0) throw new Error('运行图时刻无效');
  const row = (stopId: string, stopSequence: number, at: number): StopTime => ({
    stopId, stopSequence, scheduledArrivalSec: at, scheduledDepartureSec: at,
    stopBehavior: 'pass_through', minDwellSec: 0,
  });
  const station: StopTime = {
    ...row(map.id, 2, arrival), scheduledDepartureSec: departure, stopBehavior, minDwellSec: dwell,
    ...(stop ? { platformRole: 'passenger_platform', preferredPlatformEdgeId: preferred } : {}),
  };
  return {
    tripId: input.tripId, serviceId: 'daily', trainNumber: input.trainNumber,
    route: { routeId: map.id + '/' + cls, shortName: name, serviceClass: cls, priorityRank: priorityRank[cls] },
    entryPortalNodeId, exitPortalNodeId, scheduledEntrySec: entry, scheduledExitSec: exit,
    stopTimes: [row(entryPortalNodeId, 1, entry), station, row(exitPortalNodeId, 3, exit)],
  };
}

// The simulation begins at 08:00. A service day may run past 24:00:00.
export function gtfsTime(seconds: number) {
  const t = Math.floor(seconds) + 8 * 3600;
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
    .map((n) => String(n).padStart(2, '0')).join(':');
}

export function gtfsRows(trip: Trip) {
  return {
    route: { route_id: trip.route.routeId, route_short_name: trip.route.shortName, route_type: 2 },
    trip: { route_id: trip.route.routeId, service_id: trip.serviceId, trip_id: trip.tripId, trip_short_name: trip.trainNumber },
    stopTimes: trip.stopTimes.map((v) => ({
      trip_id: trip.tripId, stop_id: v.stopId, stop_sequence: v.stopSequence,
      arrival_time: gtfsTime(v.scheduledArrivalSec), departure_time: gtfsTime(v.scheduledDepartureSec),
      pickup_type: v.stopBehavior === 'platform_dwell' ? 0 : 1,
      drop_off_type: v.stopBehavior === 'platform_dwell' ? 0 : 1,
    })),
  };
}

const templates = createMapCache<ReturnType<typeof compileTemplates>>();
function compileTemplates(map: YardMapData) {
  const ports = listPortalConnections(map);
  const main = ports.filter((p) => p.edge.trackType === 'mainline');
  if (map.trafficProfile?.clockface === 'kansai') {
    const south = main.find((p) => p.edge.code === 'M8');
    const northIn = main.find((p) => p.role === 'inbound');
    const northOut = main.find((p) => p.role === 'outbound');
    if (!south || !northIn || !northOut) throw new Error('关西本线客运出入口不完整');
    return [[south.nodeId, northOut.nodeId], [northIn.nodeId, south.nodeId]];
  }
  const west = main.find((p) => p.direction === 'west');
  const east = main.find((p) => p.direction === 'east');
  if (!west || !east) throw new Error('直通班次需要东西两端出入口');
  return [[west.nodeId, east.nodeId], [east.nodeId, west.nodeId]];
}

const pattern: ServiceClass[] = [
  'mainline_freight', 'limited_express', 'rapid', 'local_passenger',
  'limited_express', 'rapid', 'local_passenger', 'mainline_freight',
];

export function nextFreightSlot(after: number) {
  let slot = after + 1;
  while (pattern[slot % pattern.length] !== 'mainline_freight') slot++;
  return slot;
}

export function clockfaceTrip(state: SimState, number: number, entry: number) {
  const map = state.map, profile = map.trafficProfile!;
  let ports = templates.get(map);
  if (!ports) {
    ports = compileTemplates(map);
    templates.set(map, ports);
  }
  const jp = profile.clockface === 'kansai';
  const cls = jp ? pattern[number % pattern.length] : 'rapid';
  // Freight paths run in the opposite phase to the passenger rotation.
  const [from, to] = ports[(number + (jp && cls !== 'mainline_freight' ? 1 : 0)) % 2];
  const dwell = jp && cls !== 'mainline_freight' && !(cls === 'rapid' && profile.rapidPassThrough && number % 2);
  const sequence = number + 1;
  const prefix = jp ? serviceNames[cls] : 'K';
  const serial = cls === 'mainline_freight' ? 8000 + sequence : sequence;
  const variation = (Math.imul(sequence, 1664525) + (state.serviceClock?.seed ?? 0)) >>> 0;
  return createTrip(map, {
    tripId: 'clock/' + sequence, trainNumber: prefix + serial, serviceClass: cls,
    entryPortalNodeId: from, exitPortalNodeId: to, scheduledEntrySec: entry,
    stopBehavior: dwell ? 'platform_dwell' : 'pass_through',
    minDwellSec: (cls === 'limited_express' ? 45 : 35) + variation % 11,
  });
}

/** The opening freight may precede the regular clockface slots. */
export function nextServiceTime(entry: number, interval: number) {
  return (Math.floor(entry / interval) + 1) * interval;
}

export function upcomingTrips(state: SimState, horizonSec = 1200) {
  const profile = state.map.trafficProfile;
  const interval = profile?.throughTrainIntervalSec ?? 0;
  const trips: Trip[] = [];
  if (!profile?.clockface || interval <= 0) return trips;
  const index = state.serviceClock?.sequence ?? 0;
  let entry = state.nextThroughTrainSec;
  while (entry <= state.simTimeSec + horizonSec) {
    trips.push(clockfaceTrip(state, index + trips.length, entry));
    entry = nextServiceTime(entry, interval);
  }
  const deferred = state.serviceClock?.deferredFreight;
  if (deferred && deferred.retryAt <= state.simTimeSec + horizonSec) {
    trips.push(clockfaceTrip(state, deferred.slot, deferred.retryAt));
    trips.sort((a, b) => a.scheduledEntrySec - b.scheduledEntrySec);
  }
  return trips;
}

export function tripForNotice(state: SimState, n: ExternalTrainNotice) {
  return n.trip ?? createTrip(state.map, {
    tripId: n.id, trainNumber: n.trainNumber, serviceClass: n.isPassenger ? 'rapid' : 'mainline_freight',
    scheduledEntrySec: n.spawnAtSec, entryPortalNodeId: n.entryPortalNodeId, exitPortalNodeId: n.exitPortalNodeId,
    stopBehavior: n.kind === 'through_pass' ? 'pass_through' : 'yard_work',
  });
}

export function delayPenalty(cls: ServiceClass, seconds: number) {
  const chargeable = Math.max(0, Math.floor(seconds + 1e-6) - delayGraceSec);
  return Math.min(penaltyCap, Math.round(chargeable * penaltyPer30[cls] / 30));
}

/** Bill only increases of the largest deviation across entry, station and
 * exit. An existing delay carried into the next checkpoint is never rebilled. */
export function updateTripDelay(state: SimState, n: ExternalTrainNotice) {
  const trip = n.trip;
  if (!trip || !n.isPassenger) return;
  const now = state.simTimeSec;
  const stop = trip.stopTimes[1];
  const delay = Math.max(0, (n.actualEntrySec ?? now) - trip.scheduledEntrySec,
    (n.actualArrivalSec ?? now) - stop.scheduledArrivalSec,
    (n.actualDepartureSec ?? now) - stop.scheduledDepartureSec,
    (n.actualExitSec ?? now) - trip.scheduledExitSec, n.delaySec ?? 0);
  n.delaySec = Math.floor(delay + 1e-6);
  const due = delayPenalty(trip.route.serviceClass, n.delaySec);
  const extra = due - (n.delayPenalty ?? 0);
  if (extra <= 0) return;
  postLedger(state, 'mainlineDelayPenalty', -extra, n.trainNumber);
  n.delayPenalty = due;
}

export function finishTrip(state: SimState, n: ExternalTrainNotice, missed = false) {
  if (!n.trip || !n.isPassenger || n.actualExitSec != null) return;
  n.actualExitSec = state.simTimeSec;
  updateTripDelay(state, n);
  const clock = initServiceClock(state);
  if (missed) clock.missed++;
  else clock.completed++;
  if (!missed && (n.delaySec ?? 0) <= delayGraceSec) clock.onTime++;
  clock.worstDelaySec = Math.max(clock.worstDelaySec, n.delaySec ?? 0);
}

export function platformLimits(map: YardMapData, id: string) {
  const net = getRailNetwork(map);
  const b = net.berths.get(id);
  if (!b?.roles.includes('passenger_platform')) return;
  // Retain room for either exit signal and the complete rear body.
  let lo = b.sMin + 1, hi = b.sMax - 1;
  for (const sig of map.signals) {
    if (sig.edgeId !== id) continue;
    if (sig.direction === 1) hi = Math.min(hi, sig.s - 5);
    else lo = Math.max(lo, sig.s + 5);
  }
  return hi > lo ? { lo, hi } : undefined;
}
