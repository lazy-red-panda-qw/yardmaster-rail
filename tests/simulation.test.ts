import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  commandThrowSwitch,
  commandToggleSignal,
  commandWreckCrane,
  createSimulationState,
  deserializeSimState,
  enqueueTask,
  parseMapJson,
  serializeSimState,
  stepSimulation,
} from '../src/core';

const goldenJson = JSON.stringify(goldenData);

function runFor(state: ReturnType<typeof createSimulationState>, sec: number) {
  const step = 0.05;
  const ticks = Math.ceil(sec / step);
  for (let i = 0; i < ticks; i++) {
    stepSimulation(state, step);
  }
}

describe('simulation engine end-to-end', () => {
  it('starts with zero initial collisions or overlaps', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    runFor(state, 1.0);
    expect(state.incidents.length).toBe(0);
  });

  it('AI shunter stops at red signal and obeys manual 2.5s switch throw', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    enqueueTask(state, 'SHUNTER_01', {
      type: 'move',
      targetEdgeId: 'E_HS1',
      targetS: 60,
      label: '驶入 HS1',
    });

    // All signals start red: shunter MUST stop before SIG_Y1_E_OUT!
    runFor(state, 30);
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    expect(shunter.aiState).toBe('waiting_signal');
    expect(shunter.chain[0].edgeId).toBe('E_Y1_E');

    // Open shunt signal T1 -> shunter proceeds onto E_HS1
    commandToggleSignal(state, 'SIG_Y1_E_OUT');
    runFor(state, 35);
    expect(shunter.chain[0].edgeId).toBe('E_HS1');
    expect(shunter.aiState).toBe('idle');
    expect(state.incidents.length).toBe(0);
  });

  it('couples #402, switches back on HS1, pushes into P1, and uncouples 2 cars cleanly', () => {
    const state = createSimulationState(parseMapJson(goldenJson));

    // Step 1: couple SW-07 onto TRAIN_402 across SW_XO_N (straight by default)
    enqueueTask(state, 'SHUNTER_01', {
      type: 'couple',
      targetConsistId: 'TRAIN_402',
      label: '连挂 #402',
    });
    runFor(state, 40);
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    expect(shunter.vehicles.length).toBe(5);
    expect(state.consists.find((c) => c.id === 'TRAIN_402')).toBeUndefined();
    expect(state.incidents.length).toBe(0);

    // Step 2: push 2 cars into P1 via HS1 switchback
    enqueueTask(state, 'SHUNTER_01', {
      type: 'push_uncouple',
      targetEdgeId: 'E_P1',
      targetS: 95,
      uncoupleCount: 2,
      label: '推入 P1 解挂 2 节',
    });

    // Open T1 to allow pulling out to HS1
    commandToggleSignal(state, 'SIG_Y1_E_OUT');
    runFor(state, 65);
    // Shunter waits at HS1 after reversing until SW_IND_ROOT is thrown diverging and T4 opened
    expect(shunter.aiState === 'waiting_switch' || shunter.aiState === 'waiting_signal').toBe(true);

    // Throw SW_IND_ROOT diverging (wait > 2.5s manual delay) & open T4
    commandThrowSwitch(state, 'SW_IND_ROOT');
    commandToggleSignal(state, 'SIG_HS_W');
    runFor(state, 70);

    expect(state.incidents.length).toBe(0);
    expect(shunter.vehicles.length).toBe(3); // Loco + 2 remaining cars
    const p1Cut = state.consists.find(
      (c) => c.id !== 'SHUNTER_01' && c.chain[0].edgeId === 'E_P1'
    );
    expect(p1Cut).toBeDefined();
    expect(p1Cut!.vehicles.length).toBe(2);
  });

  it('triggers split_switch derailment in Stage 0 when throwing switch under consist, and wreck crane recovers', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    expect(state.interlockingMode).toBe('stage0_manual');

    // Move shunter to straddle SW_XO_N (s=0 of E_Y1_E / s=140 of E_Y1_W):
    // dir=1 means A-end faces East on E_Y1_E at s=6, B-end extends West past s=0 onto E_Y1_W!
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    shunter.chain = [
      { edgeId: 'E_Y1_E', dir: 1 },
      { edgeId: 'E_Y1_W', dir: 1 },
    ];
    shunter.headS = 6; // Straddles SW_XO_N (6m on E_Y1_E, 5.5m on E_Y1_W)!

    // In Stage 1 (Track Circuit), throwing switch under consist must be refused
    state.interlockingMode = 'stage1_track_circuit';
    expect(commandThrowSwitch(state, 'SW_XO_N')).toBe(false);
    expect(state.incidents.length).toBe(0);

    // Stage 0 throws switch right under the locomotive -> split_switch derailment!
    state.interlockingMode = 'stage0_manual';
    commandThrowSwitch(state, 'SW_XO_N');
    expect(state.incidents.length).toBe(1);
    expect(state.incidents[0].type).toBe('split_switch');
    expect(shunter.derailed).toBe(true);

    // Wreck crane clears it
    commandWreckCrane(state, state.incidents[0].id);
    expect(state.incidents[0].resolved).toBe(true);
    expect(shunter.derailed).toBe(false);
  });

  it('triggers SAT collision during high-speed blind-spot shove into occupied track without couple task', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    const shunter = state.consists.find((c) => c.id === 'SHUNTER_01')!;
    // Couple a freight car ahead so we are in SHOVING mode (short 22m lookout blind spot)
    shunter.vehicles.unshift({
      id: 'V_SHOVE_TEST',
      code: 'G-999',
      kind: 'gondola',
      length: 13.5,
      width: 3.0,
      color: '#5F6E57',
      cargoType: 'coal',
      cargoLoaded: true,
      isLocomotive: false,
      flipped: false,
    });
    // Start close behind TRAIN_402 (A-end at s=115 on E_Y1_W) at high shoving speed so stopping dist > 22m sight
    shunter.chain = [{ edgeId: 'E_Y1_E', dir: -1 }];
    shunter.headS = 14; // ~39m east of TRAIN_402
    shunter.maxSpeedMps = 12;
    shunter.speed = 11.5;
    shunter.decelMps2 = 1.1; // braking dist at 11.5 m/s ≈ 60m >> 22m push sight!
    enqueueTask(state, 'SHUNTER_01', {
      type: 'move',
      targetEdgeId: 'E_Y1_W',
      targetS: 60,
      label: '高速推进 blind spot',
    });
    runFor(state, 10);
    expect(state.incidents.length).toBeGreaterThanOrEqual(1);
    expect(state.incidents[0].type).toBe('collision');
  });

  it('round-trips full simulation state via JSON serialization', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    commandToggleSignal(state, 'SIG_Y1_E_OUT');
    runFor(state, 2);

    const json = serializeSimState(state);
    const restored = deserializeSimState(json);
    expect(restored.signals['SIG_Y1_E_OUT'].aspect).toBe('white');
    expect(restored.consists.length).toBe(state.consists.length);
    expect(restored.simTimeSec).toBeCloseTo(state.simTimeSec, 5);
  });

  it('reverses switch smoothly from mid-throw without snapping and finishes proportionally early', () => {
    const state = createSimulationState(parseMapJson(goldenJson));
    const sw = state.switches['SW_XO_N'];
    expect(sw.position).toBe('straight');
    expect(sw.bladePos).toBe(0);
    expect(sw.throwDurationSec).toBeCloseTo(2.5, 4);

    // Start throwing toward diverging and advance 40% (1.0s / 2.5s)
    commandThrowSwitch(state, 'SW_XO_N');
    runFor(state, 1.0);
    expect(sw.moving).toBe(true);
    expect(sw.targetPosition).toBe('diverging');
    const midBlade = sw.bladePos;
    expect(midBlade).toBeCloseTo(0.4, 2);

    // Player changes mind mid-throw: click again to return straight!
    commandThrowSwitch(state, 'SW_XO_N');
    // Must NOT jump back to 0 instantaneously
    expect(sw.bladePos).toBeCloseTo(midBlade, 5);
    expect(sw.targetPosition).toBe('straight');
    expect(sw.moving).toBe(true);

    // Advance 0.5s: should be halfway back (~0.2), NOT stuck at 0!
    runFor(state, 0.5);
    expect(sw.moving).toBe(true);
    expect(sw.bladePos).toBeCloseTo(0.2, 2);

    // Advance remaining 0.55s: finishes ~1.0s after reversal (40% of 2.5s)
    runFor(state, 0.55);
    expect(sw.moving).toBe(false);
    expect(sw.bladePos).toBe(0);
    expect(sw.position).toBe('straight');
  });
});
