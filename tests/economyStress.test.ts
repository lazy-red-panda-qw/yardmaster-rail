import { expect, it } from 'vitest';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import {
  acceptContract, commandGrantExternalClearance, createSimulationState, parseMapJson,
  scheduleExternalTrain, serializeRuntimeSnapshot, stepSimulation,
} from '../src/core';

it('runs 30 minutes at Yokkaichi with four actual freight orders and opposing through traffic', () => {
  const map = parseMapJson(JSON.stringify(yokkaichi));
  const state = createSimulationState(map);
  const entries = map.nodes.filter((n) => n.kind === 'portal' && n.portalConfig?.role !== 'outbound');
  const exits = map.nodes.filter((n) => n.kind === 'portal' && n.portalConfig?.role !== 'inbound');
  const orders = state.contracts.filter((o) => o.status === 'available').slice(0, 4);
  expect(new Set(orders.map((o) => o.flow))).toEqual(new Set(['unit_cycle', 'mixed_manifest', 'transit_reblock']));
  let through = 0, arrivals = 0, maxWait = 0, nextThrough = 5, nextDrop = 35;
  const started = performance.now();
  for (let step = 0; step < 7200; step++) {
    const t = state.simTimeSec;
    if (t >= nextThrough) {
      nextThrough = t + 90;
      const entry = entries[through % entries.length];
      const choices = exits.filter((p) => entry.portalConfig!.direction !== p.portalConfig!.direction);
      const exit = choices[through % choices.length];
      scheduleExternalTrain(state, {
        kind: 'through_pass', label: '高压直通' + through,
        entryPortalNodeId: entry.id, exitPortalNodeId: exit.id,
        delaySec: 0, isPassenger: through % 2 === 0, requireManualClearance: false,
      });
      through++;
    }
    if (t >= nextDrop && arrivals < orders.length) {
      nextDrop = t + 240;
      expect(acceptContract(state, orders[arrivals++].id).ok).toBe(true);
    }
    if (step % 8 === 0) {
      for (const n of state.externalTrains) {
        if (n.status === 'awaiting_clearance') commandGrantExternalClearance(state, n.id);
      }
    }
    stepSimulation(state, 0.25);
    for (const dl of state.activeDeadlocks ?? []) maxWait = Math.max(maxWait, dl.durationSec);
  }
  const completed = state.externalTrains.filter((n) => n.kind === 'inbound_dropoff' && n.status === 'completed');
  console.log('[3A Yokkaichi]', JSON.stringify({
    through, arrivals, dispatched: state.dispatchedCount, delivered: completed.length,
    statuses: orders.map((o) => [o.flow, o.status]), incidents: state.incidents.length, maxWait,
    active: state.consists.filter((c) => !c.dispatched && c.externalMission).map((c) =>
      [c.name, c.chain[0].edgeId, c.waitReason, c.pbs?.reason]),
    pending: state.externalTrains.filter((n) => n.kind === 'inbound_dropoff').map((n) => n.admissionHoldReason),
    bytes: new TextEncoder().encode(serializeRuntimeSnapshot(state)).length,
    elapsedMs: performance.now() - started, income: state.economy!.netIncome,
  }));
  expect(through).toBe(20);
  expect(arrivals).toBe(4);
  expect(completed).toHaveLength(4);
  expect(orders.every((o) => o.handshakeSec !== undefined && o.vehicleIds.length === o.carCount)).toBe(true);
  expect(orders.find((o) => o.flow === 'transit_reblock')!.status).toBe('ready_for_pickup');
  expect(state.incidents).toHaveLength(0);
  expect(maxWait).toBeLessThan(30);
}, 90000);
