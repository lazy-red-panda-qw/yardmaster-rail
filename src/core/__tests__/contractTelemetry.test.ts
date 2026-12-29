import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  CONTRACT_COLOR_PALETTE,
  YardMapData,
  createSimulationState,
  getConsistContractBadges,
  getContractColorTag,
  getContractLiveSummary,
  getIndustrySummary,
  parseMapJson,
} from '../index';

function createTelemetryTestMap(): YardMapData {
  return {
    id: 'test_contract_telemetry',
    name: '运单遥测测试场',
    description: 'Minimal map for contract telemetry unit tests',
    version: '1.0.0',
    signalSystem: 'JP',
    bounds: { minX: -200, maxX: 200, minY: -120, maxY: 120 },
    nodes: [
      { id: 'N_W', kind: 'portal', pos: { x: -180, y: 0 }, portalConfig: { label: '西干线', direction: 'west' } },
      { id: 'N_E', kind: 'portal', pos: { x: 180, y: 0 }, portalConfig: { label: '东干线', direction: 'east' } },
      { id: 'N_Y1_W', kind: 'buffer', pos: { x: -120, y: 30 } },
      { id: 'N_Y1_E', kind: 'buffer', pos: { x: 120, y: 30 } },
      { id: 'N_Y2_W', kind: 'buffer', pos: { x: -120, y: 60 } },
      { id: 'N_Y2_E', kind: 'buffer', pos: { x: 120, y: 60 } },
      { id: 'N_P1_W', kind: 'buffer', pos: { x: -120, y: 90 } },
      { id: 'N_P1_E', kind: 'buffer', pos: { x: 0, y: 90 } },
      { id: 'N_P2_W', kind: 'buffer', pos: { x: 20, y: 90 } },
      { id: 'N_P2_E', kind: 'buffer', pos: { x: 140, y: 90 } },
    ],
    edges: [
      { id: 'E_M', code: 'M1', name: '正线', fromNodeId: 'N_W', toNodeId: 'N_E', trackType: 'mainline', maxSpeedMps: 15, geometry: { type: 'line' } },
      { id: 'E_Y1', code: 'Y15', name: '15道', fromNodeId: 'N_Y1_W', toNodeId: 'N_Y1_E', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_Y2', code: 'Y20', name: '20道', fromNodeId: 'N_Y2_W', toNodeId: 'N_Y2_E', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      {
        id: 'E_OIL',
        code: 'OIL1',
        name: '油品线',
        fromNodeId: 'N_P1_W',
        toNodeId: 'N_P1_E',
        trackType: 'platform',
        platformCargoTypes: ['fuel'],
        maxSpeedMps: 6,
        geometry: { type: 'line' },
      },
      {
        id: 'E_CEM',
        code: 'CEM1',
        name: '水泥线',
        fromNodeId: 'N_P2_W',
        toNodeId: 'N_P2_E',
        trackType: 'platform',
        platformCargoTypes: ['ore', 'general'],
        maxSpeedMps: 6,
        geometry: { type: 'line' },
      },
    ],
    signals: [],
    initialConsists: [
      {
        id: 'SHUNTER_1',
        name: 'DE10-1',
        edgeId: 'E_Y1',
        headS: 30,
        dir: 1,
        maxSpeedMps: 8,
        vehicles: [
          {
            id: 'loco_1',
            code: 'DE10-1',
            kind: 'shunter',
            length: 14,
            width: 3,
            color: '#C4533A',
            cargoType: 'none',
            cargoLoaded: false,
            isLocomotive: true,
          },
        ],
      },
    ],
  };
}

