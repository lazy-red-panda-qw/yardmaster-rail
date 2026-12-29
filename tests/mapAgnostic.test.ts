import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  YardMapData,
  acceptContract,
  callMainlinePickup,
  checkPortalBlockConflict,
  commandGrantExternalClearance,
  commandToggleSignal,
  computeAllGeometries,
  createSimulationState,
  listPortalConnections,
  parseMapJson,
  resolvePortalConnection,
  spawnTestThroughTrain,
  stepSimulation,
} from '../src/core';

function runFor(state: ReturnType<typeof createSimulationState>, sec: number) {
  const step = 0.05;
  for (let i = 0; i < Math.ceil(sec / step); i++) {
    stepSimulation(state, step);
  }
}

/**
 * Synthetic 4-portal double-track station containing ZERO Oakridge IDs.
 * Verifies complete map-agnosticism across contracts, timetable, industry & upgrades.
 */
function buildSyntheticDoubleTrackMap(): YardMapData {
  return {
    id: 'synthetic_double_track',
    name: '合成复线测试站',
    description: '用于验证地图无关性与复线上下行 portal 角色解析。',
    version: '1.0.0',
    signalSystem: 'CN',
    trafficProfile: { mode: 'branch_relaxed', allowPassengerThrough: true },
    bounds: { minX: -200, maxX: 200, minY: -30, maxY: 60 },
    nodes: [
      { id: 'PT_UP_W', kind: 'portal', pos: { x: -190, y: 0 }, portalConfig: { label: '上行西口', direction: 'west', role: 'inbound' } },
      { id: 'PT_UP_E', kind: 'portal', pos: { x: 190, y: 0 }, portalConfig: { label: '上行东口', direction: 'east', role: 'outbound' } },
      { id: 'PT_DN_E', kind: 'portal', pos: { x: 190, y: 12 }, portalConfig: { label: '下行东口', direction: 'east', role: 'inbound' } },
      { id: 'PT_DN_W', kind: 'portal', pos: { x: -190, y: 12 }, portalConfig: { label: '下行西口', direction: 'west', role: 'outbound' } },
      { id: 'J_UP_1', kind: 'junction', pos: { x: -60, y: 0 } },
      { id: 'SW_YD_W', kind: 'switch', pos: { x: -60, y: 12 }, switchConfig: { facingEdgeId: 'E_DN_W', straightEdgeId: 'E_YD_01', divergingEdgeId: 'E_PLAT_CONN', initialState: 'straight', throwDurationSec: 0.4 } },
      { id: 'SW_YD_E', kind: 'switch', pos: { x: 90, y: 12 }, switchConfig: { facingEdgeId: 'E_DN_E', straightEdgeId: 'E_YD_01', divergingEdgeId: 'E_SPUR_LINK', initialState: 'straight', throwDurationSec: 0.4 } },
      { id: 'BUF_COAL', kind: 'buffer', pos: { x: 60, y: 26 } },
      { id: 'BUF_SPUR', kind: 'buffer', pos: { x: 20, y: 26 } },
    ],
    edges: [
      { id: 'E_UP_IN', code: 'UI', name: '上行进站', fromNodeId: 'PT_UP_W', toNodeId: 'J_UP_1', trackType: 'mainline', maxSpeedMps: 14, geometry: { type: 'line' } },
      { id: 'E_UP_OUT', code: 'UO', name: '上行出站', fromNodeId: 'J_UP_1', toNodeId: 'PT_UP_E', trackType: 'mainline', maxSpeedMps: 14, geometry: { type: 'line' } },
      { id: 'E_DN_W', code: 'DW', name: '下行西喉', fromNodeId: 'PT_DN_W', toNodeId: 'SW_YD_W', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_YD_01', code: 'YD1', name: '到发 1 道', fromNodeId: 'SW_YD_W', toNodeId: 'SW_YD_E', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_DN_E', code: 'DE', name: '下行东喉', fromNodeId: 'SW_YD_E', toNodeId: 'PT_DN_E', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_PLAT_CONN', code: 'PC', name: '煤炭专用线', fromNodeId: 'SW_YD_W', toNodeId: 'BUF_COAL', trackType: 'platform', maxSpeedMps: 5, platformCargoTypes: ['coal'], geometry: { type: 'line' } },
      { id: 'E_SPUR_LINK', code: 'SL', name: '东牵出线', fromNodeId: 'SW_YD_E', toNodeId: 'BUF_SPUR', trackType: 'headshunt', maxSpeedMps: 6, allowSwitchback: true, geometry: { type: 'line' } },
    ],
    signals: [],
    initialConsists: [],
  };
}

describe('Phase 3.0 map-agnostic architecture & full-speed virtual portal exit', () => {
  it('runs contract lifecycle on a synthetic 4-portal double-track map with ZERO Oakridge IDs', () => {
    const map = buildSyntheticDoubleTrackMap();
    const state = createSimulationState(map);

    // Portal topology discovery
    const portals = listPortalConnections(map);
    expect(portals.length).toBe(4);
    const dnIn = resolvePortalConnection(map, 'PT_DN_E')!;
    expect(dnIn.edgeId).toBe('E_DN_E');
    expect(dnIn.inwardDir).toBe(-1);
    expect(dnIn.role).toBe('inbound');

    // Dynamic contract generation picks ONLY existing coal platform E_PLAT_COAL (E_PLAT_CONN)
    const avail = state.contracts.filter((c) => c.status === 'available');
    expect(avail.length).toBeGreaterThanOrEqual(4);
    for (const c of avail) {
      expect(c.targetPlatformEdgeId).toBe('E_PLAT_CONN');
    }

    // Accept contract -> manual clearance -> force entry from PT_DN_E exiting PT_DN_W onto E_YD_01
    const ord = avail[0];
    expect(acceptContract(state, ord.id).ok).toBe(true);
    const notice = state.externalTrains[0];
    expect(notice.status).toBe('awaiting_clearance');
    notice.entryPortalNodeId = 'PT_DN_E';
    notice.exitPortalNodeId = 'PT_DN_W';
    notice.targetYardEdgeId = 'E_YD_01';

    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(true);
    runFor(state, 90);

    expect(ord.status).toBe('in_progress');
    expect(notice.status).toBe('completed');
    expect(state.incidents.length).toBe(0);

    // Stage cars on E_PLAT_CONN to unload -> verify industry & promotion to ready_for_pickup
    const cut = state.consists.find((c) => !c.dispatched && c.vehicles.some((v) => v.contractId === ord.id))!;
    cut.chain = [{ edgeId: 'E_PLAT_CONN', dir: 1 }];
    cut.headS = 80;
    runFor(state, 35);
    expect(ord.status).toBe('ready_for_pickup');

    // Move back to E_YD_01 -> call outbound pickup -> dispatch & settle!
    cut.chain = [{ edgeId: 'E_YD_01', dir: 1 }];
    cut.headS = 90;
    const fundsBefore = state.funds;
    expect(callMainlinePickup(state, ord.id).ok).toBe(true);
    const pickupNotice = state.externalTrains.find((n) => n.kind === 'outbound_pickup')!;
    pickupNotice.entryPortalNodeId = 'PT_DN_E';
    pickupNotice.exitPortalNodeId = 'PT_DN_W';
    expect(commandGrantExternalClearance(state, pickupNotice.id).ok).toBe(true);

    runFor(state, 100);
    expect(ord.status).toBe('completed');
    expect(state.funds).toBeGreaterThan(fundsBefore);
    expect(state.incidents.length).toBe(0);
  });

  it('cruises passenger through-train past exit portal at full speed and retains occupancy until tail clears', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    commandToggleSignal(state, 'SIG_M_W_IN');
    commandToggleSignal(state, 'SIG_M_E_OUT');
    commandToggleSignal(state, 'SIG_M_E_IN');
    commandToggleSignal(state, 'SIG_M_W_OUT');

    const notice = spawnTestThroughTrain(state, true);
    runFor(state, 6.2); // spawns at 6.0s
    const ext = state.consists.find((c) => c.id === notice.consistId)!;
    expect(ext).toBeDefined();
    const exitPortalId = ext.externalMission!.exitPortalNodeId;
    const exitConn = resolvePortalConnection(state.map, exitPortalId)!;

    // Step finely until nose crosses exit portal and enters `portalExit`
    let crossedSpeed = 0;
    let sawPortalExitWithOccupancy = false;
    for (let i = 0; i < 1200; i++) {
      stepSimulation(state, 0.05);
      const live = state.consists.find((c) => c.id === notice.consistId);
      if (!live) break;
      if (live.portalExit) {
        if (crossedSpeed === 0) crossedSpeed = Math.abs(live.speed);
        const geo = computeAllGeometries(state)[live.id];
        if (
          live.portalExit.overshootM < geo.totalLength - 2 &&
          geo.occupiedEdgeSpans.some((sp) => sp.edgeId === exitConn.edgeId)
        ) {
          sawPortalExitWithOccupancy = true;
          // Single-track block must remain occupied until tail clears!
          expect(checkPortalBlockConflict(state, exitPortalId).blocked).toBe(true);
        }
      }
    }

    expect(crossedSpeed).toBeGreaterThanOrEqual(12); // Full cruise speed past portal (no early brake!)
    expect(sawPortalExitWithOccupancy).toBe(true);
    expect(notice.status).toBe('completed');
    expect(state.consists.some((c) => c.id === notice.consistId)).toBe(false);
    expect(checkPortalBlockConflict(state, exitPortalId).blocked).toBe(false);
    expect(state.incidents.length).toBe(0);
  });
});
