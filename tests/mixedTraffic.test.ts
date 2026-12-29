import { expect, it } from 'vitest';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import {
  RewindHistory, acceptContract, accrueDwell, callMainlinePickup, commandGrantExternalClearance,
  commandUncoupleInPlace, createSimulationState, dailyRent, enqueueTask, exportSaveJson, importSaveJson,
  parseMapJson, postLedger, restoreRuntimeSnapshot, scheduleExternalTrain, serializeRuntimeSnapshot,
  stepSimulation,
} from '../src/core';

const fresh = () => createSimulationState(parseMapJson(JSON.stringify(yokkaichi)));

it('prices the real six-car refinery turn against its revenue and preserves old contract terms', () => {
  const s = fresh();
  s.nextThroughTrainSec = 100000;
  const order = s.contracts.find((o) => o.cargoType === 'fuel' && o.kind === 'outbound')!;
  expect(order.demurrageRate).toBe(1500);
  expect(acceptContract(s, order.id).ok).toBe(true);
  const incoming = s.externalTrains.at(-1)!;
  expect(commandGrantExternalClearance(s, incoming.id).ok).toBe(true);
  const old = JSON.parse(exportSaveJson(s));
  for (const o of old.contracts) delete o.demurrageRate;
  const loaded = importSaveJson(JSON.stringify(old));
  const legacy = loaded.contracts.find((o) => o.id === order.id)!;
  expect(legacy.demurrageRate).toBe(360);
  const offer = loaded.contracts.find((o) => o.status === 'available')!;
  expect(offer.demurrageRate).toBe(1500);
  offer.handshakeSec = 0;
  loaded.simTimeSec = 3600 + offer.freeTimeSec!;
  accrueDwell(loaded, offer, 3600, 1);
  expect(loaded.economy!.totals.demurrageCost).toBe(1500);

  const wait = (done: () => boolean) => {
    for (let i = 0; i < 3600 && !done(); i++) stepSimulation(s, 0.25);
    expect(done()).toBe(true);
  };
  wait(() => incoming.status === 'completed');
  const cut = s.consists.find((c) => c.vehicles.some((v) => v.contractId === order.id))!;
  const loco = s.consists[1];
  expect(cut.vehicles).toHaveLength(6);
  expect(loco.vehicles[0].modelId).toBe('JNR_DE10');
  const task = (action: Parameters<typeof enqueueTask>[2]) => {
    expect(enqueueTask(s, loco.id, action)).not.toBeNull();
    wait(() => !loco.tasks.length);
  };
  task({ type: 'couple', targetConsistId: cut.id, preferredEnd: 'east', label: '挂空车' });
  task({ type: 'move', targetEdgeId: order.targetPlatformEdgeId!, targetS: 163, label: '装车' });
  wait(() => order.status === 'ready_for_pickup');
  task({ type: 'move', targetEdgeId: 'E_37', targetS: 154, label: '送回 Y15' });
  expect(commandUncoupleInPlace(s, loco.id, 0).ok).toBe(true);
  task({ type: 'move', targetEdgeId: 'E_100', targetS: 95, label: '调机返回' });
  expect(callMainlinePickup(s, order.id).ok).toBe(true);
  const pickup = s.externalTrains.at(-1)!;
  expect(commandGrantExternalClearance(s, pickup.id).ok).toBe(true);
  wait(() => pickup.status === 'completed');
  expect(order.status).toBe('completed');
  const e = s.economy!;
  const gross = e.totals.freightRevenue + e.totals.surcharge + e.totals.onTimeBonus;
  const leasedCost = e.fuelCost + dailyRent(1000) * s.simTimeSec / 86400;
  console.log('[3B refinery]', JSON.stringify({ seconds: s.simTimeSec, gross, fuel: e.fuelCost, leasedCost }));
  expect(leasedCost).toBeGreaterThan(1200);
  expect(leasedCost).toBeLessThan(3500);
  expect(leasedCost / gross).toBeGreaterThan(0.02);
  expect(dailyRent(2600)).toBeGreaterThan(dailyRent(1000));
  expect(s.incidents).toEqual([]);
  const before = e.totals.transitFee;
  for (let i = 0; i < 140; i++) postLedger(s, 'transitFee', i + 1, '列车 ' + i);
  expect(e.entries).toHaveLength(120);
  expect(e.totals.transitFee - before).toBe(140 * 141 / 2);
}, 60000);

