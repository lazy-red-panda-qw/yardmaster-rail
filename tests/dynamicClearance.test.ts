import { describe, expect, it } from 'vitest';
import { traversalTimeSec } from '../src/core/dispatch';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import {
  clearanceWindowSec, clockfaceTrip, createSimulationState, getEdgeCode, listPortalConnections,
  parseMapJson, scheduleExternalTrain, stepSimulation, type Consist,
} from '../src/core';

describe('per-movement throat clearance', () => {
  it('keeps parked and active signals identical across batched simulation substeps', () => {
    const bulk = createSimulationState(parseMapJson(JSON.stringify(jr)));
    const fine = createSimulationState(bulk.map);
    for (const time of [0, 209, 360]) {
      for (const s of [bulk, fine]) {
        s.simTimeSec = time;
        if (time === 0) s.signals[s.map.signals[0].id].commandedOpen = true;
      }
      for (let i = 0; i < 20; i++) {
        stepSimulation(bulk, 0.25);
        for (let j = 0; j < 5; j++) stepSimulation(fine, 0.05);
        expect(bulk.signals).toEqual(fine.signals);
        expect(bulk.lockedRoutes).toEqual(fine.lockedRoutes);
      }
    }
  });

  it('includes acceleration, cruise and braking for a downstream speed reduction', () => {
    const leg = { distanceM: 75, limitMps: 5, accelerationMps2: 1 };
    expect(traversalTimeSec([leg], 0, 1)).toBeCloseTo(17.5);
    expect(traversalTimeSec([leg], 5, 1)).toBeCloseTo(15);
    expect(traversalTimeSec([leg, { ...leg, limitMps: 2 }], 5, 1)).toBeCloseTo(15 - 10.5 / 5 + 3 + 75 / 2);
  });

  it.each(['M8', 'SH1'])('distinguishes two approaches with the same 75-second gap from %s', (code) => {
    const s = createSimulationState(parseMapJson(JSON.stringify(jr)));
    s.nextThroughTrainSec = 100000;
    const trip = clockfaceTrip(s, 1, 75);
    const passenger = scheduleExternalTrain(s, { kind: 'through_pass', trip, label: trip.trainNumber });
    const freight = scheduleExternalTrain(s, {
      kind: 'through_pass', entryPortalNodeId: listPortalConnections(s.map).find((p) => p.edge.code === code)!.nodeId,
      exitPortalNodeId: trip.exitPortalNodeId, label: '窗口试验', delaySec: 0,
    });
    stepSimulation(s, 0.05);
    if (code === 'M8') {
      expect(freight.status).toBe('active');
      const c = s.consists.find((v) => v.id === freight.consistId)!;
      const steps = c.activeRoute!.legs[0].steps;
      const last = steps.findIndex((step) => getEdgeCode(s.map, step.edgeId) === 'M6-2');
      expect(last).toBeGreaterThan(0);
      const time = clearanceWindowSec(s, c, steps, last);
      expect(time).toBeGreaterThanOrEqual(38);
      expect(time).toBeLessThan(75);
      const preparing: Consist = { ...c, charging: { start: s.simTimeSec, seconds: 12, initialKpa: 100 } };
      expect(clearanceWindowSec(s, preparing, steps, last)).toBeCloseTo(time + 12);
      const heavy = { ...c, speed: 0, vehicles: [...c.vehicles, ...c.vehicles.slice(1)] };
      expect(clearanceWindowSec(s, heavy, steps, last)).toBeGreaterThan(75);
      expect(clearanceWindowSec(s, heavy, steps)).toBeLessThanOrEqual(110);
    } else {
      expect(freight.admissionHoldReason).toContain('待避高优客车');
      expect(s.lockedRoutes).toEqual([]);
    }
    for (let i = 0; i < 1800; i++) stepSimulation(s, 0.25);
    expect(passenger.status).toBe('completed');
    expect(freight.status).toBe('completed');
    expect(s.serviceClock!.onTime).toBe(1);
    expect(s.incidents).toEqual([]);
  }, 20000);
});
