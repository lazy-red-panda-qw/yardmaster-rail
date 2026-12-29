import {
  checkPortalBlockConflict, pickupPrecheck, serviceConflict, tripForNotice, upcomingTrips,
  type ExternalTrainNotice, type SimState, type Trip,
} from '../core';

export type DeskLayout = 'right' | 'bottom';
export const layoutKey = 'yardmaster.dispatchDock';

export interface Service {
  trip: Trip;
  notice?: ExternalTrainNotice;
  conflict: boolean;
  status?: ReturnType<typeof trainStatus>;
}

export function dispatchBoard(state: SimState, selectedId: string | null) {
  const now = state.simTimeSec;
  const horizon = 900;
  const present: Service[] = [];
  const future: Service[] = [];
  const issued = new Set<string>();
  const add = (trip: Trip, notice?: ExternalTrainNotice) => {
    const service = {
      trip, notice, conflict: serviceConflict(state, trip),
      status: notice && trainStatus(state, notice),
    };
    // A released train retrying a blocked entry is already a live decision.
    if (notice && (notice.status !== 'scheduled' || notice.admissionHoldReason ||
        trip.scheduledEntrySec <= now)) present.push(service);
    else if (trip.scheduledEntrySec > now && trip.scheduledEntrySec <= now + horizon) future.push(service);
  };
  for (const n of state.externalTrains) {
    if (n.status === 'completed') continue;
    const trip = tripForNotice(state, n);
    issued.add(trip.tripId);
    add(trip, n);
  }
  for (const trip of upcomingTrips(state, horizon)) {
    if (!issued.has(trip.tripId)) add(trip);
  }
  const awaiting = (s: Service) => Number(s.notice?.status === 'awaiting_clearance');
  present.sort((a, b) => awaiting(b) - awaiting(a));
  future.sort((a, b) => a.trip.scheduledEntrySec - b.trip.scheduledEntrySec);
  const rows = [...present, ...future];
  const selected = rows.find(s => s.trip.tripId === selectedId) ?? rows[0];
  const nextPassenger = future.find(s => s.trip.route.serviceClass !== 'mainline_freight');
  const alerts = rows.filter(s => s.conflict || s.notice?.delayPenalty);
  return { present, future, selected, nextPassenger, alerts };
}

export type DispatchBoard = ReturnType<typeof dispatchBoard>;

export function trainStatus(state: SimState, t: ExternalTrainNotice) {
  const live = t.consistId ? state.consists.find(c => c.id === t.consistId && !c.dispatched) : undefined;
  const waiting = t.status === 'awaiting_clearance';
  const block = waiting ? checkPortalBlockConflict(state, t.entryPortalNodeId, t.id) : undefined;
  const entering = live?.externalMission?.phase === 'entering_yard';
  const editable = (waiting || entering) && t.kind === 'inbound_dropoff';
  const end = live?.externalMission?.preferredCoupleEnd ?? t.preferredCoupleEnd ?? 'auto';
  const pickup = (waiting || entering) && t.kind === 'outbound_pickup' ? pickupPrecheck(state, t, end) : undefined;
  const reason = pickup?.reason || block?.reason;
  return { live, waiting, block, editable, end, pickup, reason, canGrant: waiting && !block?.blocked && !reason };
}

// Keep the marker at its actual time, shifting only the label at either boundary.
export function placeTrips(services: Service[], now: number, width: number) {
  const size = Math.min(width, width < 880 ? 146 : 174);
  const ends: number[] = [];
  return services.map(service => {
    const x = width * (service.trip.scheduledEntrySec - now) / 900;
    const left = Math.max(0, Math.min(width - size, x - 8));
    let lane = ends.findIndex(e => e + 4 <= left);
    if (lane === -1) lane = ends.length;
    ends[lane] = left + size;
    return { service, x, left, lane, size };
  });
}