describe('Phase 3.2e-A contract telemetry & industry disambiguation', () => {
  it('assigns deterministic low-saturation drafting colors from the 6-color palette', () => {
    const c1 = getContractColorTag('ord_1');
    const c2 = getContractColorTag('ord_2');
    const c7 = getContractColorTag('ord_7');
    expect(CONTRACT_COLOR_PALETTE).toContain(c1);
    expect(c1).not.toBe(c2);
    expect(c1).toBe(c7); // 6-color cycle
    expect(getContractColorTag('custom_key')).toBe(getContractColorTag('custom_key'));
  });

  it('links inbound mainline train to contract and reports train number & target yard in hint', () => {
    const state = createSimulationState(createTelemetryTestMap());
    state.contracts = [
      {
        id: 'ord_101',
        code: 'ORD-101',
        title: '石化油品到达',
        kind: 'inbound',
        cargoType: 'fuel',
        carCount: 2,
        carSpecs: [
          {
            kind: 'tankcar',
            cargoType: 'fuel',
            count: 2,
            targetPlatformEdgeId: 'E_OIL',
            color: '#D9D2C5',
            length: 12,
            width: 3,
            codePrefix: 'T',
          },
        ],
        targetPlatformEdgeId: 'E_OIL',
        status: 'accepted',
        baseReward: 18000,
        onTimeBonus: 5000,
        latePenalty: 3000,
        windowDurationSec: 1800,
        serviceDurationPerCarSec: 15,
        loadingProgress: 0,
        vehicleIds: [],
        originPortalNodeId: 'N_W',
        exitPortalNodeId: 'N_E',
      },
    ];
    state.consists.push({
      id: 'EXT_4107',
      name: '货4107',
      controlMode: 'external_ai',
      chain: [{ edgeId: 'E_M', dir: 1 }],
      headS: 80,
      speed: 8,
      maxSpeedMps: 14,
      accelMps2: 0.6,
      decelMps2: 0.9,
      tasks: [],
      activeRoute: null,
      aiState: 'moving',
      reversingTimerSec: 0,
      derailed: false,
      externalMission: {
        kind: 'inbound_dropoff',
        contractId: 'ord_101',
        targetYardEdgeId: 'E_Y1',
        exitPortalNodeId: 'N_E',
        phase: 'entering_yard',
        trainNumber: '货4107',
      },
      vehicles: [
        {
          id: 'ext_loco',
          code: 'DF200-1',
          kind: 'mainline_loco',
          length: 18,
          width: 3,
          color: '#B84B39',
          cargoType: 'none',
          cargoLoaded: false,
          flipped: false,
          isLocomotive: true,
        },
        {
          id: 'tk_1',
          code: 'タキ-101',
          kind: 'tankcar',
          length: 12,
          width: 3,
          color: '#D9D2C5',
          cargoType: 'fuel',
          cargoLoaded: true,
          flipped: false,
          isLocomotive: false,
          contractId: 'ord_101',
          targetPlatformEdgeId: 'E_OIL',
          loadingProgress: 0,
        },
      ],
    });
    state.externalTrains = [
      {
        id: 'notice_4107',
        trainNumber: '货4107',
        label: '货4107 到达',
        kind: 'inbound_dropoff',
        entryPortalNodeId: 'N_W',
        exitPortalNodeId: 'N_E',
        targetYardEdgeId: 'E_Y1',
        contractId: 'ord_101',
        spawnAtSec: 0,
        status: 'active',
        consistId: 'EXT_4107',
      },
    ];

    const summary = getContractLiveSummary(state, 'ord_101');
    expect(summary).not.toBeNull();
    expect(summary!.linkedTrains).toHaveLength(1);
    expect(summary!.linkedTrains[0].trainNumber).toBe('货4107');
    expect(summary!.linkedTrains[0].targetTrackCode).toBe('Y15');
    expect(summary!.nextActionHint).toContain('货4107');
    expect(summary!.nextActionHint).toContain('Y15');
  });

  it('aggregates mixed consist split across multiple yard tracks and reports remaining targets', () => {
    const state = createSimulationState(createTelemetryTestMap());
    state.contracts = [
      {
        id: 'ord_202',
        code: 'ORD-202',
        title: '混编到达',
        kind: 'inbound',
        cargoType: 'fuel',
        carCount: 4,
        carSpecs: [
          { kind: 'tankcar', cargoType: 'fuel', count: 2, targetPlatformEdgeId: 'E_OIL', color: '#D9D2C5', length: 12, width: 3, codePrefix: 'T' },
          { kind: 'boxcar', cargoType: 'general', count: 2, targetPlatformEdgeId: 'E_CEM', color: '#5F6E57', length: 12, width: 3, codePrefix: 'C' },
        ],
        targetPlatformEdgeId: 'E_OIL',
        status: 'in_progress',
        baseReward: 24000,
        onTimeBonus: 6000,
        latePenalty: 3000,
        windowDurationSec: 1800,
        serviceDurationPerCarSec: 12,
        loadingProgress: 0.25,
        vehicleIds: ['m_t1', 'm_t2', 'm_c1', 'm_c2'],
      },
    ];
    state.consists.push(
      {
        id: 'CUT_A',
        name: 'T-Cut',
        chain: [{ edgeId: 'E_Y1', dir: 1 }],
        headS: 100,
        speed: 0,
        maxSpeedMps: 8,
        accelMps2: 0.6,
        decelMps2: 0.9,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        vehicles: [
          { id: 'm_t1', code: 'タキ-11', kind: 'tankcar', length: 12, width: 3, color: '#D9D2C5', cargoType: 'fuel', cargoLoaded: true, flipped: false, isLocomotive: false, contractId: 'ord_202', targetPlatformEdgeId: 'E_OIL', loadingProgress: 0 },
          { id: 'm_t2', code: 'タキ-12', kind: 'tankcar', length: 12, width: 3, color: '#D9D2C5', cargoType: 'fuel', cargoLoaded: false, flipped: false, isLocomotive: false, contractId: 'ord_202', targetPlatformEdgeId: 'E_OIL', loadingProgress: 1 },
        ],
      },
      {
        id: 'CUT_B',
        name: 'C-Cut',
        chain: [{ edgeId: 'E_Y2', dir: 1 }],
        headS: 120,
        speed: 0,
        maxSpeedMps: 8,
        accelMps2: 0.6,
        decelMps2: 0.9,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        vehicles: [
          { id: 'm_c1', code: 'ホキ-21', kind: 'boxcar', length: 12, width: 3, color: '#5F6E57', cargoType: 'general', cargoLoaded: true, flipped: false, isLocomotive: false, contractId: 'ord_202', targetPlatformEdgeId: 'E_CEM', loadingProgress: 0 },
          { id: 'm_c2', code: 'ホキ-22', kind: 'boxcar', length: 12, width: 3, color: '#5F6E57', cargoType: 'general', cargoLoaded: true, flipped: false, isLocomotive: false, contractId: 'ord_202', targetPlatformEdgeId: 'E_CEM', loadingProgress: 0 },
        ],
      }
    );

    const summary = getContractLiveSummary(state, 'ord_202');
    expect(summary).not.toBeNull();
    expect(summary!.locatedConsists).toHaveLength(2);
    const cutA = summary!.locatedConsists.find((x) => x.consistId === 'CUT_A')!;
    const cutB = summary!.locatedConsists.find((x) => x.consistId === 'CUT_B')!;
    expect(cutA.leadCarLabel).toBe('タキ-11');
    expect(cutA.trackCode).toBe('Y15');
    expect(cutA.remainingTargets).toEqual({ OIL1: 1 });
    expect(cutB.trackCode).toBe('Y20');
    expect(cutB.remainingTargets).toEqual({ CEM1: 2 });
    expect(summary!.nextActionHint).toContain('剩余 3 节');
    expect(summary!.nextActionHint).toContain('OIL1(1)');
    expect(summary!.nextActionHint).toContain('CEM1(2)');
  });

  it('distinguishes outbound loading vs ready_for_pickup and reminds hazmat buffer car', () => {
    const state = createSimulationState(createTelemetryTestMap());
    state.contracts = [
      {
        id: 'ord_303',
        code: 'ORD-303',
        title: '燃油外发专列',
        kind: 'outbound',
        cargoType: 'fuel',
        carCount: 2,
        carSpecs: [
          { kind: 'tankcar', cargoType: 'fuel', count: 2, targetPlatformEdgeId: 'E_OIL', color: '#D9D2C5', length: 12, width: 3, codePrefix: 'T' },
        ],
        targetPlatformEdgeId: 'E_OIL',
        status: 'in_progress',
        baseReward: 22000,
        onTimeBonus: 6000,
        latePenalty: 4000,
        windowDurationSec: 1800,
        serviceDurationPerCarSec: 15,
        loadingProgress: 0,
        vehicleIds: ['f_1', 'f_2'],
        requiresHazmatBuffer: true,
      },
    ];
    state.consists.push({
      id: 'FUEL_CUT',
      name: 'タキ-303',
      chain: [{ edgeId: 'E_Y2', dir: 1 }],
      headS: 100,
      speed: 0,
      maxSpeedMps: 8,
      accelMps2: 0.6,
      decelMps2: 0.9,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
      vehicles: [
        { id: 'f_1', code: 'タキ-31', kind: 'tankcar', length: 12, width: 3, color: '#D9D2C5', cargoType: 'fuel', cargoLoaded: false, flipped: false, isLocomotive: false, contractId: 'ord_303', targetPlatformEdgeId: 'E_OIL', loadingProgress: 0 },
        { id: 'f_2', code: 'タキ-32', kind: 'tankcar', length: 12, width: 3, color: '#D9D2C5', cargoType: 'fuel', cargoLoaded: false, flipped: false, isLocomotive: false, contractId: 'ord_303', targetPlatformEdgeId: 'E_OIL', loadingProgress: 0 },
      ],
    });

    const loadingSummary = getContractLiveSummary(state, 'ord_303')!;
    expect(loadingSummary.nextActionHint).toContain('Y20');
    expect(loadingSummary.nextActionHint).toContain('OIL1');
    expect(loadingSummary.nextActionHint).toContain('装货');
    expect(loadingSummary.nextActionHint).toContain('隔离车');
    expect(loadingSummary.nextActionHint).toContain('纯油罐专列可直挂');

    // Once loaded and promoted to ready_for_pickup
    state.contracts[0].status = 'ready_for_pickup';
    state.contracts[0].loadingProgress = 1;
    for (const v of state.consists[1].vehicles) {
      v.cargoLoaded = true;
      v.loadingProgress = 1;
    }
    const readySummary = getContractLiveSummary(state, 'ord_303')!;
    expect(readySummary.nextActionHint).toContain('已装完');
    expect(readySummary.nextActionHint).toContain('呼叫干线提货');
  });

  it('returns contract badges sorted by car count desc and empty array for unlinked shunter', () => {
    const state = createSimulationState(createTelemetryTestMap());
    state.contracts = [
      { id: 'ord_1', code: 'ORD-001', title: 'A', kind: 'inbound', cargoType: 'coal', carCount: 1, carSpecs: [], targetPlatformEdgeId: 'E_CEM', status: 'in_progress', baseReward: 1, onTimeBonus: 0, latePenalty: 0, windowDurationSec: 1, serviceDurationPerCarSec: 1, loadingProgress: 0, vehicleIds: [] },
      { id: 'ord_2', code: 'ORD-002', title: 'B', kind: 'inbound', cargoType: 'fuel', carCount: 2, carSpecs: [], targetPlatformEdgeId: 'E_OIL', status: 'in_progress', baseReward: 1, onTimeBonus: 0, latePenalty: 0, windowDurationSec: 1, serviceDurationPerCarSec: 1, loadingProgress: 0, vehicleIds: [] },
    ];
    state.consists.push({
      id: 'MIXED_CUT',
      name: 'Mix',
      chain: [{ edgeId: 'E_Y1', dir: 1 }],
      headS: 100,
      speed: 0,
      maxSpeedMps: 8,
      accelMps2: 0.6,
      decelMps2: 0.9,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
      vehicles: [
        { id: 'x1', code: 'A1', kind: 'gondola', length: 12, width: 3, color: '#888', cargoType: 'coal', cargoLoaded: true, flipped: false, isLocomotive: false, contractId: 'ord_1' },
        { id: 'x2', code: 'B1', kind: 'tankcar', length: 12, width: 3, color: '#ddd', cargoType: 'fuel', cargoLoaded: true, flipped: false, isLocomotive: false, contractId: 'ord_2' },
        { id: 'x3', code: 'B2', kind: 'tankcar', length: 12, width: 3, color: '#ddd', cargoType: 'fuel', cargoLoaded: true, flipped: false, isLocomotive: false, contractId: 'ord_2' },
      ],
    });

    expect(getConsistContractBadges(state, 'SHUNTER_1')).toEqual([]);
    const badges = getConsistContractBadges(state, 'MIXED_CUT');
    expect(badges).toHaveLength(2);
    expect(badges[0].code).toBe('ORD-002');
    expect(badges[0].carCount).toBe(2);
    expect(badges[1].code).toBe('ORD-001');
    expect(badges[1].carCount).toBe(1);
    expect(badges[0].colorHex).toBe(getContractColorTag('ord_2'));
  });

  it('disambiguates duplicate FT1 industry pills on JR Yokkaichi map', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);
    const items = getIndustrySummary(state);
    const ft1Items = items.filter((d) => d.platformCode === 'FT1');
    expect(ft1Items.length).toBeGreaterThanOrEqual(2);
    const displayLabels = ft1Items.map((d) => d.displayLabel);
    expect(new Set(displayLabels).size).toBe(displayLabels.length);
    expect(displayLabels).toContain('FT1·成品');
    expect(displayLabels).toContain('FT1·箱');
  });
});
