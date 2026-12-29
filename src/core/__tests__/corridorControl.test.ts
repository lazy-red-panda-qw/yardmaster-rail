import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  YardMapData,
  computeAllGeometries,
  createSimulationState,
  detectDeadlockCycles,
  enqueueTask,
  getCorridorSummaryStats,
  getCorridorTopology,
  isSafeRefugeEdge,
  parseMapJson,
  scheduleExternalTrain,
  setInterlockedRouteForConsist,
  stepSimulation,
} from '../index';

/**
 * Station A (2 parallel tracks: A1, A2) -- 3-section single-track corridor (C1, C2, C3) -- Station B (2 parallel tracks: B1, B2)
 */
function createSingleTrackCorridorMap(): YardMapData {
  return {
    id: 'test_corridor_lock',
    name: '双向单线走廊测试图',
    description: 'Two 2-track stations linked by a 3-section single-track corridor',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage2_interlocking',
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -20, maxX: 660, minY: -80, maxY: 80 },
    nodes: [
      { id: 'NA_W1', kind: 'buffer', pos: { x: 0, y: 0 } },
      { id: 'NA_W2', kind: 'buffer', pos: { x: 0, y: 20 } },
      {
        id: 'SW_A',
        name: 'SWA',
        kind: 'switch',
        pos: { x: 140, y: 0 },
        switchConfig: {
          facingEdgeId: 'E_C1',
          straightEdgeId: 'E_A1',
          divergingEdgeId: 'E_A2',
          initialState: 'straight',
          throwDurationSec: 0.4,
        },
      },
      { id: 'J_C12', kind: 'junction', pos: { x: 260, y: 0 } },
      { id: 'J_C23', kind: 'junction', pos: { x: 380, y: 0 } },
      {
        id: 'SW_B',
        name: 'SWB',
        kind: 'switch',
        pos: { x: 500, y: 0 },
        switchConfig: {
          facingEdgeId: 'E_C3',
          straightEdgeId: 'E_B1',
          divergingEdgeId: 'E_B2',
          initialState: 'straight',
          throwDurationSec: 0.4,
        },
      },
      { id: 'NB_E1', kind: 'buffer', pos: { x: 640, y: 0 } },
      { id: 'NB_E2', kind: 'buffer', pos: { x: 640, y: 20 } },
    ],
    edges: [
      { id: 'E_A1', code: 'A1', name: 'A站1道', fromNodeId: 'NA_W1', toNodeId: 'SW_A', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
      { id: 'E_A2', code: 'A2', name: 'A站2道', fromNodeId: 'NA_W2', toNodeId: 'SW_A', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
      { id: 'E_C1', code: 'C1', name: '走廊1', fromNodeId: 'SW_A', toNodeId: 'J_C12', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_C2', code: 'C2', name: '走廊2', fromNodeId: 'J_C12', toNodeId: 'J_C23', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_C3', code: 'C3', name: '走廊3', fromNodeId: 'J_C23', toNodeId: 'SW_B', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_B1', code: 'B1', name: 'B站1道', fromNodeId: 'SW_B', toNodeId: 'NB_E1', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
      { id: 'E_B2', code: 'B2', name: 'B站2道', fromNodeId: 'SW_B', toNodeId: 'NB_E2', trackType: 'yard', maxSpeedMps: 10, geometry: { type: 'line' } },
    ],
    signals: [
      { id: 'S_A1_E', name: 'A1出', kind: 'main', edgeId: 'E_A1', s: 120, direction: 1, initialAspect: 'red' },
      { id: 'S_A2_E', name: 'A2出', kind: 'main', edgeId: 'E_A2', s: 120, direction: 1, initialAspect: 'red' },
      { id: 'S_C1_E', name: 'C1东', kind: 'main', edgeId: 'E_C1', s: 100, direction: 1, initialAspect: 'red' },
      { id: 'S_C2_E', name: 'C2东', kind: 'main', edgeId: 'E_C2', s: 100, direction: 1, initialAspect: 'red' },
      { id: 'S_B1_W', name: 'B1出', kind: 'main', edgeId: 'E_B1', s: 20, direction: -1, initialAspect: 'red' },
      { id: 'S_B2_W', name: 'B2出', kind: 'main', edgeId: 'E_B2', s: 20, direction: -1, initialAspect: 'red' },
      { id: 'S_C3_W', name: 'C3西', kind: 'main', edgeId: 'E_C3', s: 20, direction: -1, initialAspect: 'red' },
      { id: 'S_C2_W', name: 'C2西', kind: 'main', edgeId: 'E_C2', s: 20, direction: -1, initialAspect: 'red' },
    ],
    initialConsists: [
      {
        id: 'T_E1',
        name: '东行1',
        edgeId: 'E_A1',
        headS: 80,
        dir: 1,
        maxSpeedMps: 10,
        vehicles: [
          { id: 'v_e1', code: 'DF200-1', kind: 'mainline_loco', length: 18, width: 3, color: '#B84A39', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
      {
        id: 'T_E2',
        name: '东行2',
        edgeId: 'E_A2',
        headS: 80,
        dir: 1,
        maxSpeedMps: 10,
        vehicles: [
          { id: 'v_e2', code: 'DF200-2', kind: 'mainline_loco', length: 18, width: 3, color: '#B84A39', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
      {
        id: 'T_W1',
        name: '西行1',
        edgeId: 'E_B1',
        headS: 50,
        dir: -1,
        maxSpeedMps: 10,
        vehicles: [
          { id: 'v_w1', code: 'DF200-3', kind: 'mainline_loco', length: 18, width: 3, color: '#4E8A87', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
    ],
  };
}

describe('Phase 3.2i corridor direction lock, safe refuge, wait-for cycle detection & Yokkaichi stress test', () => {
  it('detects single-track bidirectional corridor and enforces opposing direction lock', () => {
    const state = createSimulationState(createSingleTrackCorridorMap());
    const topo = getCorridorTopology(state.map);

    // C1, C2, C3 must be grouped into a single bidirectional bottleneck corridor and marked no-stop
    const corId = topo.edgeToCorridorId['E_C2'];
    expect(corId).toBeTruthy();
    const cor = topo.corridorById[corId!];
    expect(cor.kind).toBe('single_track_bottleneck');
    expect(cor.edgeIds.length).toBe(3);
    expect(cor.isBidirectional).toBe(true);
    expect(topo.edgeInfo['E_C1'].isNoStopZone).toBe(true);
    expect(topo.edgeInfo['E_C2'].isNoStopZone).toBe(true);
    expect(topo.edgeInfo['E_C3'].isNoStopZone).toBe(true);
    expect(isSafeRefugeEdge(topo, 'E_C2', 18)).toBe(false);
    expect(isSafeRefugeEdge(topo, 'E_A1', 18)).toBe(true);
    expect(isSafeRefugeEdge(topo, 'E_B1', 18)).toBe(true);

    // Eastbound T_E1 locks A1 -> C1 -> C2 -> C3 -> B2
    enqueueTask(state, 'T_E1', { type: 'move', targetEdgeId: 'E_B2', targetS: 90, label: '东行' });
    enqueueTask(state, 'T_W1', { type: 'move', targetEdgeId: 'E_A2', targetS: 40, label: '西行' });
    const geos = computeAllGeometries(state);

    const resE = setInterlockedRouteForConsist(state, 'T_E1', { geos });
    expect(resE.ok).toBe(true);

    // Opposing T_W1 MUST be held outside the corridor
    const resW = setInterlockedRouteForConsist(state, 'T_W1', { geos });
    expect(resW.ok).toBe(false);
    expect(resW.reason).toContain('对向');
    expect(state.signals['S_B1_W'].aspect).toBe('red');
  });

  it('blocks a 2nd same-direction train when only 1 free refuge track exists beyond the corridor & never stops inside no-stop corridor', () => {
    const state = createSimulationState(createSingleTrackCorridorMap());
    // Leave T_W1 parked on B1, so B2 is the ONLY free refuge track at Station B!
    enqueueTask(state, 'T_E1', { type: 'move', targetEdgeId: 'E_B2', targetS: 90, label: '东行1->B2' });
    enqueueTask(state, 'T_E2', { type: 'move', targetEdgeId: 'E_B2', targetS: 70, label: '东行2->B2' });
    const geos = computeAllGeometries(state);

    const res1 = setInterlockedRouteForConsist(state, 'T_E1', { geos });
    expect(res1.ok).toBe(true);
    expect(res1.partial).toBeFalsy();

    // T_E2 MUST NOT follow into C1..C3 because B1 is occupied and B2 is claimed by T_E1 (0 other free refuges!)
    const res2 = setInterlockedRouteForConsist(state, 'T_E2', { geos });
    expect(res2.ok).toBe(false);
    expect(res2.reason).toContain('落脚股道不足');

    // Progressive fallback MUST NEVER truncate inside C1/C2/C3 even if B2 were directly occupied
    const state2 = createSimulationState(createSingleTrackCorridorMap());
    // Put a static blocker inside B2 as well so BOTH B1 and B2 are occupied
    state2.consists.push({
      id: 'BLK_B2',
      name: 'B2占车',
      vehicles: [{ id: 'vb2', code: 'WAMU-9', kind: 'boxcar', length: 14, width: 3, color: '#855840', cargoType: 'general', cargoLoaded: true, isLocomotive: false, flipped: false }],
      chain: [{ edgeId: 'E_B2', dir: 1 }],
      headS: 80,
      speed: 0,
      maxSpeedMps: 6,
      accelMps2: 1,
      decelMps2: 1,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    });
    enqueueTask(state2, 'T_E1', { type: 'move', targetEdgeId: 'E_B2', targetS: 30, label: '东行->B2' });
    const resBlocked = setInterlockedRouteForConsist(state2, 'T_E1', { geos: computeAllGeometries(state2) });
    // MUST refuse partial lock inside C1/C2/C3!
    expect(resBlocked.ok).toBe(false);
    expect(resBlocked.partial).toBeFalsy();
  });

  it('detects a 3-consist deadlock cycle (A->B->C->A) accurately and returns [] for acyclic chain (A->B->C)', () => {
    // 1. 3-consist cycle A -> B -> C -> A via ARS conflict blockers
    const stateCycle = createSimulationState(createSingleTrackCorridorMap());
    const [a, b, c] = stateCycle.consists;
    a.aiState = 'waiting_signal';
    b.aiState = 'waiting_signal';
    c.aiState = 'waiting_signal';
    a.arsConflict = { kind: 'edge_locked', blockingConsistId: b.id, edgeId: 'E_C1' };
    b.arsConflict = { kind: 'edge_locked', blockingConsistId: c.id, edgeId: 'E_C2' };
    c.arsConflict = { kind: 'edge_locked', blockingConsistId: a.id, edgeId: 'E_C3' };

    const cycles = detectDeadlockCycles(stateCycle);
    expect(cycles.length).toBe(1);
    expect(cycles[0].consistIds.length).toBe(3);
    expect(cycles[0].consistIds.sort()).toEqual([a.id, b.id, c.id].sort());

    // 2. Acyclic chain A -> B -> C (no edge C -> A)
    c.arsConflict = undefined;
    c.aiState = 'moving';
    expect(detectDeadlockCycles(stateCycle)).toEqual([]);
  });

  it('survives 30 simulated minutes of high-density bidirectional traffic on JR Yokkaichi with 0 collisions and 0 persistent (>30s) deadlocks', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const stats = getCorridorSummaryStats(map);
    expect(stats.singleTrackBottlenecks).toBeGreaterThan(0);
    expect(stats.noStopZoneEdges).toBeGreaterThan(0);

    const state = createSimulationState(map);
    expect(state.upgrades.arsAutoRouting).toBe(true);

    const portals = map.nodes.filter((n) => n.kind === 'portal');
    const inboundPortals = portals.filter((p) => p.portalConfig?.role !== 'outbound');
    const outboundPortals = portals.filter((p) => p.portalConfig?.role !== 'inbound');

    let scheduledThrough = 0;
    let scheduledInbound = 0;
    let maxDeadlockDurationSec = 0;

    const TOTAL_SIM_SEC = 1800; // 30 minutes
    const DT = 0.25;
    let nextThroughAt = 5;
    let nextInboundAt = 35;

    for (let t = 0; t < TOTAL_SIM_SEC; t += DT) {
      // High-density bidirectional through trains every 90s (realistic opposite-side west <-> east paths)
      if (state.simTimeSec >= nextThroughAt) {
        nextThroughAt = state.simTimeSec + 90;
        const entryP = inboundPortals[scheduledThrough % inboundPortals.length];
        const exitCandidates = outboundPortals.filter(
          (p) =>
            p.id !== entryP.id &&
            p.portalConfig?.direction !== entryP.portalConfig?.direction
        );
        const exitP =
          exitCandidates[scheduledThrough % exitCandidates.length] ??
          outboundPortals.find((p) => p.id !== entryP.id) ??
          outboundPortals[0];
        scheduleExternalTrain(state, {
          kind: 'through_pass',
          label: `高压过路${scheduledThrough + 1}`,
          entryPortalNodeId: entryP.id,
          exitPortalNodeId: exitP.id,
          delaySec: 0,
          isPassenger: scheduledThrough % 2 === 0,
          requireManualClearance: false,
        });
        scheduledThrough += 1;
      }

      // Periodic inbound freight drops every 240s (auto-released, capped so yard doesn't fill infinitely without player shunter unloading)
      if (state.simTimeSec >= nextInboundAt && scheduledInbound < 4) {
        nextInboundAt = state.simTimeSec + 240;
        const entryP = inboundPortals[(scheduledInbound + 1) % inboundPortals.length];
        const exitCandidates = outboundPortals.filter(
          (p) =>
            p.id !== entryP.id &&
            p.portalConfig?.direction !== entryP.portalConfig?.direction
        );
        const exitP = exitCandidates[0] ?? outboundPortals[0];
        scheduleExternalTrain(state, {
          kind: 'inbound_dropoff',
          label: `高压到达${scheduledInbound + 1}`,
          entryPortalNodeId: entryP.id,
          exitPortalNodeId: exitP.id,
          delaySec: 0,
          requireManualClearance: false,
        });
        scheduledInbound += 1;
      }

      stepSimulation(state, DT);

      for (const dl of state.activeDeadlocks ?? []) {
        if (dl.durationSec > maxDeadlockDurationSec) {
          maxDeadlockDurationSec = dl.durationSec;
        }
      }
    }

    const completedThrough = state.externalTrains.filter(
      (n) => n.kind === 'through_pass' && n.status === 'completed'
    ).length;
    const completedInbound = state.externalTrains.filter(
      (n) => n.kind === 'inbound_dropoff' && n.status === 'completed'
    ).length;
    const persistentOver30s = (state.activeDeadlocks ?? []).filter(
      (d) => d.durationSec >= 30
    ).length;

    // Emit structured summary for test reporting
    const activeDls = (state.activeDeadlocks ?? []).map((d) => ({
      summary: d.summary,
      durationSec: Number(d.durationSec.toFixed(1)),
      edges: d.edgeIds.map((eid) => map.edges.find((e) => e.id === eid)?.code ?? eid),
      consists: d.consistIds.map((cid) => {
        const c = state.consists.find((x) => x.id === cid);
        return {
          id: cid,
          name: c?.name,
          at: c?.chain[0] ? (map.edges.find((e) => e.id === c.chain[0].edgeId)?.code ?? c.chain[0].edgeId) : '?',
          aiState: c?.aiState,
          wait: c?.waitReason,
          ars: c?.arsBlockReason,
          dest: c?.externalMission?.exitPortalNodeId,
        };
      }),
    }));
    console.log(
      '[Phase 3.2i Yokkaichi 30m Stress]',
      JSON.stringify({
        stats,
        scheduledThrough,
        completedThrough,
        scheduledInbound,
        completedInbound,
        incidents: state.incidents.length,
        maxDeadlockDurationSec: Number(maxDeadlockDurationSec.toFixed(1)),
        persistentOver30s,
        dispatchedCount: state.dispatchedCount,
        activeDls,
      })
    );

    expect(state.incidents.length).toBe(0);
    expect(maxDeadlockDurationSec).toBeLessThan(30);
    expect(persistentOver30s).toBe(0);
    expect(completedThrough + completedInbound).toBeGreaterThanOrEqual(4);
  }, 90000);
});
