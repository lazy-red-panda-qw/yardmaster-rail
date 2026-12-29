import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  SIGNAL_STANDOFF_M,
  YardMapData,
  acceptContract,
  commandRerouteExternalTrain,
  commandToggleSignal,
  computeConsistPhysics,
  computeTractionAccelMps2,
  createSimulationState,
  enqueueTask,
  getRollingStockPreset,
  getSignalAspect,
  getSignalSpeedLimitMs,
  isDeadEndTrack,
  parseMapJson,
  rankAvailableYardEdges,
  resolveSignalPresentation,
  stepSimulation,
  syncAllSignalAspects,
} from '../index';

function createFourBlockCorridorMap(options?: {
  blockLenM?: number;
  withDivergingAtE3?: boolean;
  interlockingMode?: 'stage1_track_circuit' | 'stage2_interlocking';
}): YardMapData {
  const L = options?.blockLenM ?? 200;
  const withDiv = Boolean(options?.withDivergingAtE3);
  const mode = options?.interlockingMode ?? 'stage1_track_circuit';

  const nodes: YardMapData['nodes'] = [
    { id: 'N_W', kind: 'portal', pos: { x: 0, y: 0 }, portalConfig: { label: '西干线', direction: 'west', role: 'bidirectional' } },
    { id: 'N1', kind: 'junction', pos: { x: L, y: 0 } },
    { id: 'N2', kind: 'junction', pos: { x: L * 2, y: 0 } },
    withDiv
      ? {
          id: 'N3',
          name: 'SW3',
          kind: 'switch',
          pos: { x: L * 3, y: 0 },
          switchConfig: {
            facingEdgeId: 'E3',
            straightEdgeId: 'E4',
            divergingEdgeId: 'E_DIV',
            initialState: 'straight',
            throwDurationSec: 0.4,
          },
        }
      : { id: 'N3', kind: 'junction', pos: { x: L * 3, y: 0 } },
    { id: 'N_E', kind: 'portal', pos: { x: L * 4, y: 0 }, portalConfig: { label: '东干线', direction: 'east', role: 'bidirectional' } },
  ];

  const edges: YardMapData['edges'] = [
    { id: 'E1', code: 'M1', name: '1闭塞', fromNodeId: 'N_W', toNodeId: 'N1', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
    { id: 'E2', code: 'M2', name: '2闭塞', fromNodeId: 'N1', toNodeId: 'N2', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
    { id: 'E3', code: 'M3', name: '3闭塞', fromNodeId: 'N2', toNodeId: 'N3', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
    { id: 'E4', code: 'M4', name: '4闭塞', fromNodeId: 'N3', toNodeId: 'N_E', trackType: 'mainline', maxSpeedMps: 33.33, geometry: { type: 'line' } },
  ];

  if (withDiv) {
    nodes.push({ id: 'N_DIV_END', kind: 'buffer', pos: { x: L * 3 + 180, y: 40 } });
    edges.push({
      id: 'E_DIV',
      code: 'S1',
      name: '侧线',
      fromNodeId: 'N3',
      toNodeId: 'N_DIV_END',
      trackType: 'yard',
      maxSpeedMps: 8.33,
      geometry: { type: 'line' },
    });
  }

  return {
    id: 'test_4aspect_corridor',
    name: '四显示连续闭塞测试线',
    description: '4-block straight mainline corridor for signaling & braking tests',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: mode,
    initialUpgrades: {
      electricSwitches: true,
      arsAutoRouting: false,
    },
    bounds: { minX: -40, maxX: L * 4 + 40, minY: -40, maxY: 80 },
    nodes,
    edges,
    signals: [
      { id: 'S1', name: 'S1', kind: 'main', edgeId: 'E1', s: L - 15, direction: 1, initialAspect: 'red' },
      { id: 'S2', name: 'S2', kind: 'main', edgeId: 'E2', s: L - 15, direction: 1, initialAspect: 'red' },
      { id: 'S3', name: 'S3', kind: 'main', edgeId: 'E3', s: L - 15, direction: 1, initialAspect: 'red' },
      { id: 'S4', name: 'S4', kind: 'main', edgeId: 'E4', s: L - 15, direction: 1, initialAspect: 'red' },
    ],
    initialConsists: [],
  };
}

function createLongStraightMainlineMap(lengthM = 1800): YardMapData {
  return {
    id: 'test_long_mainline',
    name: '高速直线测试线',
    description: 'Straight mainline for speed limit and traction/braking verification',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage1_track_circuit',
    bounds: { minX: -20, maxX: lengthM + 20, minY: -30, maxY: 30 },
    nodes: [
      { id: 'N_W', kind: 'portal', pos: { x: 0, y: 0 }, portalConfig: { label: '西', direction: 'west' } },
      { id: 'N_E', kind: 'portal', pos: { x: lengthM, y: 0 }, portalConfig: { label: '东', direction: 'east' } },
    ],
    edges: [
      {
        id: 'E_MAIN',
        code: 'M1',
        name: '高速正线',
        fromNodeId: 'N_W',
        toNodeId: 'N_E',
        trackType: 'mainline',
        maxSpeedMps: 33.33,
        geometry: { type: 'line' },
      },
    ],
    signals: [],
    initialConsists: [],
  };
}

describe('Phase 4.2a dead-end inbound guard, 4-aspect signaling, tiered speeds & traction physics', () => {
  it('identifies Y13 and all 23 dead-end yard tracks on JR Yokkaichi and strictly excludes them from inbound receiving', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);

    // Y13 (E_34) is the exact dead-end yard track that trapped inbound locomotives
    expect(isDeadEndTrack(map, 'E_34')).toBe(true);
    // Through yard tracks must NOT be classified as dead-end
    expect(isDeadEndTrack(map, 'E_37')).toBe(false); // Y15
    expect(isDeadEndTrack(map, 'E_69')).toBe(false); // Y33
    expect(isDeadEndTrack(map, 'E_45')).toBe(false); // Y18

    const deadYardEdges = map.edges.filter(
      (e) => e.trackType === 'yard' && isDeadEndTrack(map, e.id)
    );
    expect(deadYardEdges.length).toBe(23);

    // Inbound receiving candidate ranking MUST contain ZERO dead-end tracks
    const ranked = rankAvailableYardEdges(state);
    expect(ranked.length).toBeGreaterThan(0);
    for (const eid of ranked) {
      expect(
        isDeadEndTrack(map, eid),
        `dead-end edge ${eid} leaked into inbound candidate pool!`
      ).toBe(false);
    }

    // Manual reroute of an inbound_dropoff contract onto Y13 MUST be rejected
    const inbound = state.contracts.find((c) => c.status === 'available' && c.kind === 'inbound')!;
    expect(acceptContract(state, inbound.id).ok).toBe(true);
    const notice = state.externalTrains.find((n) => n.contractId === inbound.id)!;
    const rej = commandRerouteExternalTrain(state, notice.id, { targetYardEdgeId: 'E_34' });
    expect(rej.ok).toBe(false);
    expect(rej.reason).toContain('尽头线');
  });

  it('cascades 4-aspect signals (red -> yellow -> yellow_green -> green) and yellow_diverging on diverging turnout', () => {
    const map = createFourBlockCorridorMap({ blockLenM: 220, withDivergingAtE3: true, interlockingMode: 'stage1_track_circuit' });
    const state = createSimulationState(map);

    // Open S1, S2, S3 while keeping S4 RED
    commandToggleSignal(state, 'S1');
    commandToggleSignal(state, 'S2');
    commandToggleSignal(state, 'S3');
    syncAllSignalAspects(state);

    expect(getSignalAspect(state, 'S4').aspect).toBe('red');
    expect(getSignalAspect(state, 'S3').aspect).toBe('yellow');
    expect(getSignalAspect(state, 'S2').aspect).toBe('yellow_green');
    expect(getSignalAspect(state, 'S1').aspect).toBe('green');

    // Speed limits per aspect
    expect(getSignalSpeedLimitMs('red')).toBe(0);
    expect(getSignalSpeedLimitMs('yellow_diverging') * 3.6).toBeCloseTo(25, 1);
    expect(getSignalSpeedLimitMs('yellow') * 3.6).toBeCloseTo(35, 1);
    expect(getSignalSpeedLimitMs('yellow_green') * 3.6).toBeCloseTo(65, 1);
    expect(getSignalSpeedLimitMs('green')).toBe(Infinity);

    // Verify 3-lamp presentation mapping: yellow_green lights BOTH top green and mid yellow
    const sigDef = map.signals.find((s) => s.id === 'S2')!;
    const ygPres = resolveSignalPresentation(sigDef, 'yellow_green', 'JP');
    expect(ygPres.display.litIndices).toEqual([0, 1]);
    expect(ygPres.display.litLenses.map((l) => l.color)).toEqual(['green', 'yellow']);
    const divPres = resolveSignalPresentation(sigDef, 'yellow_diverging', 'JP');
    expect(divPres.display.litIndices).toEqual([1]);
    expect(divPres.display.litLenses[0].mode).toBe('flashing');

    // Throw SW3 to diverging -> S3 becomes yellow_diverging, S2 stays yellow_green, S1 is green
    state.switches['N3'].position = 'diverging';
    state.switches['N3'].targetPosition = 'diverging';
    state.switches['N3'].bladePos = 1;
    syncAllSignalAspects(state);

    expect(getSignalAspect(state, 'S3').aspect).toBe('yellow_diverging');
    expect(getSignalAspect(state, 'S2').aspect).toBe('yellow_green');
    expect(getSignalAspect(state, 'S1').aspect).toBe('green');

    // Restore SW3 straight and clear S4 -> all four signals recover to green
    state.switches['N3'].position = 'straight';
    state.switches['N3'].targetPosition = 'straight';
    state.switches['N3'].bladePos = 0;
    commandToggleSignal(state, 'S4');
    syncAllSignalAspects(state);

    expect(getSignalAspect(state, 'S4').aspect).toBe('green');
    expect(getSignalAspect(state, 'S3').aspect).toBe('green');
    expect(getSignalAspect(state, 'S2').aspect).toBe('green');
    expect(getSignalAspect(state, 'S1').aspect).toBe('green');
  });

  it('enforces tiered passenger/freight speed limits and load-dependent traction/braking gradients', () => {
    const jp = getRollingStockPreset('JP');

    const makeCar = (spec: typeof jp.shunter, id: string, isLoco: boolean, loaded: boolean) => ({
      id,
      code: id,
      modelId: spec.modelId,
      kind: spec.kind,
      length: spec.length,
      width: spec.width,
      color: spec.color,
      cargoType: spec.cargoType,
      cargoLoaded: loaded,
      isLocomotive: isLoco,
      flipped: false,
    });

    const dmuVehicles = [0, 1, 2, 3].map((i) => makeCar(jp.passengerCoach, `KIHA-${i}`, i === 0, true));
    const kokiVehicles = [
      makeCar(jp.mainlineLoco, 'DF200-1', true, false),
      ...[0, 1, 2, 3].map((i) => makeCar(jp.freightByCargo.container, `KOKI-${i}`, false, true)),
    ];
    const taki8Loaded = [
      makeCar(jp.mainlineLoco, 'DF200-2', true, false),
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => makeCar(jp.freightByCargo.fuel, `TAKI-${i}`, false, true)),
    ];
    const de10Solo = [makeCar(jp.shunter, 'DE10-1', true, false)];
    const de10Taki8 = [
      makeCar(jp.shunter, 'DE10-2', true, false),
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => makeCar(jp.freightByCargo.fuel, `TAKI-B${i}`, false, true)),
    ];

    const physDmu = computeConsistPhysics(dmuVehicles, 'JP');
    const physKoki = computeConsistPhysics(kokiVehicles, 'JP');
    const physDfTaki = computeConsistPhysics(taki8Loaded, 'JP');
    const physDe10Solo = computeConsistPhysics(de10Solo, 'JP');
    const physDe10Taki = computeConsistPhysics(de10Taki8, 'JP');

    // Structural speeds
    expect(physDmu.structuralMaxSpeedKmh).toBe(120);
    expect(physKoki.structuralMaxSpeedKmh).toBe(95);
    expect(physDfTaki.structuralMaxSpeedKmh).toBe(75);

    // Acceleration gradient: DE10 solo > DF200 + 8 loaded TAKI > DE10 + 8 loaded TAKI
    const aDe10Solo = computeTractionAccelMps2(physDe10Solo, 0);
    const aDmuStart = computeTractionAccelMps2(physDmu, 0);
    const aDfTaki = computeTractionAccelMps2(physDfTaki, 0);
    const aDe10Taki = computeTractionAccelMps2(physDe10Taki, 0);

    console.log(
      '[Phase 4.2a Traction/Braking Measurements]',
      JSON.stringify({
        de10Solo: { massT: physDe10Solo.totalMassTons, accel0: Number(aDe10Solo.toFixed(3)), decel: Number(physDe10Solo.serviceDecelMps2.toFixed(3)) },
        de10Taki8: { massT: physDe10Taki.totalMassTons, accel0: Number(aDe10Taki.toFixed(3)), decel: Number(physDe10Taki.serviceDecelMps2.toFixed(3)) },
        df200Taki8: { massT: physDfTaki.totalMassTons, accel0: Number(aDfTaki.toFixed(3)), decel: Number(physDfTaki.serviceDecelMps2.toFixed(3)) },
        kiha75_4car: { massT: physDmu.totalMassTons, accel0: Number(aDmuStart.toFixed(3)), decel: Number(physDmu.serviceDecelMps2.toFixed(3)) },
      })
    );

    expect(aDe10Solo).toBeGreaterThan(aDfTaki);
    expect(aDfTaki).toBeGreaterThan(aDe10Taki);
    expect(aDe10Taki).toBeGreaterThanOrEqual(0.2);
    expect(aDe10Taki).toBeLessThanOrEqual(0.35);
    expect(physDe10Solo.serviceDecelMps2).toBeGreaterThan(physDfTaki.serviceDecelMps2);

    // Run all 3 consists on a long straight 120 km/h mainline and measure top achieved speeds
    const runMaxSpeedKmh = (vehicles: typeof dmuVehicles, id: string) => {
      const state = createSimulationState(createLongStraightMainlineMap(2400));
      state.consists.push({
        id,
        name: id,
        controlMode: 'external_ai',
        vehicles,
        chain: [{ edgeId: 'E_MAIN', dir: 1 }],
        headS: 180,
        speed: 0,
        maxSpeedMps: 33.33,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
      });
      enqueueTask(state, id, { type: 'dispatch', portalNodeId: 'N_E', label: '高速测试' });
      let maxKmh = 0;
      for (let i = 0; i < 650; i++) {
        stepSimulation(state, 0.1);
        const c = state.consists.find((x) => x.id === id);
        if (!c || c.dispatched) break;
        const kmh = Math.abs(c.speed) * 3.6;
        if (kmh > maxKmh) maxKmh = kmh;
      }
      return maxKmh;
    };

    const maxDmu = runMaxSpeedKmh(dmuVehicles, 'DMU');
    const maxKoki = runMaxSpeedKmh(kokiVehicles, 'KOKI');
    const maxTaki = runMaxSpeedKmh(taki8Loaded, 'TAKI');

    expect(maxDmu).toBeGreaterThan(100);
    expect(maxDmu).toBeLessThanOrEqual(120.5);
    expect(maxKoki).toBeGreaterThan(90);
    expect(maxKoki).toBeLessThanOrEqual(95.5);
    expect(maxTaki).toBeGreaterThan(70);
    expect(maxTaki).toBeLessThanOrEqual(75.5);
  });

  it('brakes 120 km/h passenger DMU and 75 km/h heavy loaded freight smoothly across green -> yellow_green -> yellow -> red with 0 SPAD', () => {
    const jp = getRollingStockPreset('JP');
    const makeCar = (spec: typeof jp.shunter, id: string, isLoco: boolean, loaded: boolean) => ({
      id,
      code: id,
      modelId: spec.modelId,
      kind: spec.kind,
      length: spec.length,
      width: spec.width,
      color: spec.color,
      cargoType: spec.cargoType,
      cargoLoaded: loaded,
      isLocomotive: isLoco,
      flipped: false,
    });

    const runCascadeTest = (label: string, vehicles: ReturnType<typeof makeCar>[], startSpeedKmh: number) => {
      const blockLen = 350;
      const map = createFourBlockCorridorMap({
        blockLenM: blockLen,
        withDivergingAtE3: false,
        interlockingMode: 'stage1_track_circuit',
      });
      const state = createSimulationState(map);

      // Open S1, S2, S3 while S4 stays RED -> cascade: S1=green, S2=yellow_green, S3=yellow, S4=red
      commandToggleSignal(state, 'S1');
      commandToggleSignal(state, 'S2');
      commandToggleSignal(state, 'S3');
      syncAllSignalAspects(state);

      expect(getSignalAspect(state, 'S1').aspect).toBe('green');
      expect(getSignalAspect(state, 'S2').aspect).toBe('yellow_green');
      expect(getSignalAspect(state, 'S3').aspect).toBe('yellow');
      expect(getSignalAspect(state, 'S4').aspect).toBe('red');

      const cId = `TEST_${label}`;
      state.consists.push({
        id: cId,
        name: label,
        controlMode: 'external_ai',
        vehicles,
        chain: [{ edgeId: 'E1', dir: 1 }],
        headS: 200,
        speed: startSpeedKmh / 3.6,
        maxSpeedMps: startSpeedKmh / 3.6,
        accelMps2: 0.9,
        decelMps2: 1.0,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
      });

      enqueueTask(state, cId, { type: 'dispatch', portalNodeId: 'N_E', label: '级联制动测试' });

      const s2Def = map.signals.find((s) => s.id === 'S2')!;
      const s3Def = map.signals.find((s) => s.id === 'S3')!;
      const s4Def = map.signals.find((s) => s.id === 'S4')!;
      let speedAtS2Kmh: number | null = null;
      let speedAtS3Kmh: number | null = null;

      for (let i = 0; i < 1600; i++) {
        stepSimulation(state, 0.1);
        const c = state.consists.find((x) => x.id === cId);
        if (!c) break;
        if (speedAtS2Kmh === null && c.chain[0].edgeId === 'E2' && c.headS >= s2Def.s) {
          speedAtS2Kmh = Math.abs(c.speed) * 3.6;
        }
        if (speedAtS3Kmh === null && c.chain[0].edgeId === 'E3' && c.headS >= s3Def.s) {
          speedAtS3Kmh = Math.abs(c.speed) * 3.6;
        }
        if (c.chain[0].edgeId === 'E4' && Math.abs(c.speed) < 0.05) {
          break;
        }
      }

      const finalC = state.consists.find((x) => x.id === cId)!;
      expect(state.incidents.length).toBe(0);
      expect(finalC.dispatched).not.toBe(true);
      expect(finalC.chain[0].edgeId).toBe('E4');
      expect(finalC.headS).toBeLessThanOrEqual(s4Def.s - SIGNAL_STANDOFF_M + 0.5);
      expect(speedAtS2Kmh).not.toBeNull();
      expect(speedAtS2Kmh!).toBeLessThanOrEqual(66.5);
      expect(speedAtS3Kmh).not.toBeNull();
      expect(speedAtS3Kmh!).toBeLessThanOrEqual(36.5);
    };

    const dmu = [0, 1, 2, 3].map((i) => makeCar(jp.passengerCoach, `KIHA-C${i}`, i === 0, true));
    const heavyFreight = [
      makeCar(jp.mainlineLoco, 'DF200-C', true, false),
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => makeCar(jp.freightByCargo.fuel, `TAKI-C${i}`, false, true)),
    ];

    runCascadeTest('KIHA75_120', dmu, 120);
    runCascadeTest('DF200_TAKI8_75', heavyFreight, 75);
  });
});
