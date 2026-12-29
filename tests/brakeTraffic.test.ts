import { expect, it } from 'vitest';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import {
  acceptContract, callMainlinePickup, commandGrantExternalClearance, createSimulationState,
  parseMapJson, scheduleExternalTrain, serializeRuntimeSnapshot, stepSimulation,
} from '../src/core';

it('runs the two-hour Yokkaichi benchmark with an actual transfer pickup and its brake test', () => {
  const map = parseMapJson(JSON.stringify(jr));
  const s = createSimulationState(map);
  const portals = map.nodes.filter((n) => n.kind === 'portal');
  const entries = portals.filter((p) => p.portalConfig?.role !== 'outbound');
  const exits = portals.filter((p) => p.portalConfig?.role !== 'inbound');
  const orders = s.contracts.filter((o) => o.status === 'available').slice(0, 4);
  const transfer = orders.find((o) => o.flow === 'transit_reblock')!;
  let injected = 0, accepted = 0, nextEntry = 5, nextOrder = 35, peak = 0, maxCycle = 0;
  let requested = false, chargingSteps = 0;
  const samples: number[] = [];
  for (let i = 1; i <= 28800; i++) {
    if (s.simTimeSec >= nextEntry) {
      const entry = entries[injected % entries.length];
      const opposite = exits.filter((p) => entry.portalConfig!.direction !== p.portalConfig!.direction);
      scheduleExternalTrain(s, {
        kind: 'through_pass', label: '高压直通' + injected, delaySec: 0,
        entryPortalNodeId: entry.id, exitPortalNodeId: opposite[injected % opposite.length].id,
        isPassenger: injected % 2 === 0, requireManualClearance: false,
      });
      nextEntry = s.simTimeSec + 90;
      injected++;
    }
    if (accepted < orders.length && s.simTimeSec >= nextOrder) {
      expect(acceptContract(s, orders[accepted++].id).ok).toBe(true);
      nextOrder = s.simTimeSec + 240;
    }
    if (!requested && transfer.status === 'ready_for_pickup' &&
        s.externalTrains.some((n) => n.contractId === transfer.id && n.status === 'completed')) {
      expect(callMainlinePickup(s, transfer.id).ok).toBe(true);
      requested = true;
    }
    if ((i - 1) % 8 === 0) for (const n of s.externalTrains) {
      if (n.status === 'awaiting_clearance') commandGrantExternalClearance(s, n.id);
    }
    stepSimulation(s, 0.25);
    for (const c of s.consists) {
      if (!c.charging) continue;
      chargingSteps++;
      expect(s.dispatch!.reservations.some((r) => r.agentId === c.id)).toBe(false);
      expect(s.lockedRoutes.some((r) => r.consistId === c.id)).toBe(false);
    }
    const queue = s.externalTrains.filter((n) => n.status === 'scheduled').length;
    peak = Math.max(peak, queue);
    for (const cycle of s.activeDeadlocks ?? []) maxCycle = Math.max(maxCycle, cycle.durationSec);
    if (i % 7200 === 0) {
      const bytes = new TextEncoder().encode(serializeRuntimeSnapshot(s)).length;
      samples.push(bytes);
      console.log('[4A Yokkaichi]', JSON.stringify({
        minutes: i / 240, injected, dispatched: s.dispatchedCount, peak, queue, chargingSteps,
        incidents: s.incidents.length, maxCycle, clock: s.serviceClock, bytes,
      }));
      expect(transfer.status).toBe('completed');
      expect(chargingSteps).toBeGreaterThan(0);
      expect(s.incidents).toHaveLength(0);
      expect(maxCycle).toBeLessThan(30);
      expect(s.serviceClock!.missed).toBe(0);
    }
  }
  expect(injected).toBe(80);
  expect(s.serviceClock!.completed).toBeGreaterThanOrEqual(14);
  expect(Math.max(...samples.slice(1))).toBeLessThan(105000);
  expect(Math.max(...samples.slice(1)) - Math.min(...samples.slice(1))).toBeLessThan(20000);
}, 180000);
