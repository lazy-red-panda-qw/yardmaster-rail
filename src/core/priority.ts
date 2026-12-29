import { compileMapEdges, computeConsistLength, evaluateConsistGeometry } from './geometry';
import { computeConsistPhysics, computeTractionAccelMps2 } from './rollingStock';
import { transitionRoute } from './trackwork';
import { getEdgeMinCurveRadiusM } from './topology';
import { findPath, traversalTimeSec, type MotionSection } from './dispatch';
import { createMapCache } from './mapCache';
import { getRailNetwork, portalTarget, passagePool } from './railTopology';
import { getExitNodeId, buildMapLookups, resolvePortalConnection, getRouteLockedEdgeIds } from './topology';
import { platformLimits, protectionSec, upcomingTrips, type Trip } from './servicePlan';
import type { Consist, RouteStep, SimState, YardMapData } from './types';

export interface ServicePath {
  inbound: RouteStep[];
  outbound: RouteStep[];
  platform?: string;
  direction: 1 | -1;
}

const pathCache = createMapCache<Map<string, ServicePath | null>>();

/** Compile timetable paths independently of live switch settings. Only a
 * platform connected at both ends in the running direction can be selected. */
export function servicePath(map: YardMapData, trip: Trip): ServicePath | null {
  const stop = trip.stopTimes[1];
  const key = JSON.stringify([trip.entryPortalNodeId, trip.exitPortalNodeId, stop.stopBehavior, stop.preferredPlatformEdgeId]);
  let paths = pathCache.get(map);
  if (!paths) { paths = new Map(); pathCache.set(map, paths); }
  if (paths.has(key)) return paths.get(key)!;
  const net = getRailNetwork(map);
  const entry = resolvePortalConnection(map, trip.entryPortalNodeId);
  if (!entry || entry.role === 'outbound') return null;
  const start = { nodeId: entry.nodeId, firstEdgeId: entry.edgeId };
  const exit = portalTarget(trip.exitPortalNodeId, 0);
  const steps = (p: { sections: { edgeId: string; direction: 1 | -1 }[] }) =>
    p.sections.filter((s) => buildMapLookups(map).edgeMap.has(s.edgeId)).map((s) => ({ edgeId: s.edgeId, dir: s.direction }));
  let selected: ServicePath | null = null;
  if (stop.stopBehavior === 'platform_dwell') {
    const places = net.pools.get(passagePool)?.berths ?? [];
    const candidates = places.filter((b) => b.roles.includes('passenger_platform') &&
      (!stop.preferredPlatformEdgeId || b.edgeId === stop.preferredPlatformEdgeId));
    for (const b of candidates) {
      const limits = platformLimits(map, b.edgeId);
      if (!limits) continue;
      const first = findPath(net.graph, { start, target: {
        poolId: b.poolId, role: 'passenger_platform',
        entries: b.entryDirections.map((direction) => ({ berthId: b.berthId, direction })),
      } });
      if (!first) continue;
      const dir = first.sections.at(-1)!.direction;
      const e = buildMapLookups(map).edgeMap.get(b.edgeId)!;
      const second = findPath(net.graph, {
        start: { nodeId: getExitNodeId(e, dir), incomingEdgeId: b.edgeId }, target: exit,
      });
      if (!second) continue;
      selected = { inbound: steps(first), outbound: steps(second), platform: b.edgeId, direction: dir };
      break;
    }
  } else {
    const plan = findPath(net.graph, { start, target: exit });
    if (plan) selected = { inbound: steps(plan), outbound: [], direction: entry.inwardDir };
  }
  paths.set(key, selected);
  return selected;
}

function resources(map: YardMapData, steps: RouteStep[]) {
  const edges = buildMapLookups(map).edgeMap;
  const net = getRailNetwork(map);
  const result = new Set<string>();
  for (const s of steps) {
    const e = edges.get(s.edgeId);
    if (!e) continue;
    result.add('edge/' + e.id);
    const node = getExitNodeId(e, s.dir);
    result.add('node/' + node);
    const corridor = net.corridorByEdge.get(e.id);
    if (corridor?.bidirectionalBottleneck) result.add('corridor/' + corridor.corridorId);
    if (e.clearanceGroupId) result.add('clearance/' + e.clearanceGroupId);
  }
  return result;
}

