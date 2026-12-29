import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  cancelInterlockedRoute,
  commandThrowSwitch,
  createSimulationState,
  parseMapJson,
  setInterlockedRoute,
  stepSimulation,
} from '../src/core';

describe('Stage 2 microcomputer interlocking', () => {
  it('aligns switches, locks route, blocks hostile routes & manual switch tampering, and auto-releases', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    state.interlockingMode = 'stage2_interlocking';
    state.upgrades.electricSwitches = true;
    for (const sw of Object.values(state.switches)) sw.throwDurationSec = 0.4;

    // 1. Set route from West main entry X1 (SIG_M_W_IN) into Y2-W
    const r1 = setInterlockedRoute(state, 'SIG_M_W_IN', 'E_Y2_W');
    expect(r1.ok).toBe(true);
    expect(state.lockedRoutes.length).toBe(1);

    // 2. Manual tampering with a locked switch must be rejected
    expect(commandThrowSwitch(state, 'SW_M_W')).toBe(false);

    // 3. Hostile/conflicting route sharing SW_M_W / E_M_MID must be rejected!
    const hostile = setInterlockedRoute(state, 'SIG_M_W_OUT', 'E_M_W');
    expect(hostile.ok).toBe(false);
    expect(hostile.reason).toContain('敌对进路冲突');

    // 4. Advance past 0.4s electric throw -> switches align & origin signal auto-opens yellow_diverging (diverging SW_M_W)!
    for (let i = 0; i < 12; i++) stepSimulation(state, 0.05);
    expect(state.signals['SIG_M_W_IN'].aspect).toBe('yellow_diverging');
    expect(state.switches['SW_M_W'].position).toBe('diverging');

    // 5. Cancel route restores origin signal red and unlocks switches
    cancelInterlockedRoute(state, r1.route!.id);
    expect(state.lockedRoutes.length).toBe(0);
    expect(state.signals['SIG_M_W_IN'].aspect).toBe('red');
    expect(commandThrowSwitch(state, 'SW_M_W')).toBe(true);
  });
});
