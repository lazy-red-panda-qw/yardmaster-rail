import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  computeSwitchbackStopS,
  createSimulationState,
  getCompiledEdges,
  parseMapJson,
  planMoveRoute,
} from '../src/core';

const goldenJson = JSON.stringify(goldenData);

describe('State-Space A* shunting pathfinder', () => {
  it('plans switchback via HS1 headshunt from Y1 to P1 platform', () => {
    const map = parseMapJson(goldenJson);
    const state = createSimulationState(map);
    const compiled = getCompiledEdges(map);
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;

    const route = planMoveRoute(map, compiled, shunter, 'E_P1', 60);
    expect(route).not.toBeNull();
    expect(route!.switchbackCount).toBeGreaterThanOrEqual(1);
    expect(route!.legs.length).toBeGreaterThanOrEqual(2);
    // First leg must pull into E_HS1
    expect(route!.legs[0].steps.some((s) => s.edgeId === 'E_HS1')).toBe(true);
    // Final leg must terminate on E_P1
    const lastLeg = route!.legs[route!.legs.length - 1];
    expect(lastLeg.stopEdgeId).toBe('E_P1');
  });

  it('rejects switchback on track shorter than consist length + margins', () => {
    const map = parseMapJson(goldenJson);
    const compiled = getCompiledEdges(map);
    // E_HS_CONN is only 30m long
    expect(computeSwitchbackStopS(compiled['E_HS_CONN'], 1, 70)).toBeNull();
    // E_HS1 is 145m long
    expect(computeSwitchbackStopS(compiled['E_HS1'], 1, 70)).not.toBeNull();
  });
});
