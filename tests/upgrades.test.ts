import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  ELECTRIC_THROW_SEC,
  MANUAL_THROW_SEC,
  canPurchaseUpgrade,
  createSimulationState,
  getPlatformSpeedMultiplier,
  getSwitchThrowDuration,
  parseMapJson,
  purchaseUpgrade,
} from '../src/core';

describe('upgrades tech tree', () => {
  it('enforces prerequisites, deducts funds, and applies electric switch throw speed & platform multipliers', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    state.funds = 80000;

    expect(getSwitchThrowDuration(state.upgrades)).toBe(MANUAL_THROW_SEC);
    expect(canPurchaseUpgrade(state, 'electric_switches').ok).toBe(false);
    expect(canPurchaseUpgrade(state, 'interlocking').ok).toBe(false);

    expect(purchaseUpgrade(state, 'track_circuit').ok).toBe(true);
    expect(state.interlockingMode).toBe('stage1_track_circuit');
    expect(state.funds).toBe(68000);

    expect(purchaseUpgrade(state, 'electric_switches').ok).toBe(true);
    expect(state.upgrades.electricSwitches).toBe(true);
    expect(getSwitchThrowDuration(state.upgrades)).toBe(ELECTRIC_THROW_SEC);
    expect(state.switches['SW_XO_N'].throwDurationSec).toBe(ELECTRIC_THROW_SEC);

    expect(purchaseUpgrade(state, 'interlocking').ok).toBe(true);
    expect(state.interlockingMode).toBe('stage2_interlocking');

    expect(getPlatformSpeedMultiplier(state.upgrades, 'E_P1')).toBe(1.0);
    expect(purchaseUpgrade(state, 'p1_crane_1').ok).toBe(true);
    expect(getPlatformSpeedMultiplier(state.upgrades, 'E_P1')).toBe(1.6);
  });
});