function intersects(keys: Set<string>, other: Set<string>) {
  for (const key of other) if (keys.has(key)) return true;
  return false;
}

export const MAX_CLEARANCE_SEC = 110;

/** Time until the rear clears the last shared edge/turnout. A diverging
 * movement holds its limit until the whole train has crossed the points. */
export function clearanceWindowSec(state: SimState, c: Consist, steps: RouteStep[], last = steps.length - 1) {
  const tracks = compileMapEdges(state.map);
  const lookups = buildMapLookups(state.map);
  const physics = computeConsistPhysics(c.vehicles, state);
  const reverse = c.activeRoute?.legs[c.activeRoute.currentLegIndex]?.directionMode === 'reverse';
  const geo = reverse ? evaluateConsistGeometry(c, tracks) : undefined;
  const lead = geo?.tailEdgeId ?? c.chain[0].edgeId;
  const start = Math.max(0, steps.findIndex((s) => s.edgeId === lead));
  const sections: MotionSection[] = [];
  const length = computeConsistLength(c.vehicles);
  let slowM = 0, slowLimit = Infinity;
  for (let i = start; i <= last; i++) {
    const step = steps[i], next = steps[i + 1];
    const comp = tracks[step.edgeId];
    const node = lookups.nodeMap.get(getExitNodeId(comp.edge, step.dir));
    const turn = next && node?.kind === 'switch' ? transitionRoute(node, step.edgeId, next.edgeId) : undefined;
    const limit = Math.min(physics.structuralMaxSpeedMps,
      getRailNetwork(state.map).segments.edges.get(step.edgeId)!.speedMps,
      c.controlMode === 'external_ai' ? Infinity : (reverse ? 20 : 35) / 3.6);
    const s = i === start ? (geo?.tailS ?? c.headS) : step.dir === 1 ? 0 : comp.length;
    const distance = Math.max(0, step.dir === 1 ? comp.length - s : s);
    const add = (distanceM: number, limitMps: number) => {
      if (distanceM > 0) sections.push({ distanceM, limitMps,
        accelerationMps2: computeTractionAccelMps2(physics, limitMps * 0.7,
          (comp.edge.gradePermille ?? 0) * step.dir, getEdgeMinCurveRadiusM(comp)) });
    };
    const restricted = Math.min(slowM, distance);
    add(restricted, Math.min(limit, slowLimit));
    add(distance - restricted, limit);
    slowM -= restricted;
    if (turn?.maxSpeedKmh) {
      slowM = length;
      slowLimit = turn.maxSpeedKmh / 3.6;
    }
    if (i === last) add(length, Math.min(limit, slowM > 0 ? slowLimit : Infinity));
  }
  const prep = c.charging ? Math.max(0, c.charging.start + c.charging.seconds - state.simTimeSec) : 0;
  const travel = traversalTimeSec(sections, c.speed, physics.serviceDecelMps2 * 0.85);
  return Math.max(38, Math.min(MAX_CLEARANCE_SEC, prep + travel + 20));
}

function protectedTrips(state: SimState) {
  const result = upcomingTrips(state, MAX_CLEARANCE_SEC).filter((t) => t.route.serviceClass !== 'mainline_freight');
  for (const n of state.externalTrains) {
    if (!n.trip || !n.isPassenger || n.status === 'completed' || n.status === 'awaiting_clearance') continue;
    if (n.trip.scheduledEntrySec <= state.simTimeSec + MAX_CLEARANCE_SEC) result.push(n.trip);
  }
  return result;
}

// Keep only resources from the rear of the train onwards. A train waiting
// outside the map cannot claim an exit at the other end of the station.
function protectedSteps(state: SimState, trip: Trip) {
  const path = servicePath(state.map, trip);
  if (!path) return [];
  const n = state.externalTrains.find((v) => v.trip?.tripId === trip.tripId);
  const c = n?.consistId && state.consists.find((v) => v.id === n.consistId);
  if (!c) return path.inbound;
  const stop = trip.stopTimes[1];
  const departure = Math.max(stop.scheduledDepartureSec, (n?.actualArrivalSec ?? state.simTimeSec) + stop.minDwellSec);
  const inbound = n?.actualArrivalSec === undefined ? path.inbound :
    path.platform && c.chain.some((p) => p.edgeId === path.platform) ? path.inbound.slice(-1) : [];
  const planned = departure <= state.simTimeSec + MAX_CLEARANCE_SEC ? inbound.concat(path.outbound) : inbound;
  const i = planned.findIndex((s) => c.chain.some((p) => p.edgeId === s.edgeId));
  return i > 0 ? planned.slice(i) : planned;
}