it('sustains clockface services plus the 3A opposing traffic and real orders for two hours', () => {
  const s = fresh();
  const portals = s.map.nodes.filter((n) => n.kind === 'portal');
  const entries = portals.filter((p) => p.portalConfig?.role !== 'outbound');
  const exits = portals.filter((p) => p.portalConfig?.role !== 'inbound');
  const orders = s.contracts.filter((o) => o.status === 'available').slice(0, 4);
  expect(new Set(orders.map((o) => o.flow))).toEqual(new Set(['unit_cycle', 'mixed_manifest', 'transit_reblock']));
  let through = 0, arrivals = 0, maxWait = 0, nextThrough = 5, nextDrop = 35;
  const sizes: number[] = [], samples: number[] = [];
  let lastDeparted = 0;
  const unique = new Map<string, string>();
  const history = new RewindHistory();
  for (let step = 0; step < 28800; step++) {
    const t = s.simTimeSec;
    if (t >= nextThrough) {
      nextThrough = t + 90;
      const entry = entries[through % entries.length];
      const choices = exits.filter((p) => entry.portalConfig!.direction !== p.portalConfig!.direction);
      scheduleExternalTrain(s, {
        kind: 'through_pass', label: '高压直通' + through, entryPortalNodeId: entry.id,
        exitPortalNodeId: choices[through % choices.length].id, delaySec: 0,
        isPassenger: through % 2 === 0, requireManualClearance: false,
      });
      through++;
    }
    if (t >= nextDrop && arrivals < orders.length) {
      nextDrop = t + 240;
      expect(acceptContract(s, orders[arrivals++].id).ok).toBe(true);
    }
    if (step % 8 === 0) {
      for (const n of s.externalTrains) {
        if (n.status === 'awaiting_clearance') commandGrantExternalClearance(s, n.id);
        if (n.automaticService && !unique.has(n.id)) unique.set(n.id, n.trainNumber);
      }
    }
    const stamp = performance.now();
    stepSimulation(s, 0.25);
    samples.push(performance.now() - stamp);
    for (const dl of s.activeDeadlocks ?? []) maxWait = Math.max(maxWait, dl.durationSec);
    if ((step + 1) % 7200 === 0) {
      const snap = serializeRuntimeSnapshot(s);
      const bytes = new TextEncoder().encode(snap).length;
      const times = [...samples].sort((a, b) => a - b);
      const percentile = (p: number) => Number(times[Math.floor(times.length * p)].toFixed(3));
      sizes.push(bytes);
      console.log('[3B Yokkaichi]', JSON.stringify({
        minutes: (step + 1) / 240, through, dispatched: s.dispatchedCount,
        clock: s.serviceClock, queued: s.externalTrains.filter((n) => n.status === 'scheduled').length,
        incidents: s.incidents.length, maxWait, bytes, p50ms: percentile(0.5), p95ms: percentile(0.95),
      }));
      expect(s.incidents).toEqual([]);
      const mostRecent = Math.max(...s.externalTrains.map((n) => n.actualExitSec ?? 0));
      expect(mostRecent).toBeGreaterThan(lastDeparted);
      lastDeparted = mostRecent;
      expect(maxWait).toBeLessThan(30);
      expect(s.serviceClock!.missed).toBe(0);
      expect(s.externalTrains.filter((n) => n.status === 'completed').length).toBeLessThanOrEqual(30);
      expect(s.economy!.entries.length).toBeLessThanOrEqual(120);
      if (step === 7199) {
        expect(s.externalTrains.filter((n) => n.kind === 'inbound_dropoff' && n.status === 'completed')).toHaveLength(4);
        expect(s.serviceClock!.completed).toBeGreaterThanOrEqual(4);
        expect(s.dispatchedCount).toBeGreaterThanOrEqual(20);
      }
    }
  }
  expect(s.serviceClock!.completed).toBeGreaterThanOrEqual(14);
  expect(new Set(unique.values()).size).toBe(unique.size);
  expect(Math.max(...sizes.slice(1)) - Math.min(...sizes.slice(1))).toBeLessThan(24576);
  expect(Math.max(...sizes)).toBeLessThan(140000);
  // Stop injecting test trains. Resume the actual schedule from the two-hour snapshot.
  const start = serializeRuntimeSnapshot(s);
  history.reset(s);
  for (let second = 0; second < 150; second++) {
    for (let i = 0; i < 4; i++) stepSimulation(s, 0.25);
    history.capture(s);
  }
  let rewind = s;
  for (let i = 0; i < 10; i++) rewind = history.rewind(rewind)!;
  expect(serializeRuntimeSnapshot(rewind)).toBe(start);
  for (const restored of [restoreRuntimeSnapshot(start, s.map), rewind]) {
    for (let i = 0; i < 600; i++) stepSimulation(restored, 0.25);
    expect(serializeRuntimeSnapshot(restored)).toBe(serializeRuntimeSnapshot(s));
  }
}, 180000);
