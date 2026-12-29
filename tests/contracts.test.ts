import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  Vehicle,
  acceptContract,
  computeContractWindowSec,
  createSimulationState,
  parseMapJson,
  settleContractOnDeparture,
  stepSimulation,
  validateHazmatFormation,
} from '../src/core';

const makeVeh = (kind: Vehicle['kind'], cargoType: Vehicle['cargoType'], isLoco = false, code = 'X'): Vehicle => ({
  id: `${code}_${Math.random()}`,
  code,
  kind,
  length: 14,
  width: 3,
  color: '#666',
  cargoType,
  cargoLoaded: true,
  isLocomotive: isLoco,
  flipped: false,
});

describe('contracts, platform servicing & hazmat regulations', () => {
  it('enforces hazmat buffer-car rule between locomotive and fuel tankcar', () => {
    // Violation: loco directly coupled to fuel tankcar
    const bad = validateHazmatFormation([
      makeVeh('mainline_loco', 'none', true, 'DF-1'),
      makeVeh('tankcar', 'fuel', false, 'T-1'),
    ]);
    expect(bad.valid).toBe(false);
    expect(bad.reason).toContain('隔离车');

    // Valid: boxcar acts as buffer car between loco and fuel tankcar
    const ok = validateHazmatFormation([
      makeVeh('mainline_loco', 'none', true, 'DF-1'),
      makeVeh('boxcar', 'general', false, 'B-1'),
      makeVeh('tankcar', 'fuel', false, 'T-1'),
    ]);
    expect(ok.valid).toBe(true);
  });

  it('seeds self-paced available contract pool with no countdown until accepted', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    const avail = state.contracts.filter((c) => c.status === 'available');
    expect(avail.length).toBeGreaterThanOrEqual(3);
    for (const c of avail) {
      expect(c.deadlineSec).toBeUndefined();
    }

    const res = acceptContract(state, avail[0].id);
    expect(res.ok).toBe(true);
    expect(avail[0].status).toBe('accepted');
    expect(avail[0].deadlineSec).toBeGreaterThan(0);
    expect(state.externalTrains.length).toBe(1);
  });

  it('advances unloading progress when contract cars sit stationary on matching platform P1', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    const c402 = state.consists.find((c) => c.id === 'TRAIN_402')!;
    // Move TRAIN_402 cleanly onto E_P1 to verify platform progress ticking
    c402.chain = [{ edgeId: 'E_P1', dir: 1 }];
    c402.headS = 100;
    for (const v of c402.vehicles) {
      v.destinationHint = 'P1';
    }
    const ord = state.contracts.find((c) => c.id === 'ORD-001' || c.id === 'ord_starter_in')!;
    expect(ord.loadingProgress).toBe(0);

    for (let i = 0; i < 120; i++) stepSimulation(state, 0.05); // 6s
    expect(ord.loadingProgress).toBeGreaterThan(0.35);

    const beforeFunds = state.funds;
    settleContractOnDeparture(state, ord.id);
    expect(ord.status).toBe('completed');
    expect(state.funds).toBeGreaterThan(beforeFunds);
  });

  it('uses relaxed realistic contract windows and scales for extra platforms/cars', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    const ord1 = state.contracts.find((c) => c.id === 'ord_starter_in')!;
    const ord2 = state.contracts.find((c) => c.id === 'ord_starter_out')!;
    expect(ord1.windowDurationSec).toBe(2400);
    expect(ord2.windowDurationSec).toBe(1500);

    const avail = state.contracts.filter((c) => c.status === 'available');
    for (const c of avail) {
      expect(c.windowDurationSec).toBeGreaterThanOrEqual(1080);
      expect(c.deadlineSec).toBeUndefined();
    }

    // 2 extra platforms (+840s) + 2 extra cars (+240s) on top of 1200s base = 2280s
    const scaled = computeContractWindowSec(
      [
        {
          kind: 'gondola',
          cargoType: 'coal',
          count: 2,
          targetPlatformEdgeId: 'E_P1',
          color: '#5F6E57',
          length: 13.5,
          width: 3.0,
          codePrefix: 'G',
        },
        {
          kind: 'boxcar',
          cargoType: 'general',
          count: 1,
          targetPlatformEdgeId: 'E_P2',
          color: '#9E4B3B',
          length: 14.5,
          width: 3.1,
          codePrefix: 'B',
        },
        {
          kind: 'flatcar',
          cargoType: 'container',
          count: 1,
          targetPlatformEdgeId: 'E_P3',
          color: '#596B78',
          length: 16.5,
          width: 3.0,
          codePrefix: 'C',
        },
      ],
      1200
    );
    expect(scaled).toBe(2280);
  });
});