/** Priority applies at safe berths before commitment. A movement already
 * occupying a passenger approach must be allowed to clear it first. */
export function priorityObstruction(state: SimState, c: Consist, atEntry = false): Trip | undefined {
  const route = c.activeRoute;
  const leg = route?.legs[route.currentLegIndex];
  if (!route || !leg || (!atEntry && Math.abs(c.speed) > 0.05) || c.pbs?.stage === 'locked' || c.portalExit) return;
  const rank = c.externalMission?.priorityRank ?? 1;
  const origin = getRailNetwork(state.map).berths.get(leg.steps[0]?.edgeId);
  if (!atEntry && (!origin || (route.currentLegIndex > 0 && origin.roles.includes('headshunt')))) return;
  const trips = protectedTrips(state).filter((t) => t.route.priorityRank > rank);
  if (!trips.length) return;
  const paths = trips.map((trip) => protectedSteps(state, trip));
  if (!atEntry && paths.some((path) => path.some((s) => c.chain.some((p) => p.edgeId === s.edgeId)))) return;
  // The reversing neck may be the very throat a passenger needs to
  // leave its platform. Check the onward leg before entering that neck.
  const next = route.legs[route.currentLegIndex + 1];
  const byStep = leg.steps.map((step) => resources(state.map, [step]));
  return trips.find((trip, i) => {
    const path = servicePath(state.map, trip);
    if (!path) return false;
    const notice = state.externalTrains.find((n) => n.trip?.tripId === trip.tripId);
    const stop = trip.stopTimes[1];
    const depart = Math.max(stop.scheduledDepartureSec, (notice?.actualArrivalSec ?? 0) + stop.minDwellSec);
    const check = (routeSteps: RouteStep[], time: number) => {
      if (!routeSteps.length) return false;
      const shared = resources(state.map, routeSteps);
      for (let k = byStep.length - 1; k >= 0; k--) {
        if (!intersects(byStep[k], shared)) continue;
        return time - state.simTimeSec < clearanceWindowSec(state, c, leg.steps, k);
      }
      return false;
    };
    const active = paths[i];
    if (check(active.filter((st) => path.inbound.includes(st)), trip.scheduledEntrySec) ||
        check(active.filter((st) => path.outbound.includes(st)), depart)) return true;
    if (!next) return false;
    // Never strand a reversal on the protected platform's only exit.
    if (path.outbound.some((s) => s.edgeId === leg.stopEdgeId)) return true;
    return next.steps.some((s) => s.edgeId === path.platform &&
      active.some((p) => p.edgeId === s.edgeId && p.dir !== s.dir));
  });
}

export function serviceConflict(state: SimState, trip: Trip) {
  if (trip.route.serviceClass === 'mainline_freight') return false;
  const t = state.simTimeSec;
  const notice = state.externalTrains.find((n) => n.trip?.tripId === trip.tripId);
  const outbound = notice?.actualArrivalSec !== undefined;
  if ((outbound ? trip.stopTimes[1].scheduledDepartureSec : trip.scheduledEntrySec) > t + protectionSec) return false;
  const used = resources(state.map, protectedSteps(state, trip));
  for (const c of state.consists) {
    if (c.controlMode === 'external_ai' || c.dispatched || !c.vehicles.some((v) => v.isLocomotive)) continue;
    if (c.chain.some((e) => used.has('edge/' + e.edgeId))) return true;
    if (state.dispatch?.unscheduled.some((o) => o.agentId === c.id &&
        o.conflictGroupIds?.some((g) => used.has(g)))) return true;
  }
  for (const r of state.lockedRoutes) {
    if (r.consistId && r.consistId === notice?.consistId) continue;
    const edges = getRouteLockedEdgeIds(r);
    if (edges.some((id) => used.has('edge/' + id))) return true;
    if ([...Object.entries(r.switchEdgePairs ?? {}), ...Object.entries(r.crossingEdgePairs ?? {})]
      .some(([id, pair]) => edges.includes(pair[0]) && used.has('node/' + id))) return true;
  }
  return false;
}
