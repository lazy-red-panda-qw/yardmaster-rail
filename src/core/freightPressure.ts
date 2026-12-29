import { resourceView } from './dispatch';
import { getRailNetwork, receivingPool } from './railTopology';
import type { SimState } from './types';

export const FREIGHT_RETRY_SEC = 30;

// Only the background generator yields. A pre-existing order, a requested
// pickup, or an explicitly injected stress train must still be serviceable.
export function freightPressure(state: SimState) {
  const waiting = state.externalTrains.filter((n) => !n.isPassenger && n.kind !== 'outbound_pickup' &&
    (n.status === 'awaiting_clearance' || n.status === 'scheduled' &&
      (n.admissionHoldReason || (n.trip?.scheduledEntrySec ?? n.spawnAtSec) <= state.simTimeSec))).length;
  if (waiting >= 3) return '站外货车等待 ' + waiting + ' 列';
  const net = getRailNetwork(state.map);
  const berths = net.pools.get(receivingPool)?.berths;
  if (!berths?.length) return;
  const view = state.dispatch && resourceView(net.graph, state.dispatch);
  const busy = berths.filter((b) => view?.berth('', b.berthId).length ||
    state.consists.some((c) => !c.dispatched && c.chain.some((s) => s.edgeId === b.edgeId))).length;
  if (busy / berths.length >= 0.85) return '货运到发线占用 ' + busy + '/' + berths.length;
}
