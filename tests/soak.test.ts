import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  commandToggleSignal,
  computeAllGeometries,
  createSimulationState,
  parseMapJson,
  stepSimulation,
} from '../src/core';

describe('Phase 3.0 headless 2-hour soak stability test', () => {
  it('survives 7200s (2 simulated hours) with periodic through trains, industry cycles & zero NaN/leaks', () => {
    const map = parseMapJson(JSON.stringify(goldenData));
    map.trafficProfile = {
      mode: 'busy_trunk',
      throughTrainIntervalSec: 360,
      allowPassengerThrough: true,
    };
    const state = createSimulationState(map);
    state.timeScale = 1;

    // Open both mainline directions so periodic through trains cruise cleanly
    commandToggleSignal(state, 'SIG_M_W_IN');
    commandToggleSignal(state, 'SIG_M_E_OUT');
    commandToggleSignal(state, 'SIG_M_E_IN');
    commandToggleSignal(state, 'SIG_M_W_OUT');

    // Step 2 hours at max safe substep (0.25s outer -> 5 x 0.05s internal substeps)
    const dtOuter = 0.25;
    const totalSteps = Math.ceil(7200 / dtOuter);
    for (let i = 0; i < totalSteps; i++) {
      stepSimulation(state, dtOuter);
      // Periodically ensure M1 signals stay clear in case Stage 2 isn't active
      if (i % 400 === 0) {
        const geos = computeAllGeometries(state);
        for (const g of Object.values(geos)) {
          for (const p of g.vehiclePoses) {
            expect(Number.isFinite(p.x)).toBe(true);
            expect(Number.isFinite(p.y)).toBe(true);
            expect(Number.isFinite(p.angle)).toBe(true);
          }
        }
      }
    }

    expect(state.simTimeSec).toBeGreaterThanOrEqual(7200 - 1);
    expect(state.dispatchedCount).toBeGreaterThan(0);

    // Bounded history (no unbounded memory leaks)
    expect(state.logs.length).toBeLessThanOrEqual(120);
    expect(state.externalTrains.filter((n) => n.status === 'completed').length).toBeLessThanOrEqual(30);
    expect(state.contracts.filter((c) => c.status === 'completed').length).toBeLessThanOrEqual(30);

    // All industry depot stocks strictly clamped inside [0, capacity]
    for (const d of Object.values(state.industry.depots)) {
      expect(Number.isFinite(d.stock)).toBe(true);
      expect(d.stock).toBeGreaterThanOrEqual(0);
      expect(d.stock).toBeLessThanOrEqual(d.capacity);
    }

    // Available contract pool stays healthy & ready
    expect(state.contracts.filter((c) => c.status === 'available').length).toBeGreaterThanOrEqual(3);
  }, 30000);
});
