import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  acceptContract,
  callMainlinePickup,
  commandGrantExternalClearance,
  commandRecallBlockedExternalLoco,
  commandThrowSwitch,
  commandToggleSignal,
  createSimulationState,
  exportSaveJson,
  importSaveJson,
  parseMapJson,
  spawnTestThroughTrain,
  stepSimulation,
} from '../src/core';

function runFor(state: ReturnType<typeof createSimulationState>, sec: number) {
  const step = 0.05;
  for (let i = 0; i < Math.ceil(sec / step); i++) {
    stepSimulation(state, step);
  }
}

describe('external AI mainline trains & timetable', () => {
  it('completes through-pass train obeying M1 mainline signals and awards dispatch fee', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    const beforeFunds = state.funds;
    const notice = spawnTestThroughTrain(state, true);
    runFor(state, 6.5);

    const ext = state.consists.find((c) => c.controlMode === 'external_ai');
    expect(ext).toBeDefined();
    expect(ext!.vehicles.some((v) => v.kind === 'passenger_coach')).toBe(true);

    // Open both directions on M1 to let through train clear smoothly
    commandToggleSignal(state, 'SIG_M_W_IN');
    commandToggleSignal(state, 'SIG_M_E_OUT');
    commandToggleSignal(state, 'SIG_M_E_IN');
    commandToggleSignal(state, 'SIG_M_W_OUT');
    runFor(state, 90);

    expect(notice.status).toBe('completed');
    expect(state.funds).toBeGreaterThan(beforeFunds);
  });

  it('completes inbound_dropoff external AI mission: enters Y2, uncouples cars, and departs opposite portal', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    // Use electric speed for fast deterministic test alignment
    state.interlockingMode = 'stage1_track_circuit';

    const avail = state.contracts.find((c) => c.status === 'available' && c.kind === 'inbound')!;
    acceptContract(state, avail.id);
    const notice = state.externalTrains[0];
    expect(notice.status).toBe('awaiting_clearance');
    notice.entryPortalNodeId = 'N_PORTAL_W';
    notice.exitPortalNodeId = 'N_PORTAL_E';
    notice.targetYardEdgeId = 'E_Y2_W';

    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(true);
    const ext = state.consists.find((c) => c.id === notice.consistId)!;
    expect(ext).toBeDefined();
    expect(ext.controlMode).toBe('external_ai');

    // Align switches W1 -> W2 -> Y2-W & open X1
    commandThrowSwitch(state, 'SW_M_W');
    commandThrowSwitch(state, 'SW_Y1_W');
    commandToggleSignal(state, 'SIG_M_W_IN');
    runFor(state, 55);

    // Freight cars must be uncoupled onto Y2 and contract promoted to in_progress
    expect(avail.status).toBe('in_progress');
    expect(avail.vehicleIds.length).toBeGreaterThan(0);

    // Align exit path Y2 -> Y2_E -> E3(straight) -> E2(diverging) -> H1(diverging) -> E1(diverging) -> East portal & open T3
    commandThrowSwitch(state, 'SW_Y1_E');
    commandThrowSwitch(state, 'SW_HS_SPLIT');
    commandThrowSwitch(state, 'SW_M_E');
    commandToggleSignal(state, 'SIG_Y2_E_OUT');
    runFor(state, 65);

    expect(notice.status).toBe('completed');
    expect(state.incidents.length).toBe(0);
  });

  it('retains the departure check and recall for an already coupled legacy save', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    state.interlockingMode = 'stage1_track_circuit';
    const ord2 = state.contracts.find((c) => c.id === 'ord_starter_out')!;
    const cut = state.consists.find((c) => c.id === 'CUT_P3')!;

    // Stage ready container cut onto Y2-W (dir=1: index 0 is east A-end, index 1 is west B-end)
    cut.chain = [{ edgeId: 'E_Y2_W', dir: 1 }];
    cut.headS = 85;
    // Turn the west-end car (facing approaching west DF loco) into a fuel tankcar to verify hazmat block!
    cut.vehicles[1].cargoType = 'fuel';
    cut.vehicles[1].kind = 'tankcar';

    const callRes = callMainlinePickup(state, ord2.id);
    expect(callRes.ok).toBe(true);
    const notice = state.externalTrains[0];
    expect(notice.status).toBe('awaiting_clearance');
    notice.entryPortalNodeId = 'N_PORTAL_W';
    notice.exitPortalNodeId = 'N_PORTAL_E';

    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(true);
    // A pre-0.5 save may already contain a locomotive attached to the wrong end.
    const incoming = state.consists.find((c) => c.id === notice.consistId)!;
    incoming.vehicles.push(...cut.vehicles.slice().reverse());
    incoming.chain = [{ edgeId: 'E_Y2_W', dir: -1 }];
    incoming.headS = 30;
    incoming.activeRoute = null;
    incoming.tasks = [];
    incoming.speed = 0;
    incoming.externalMission!.phase = 'servicing';
    incoming.externalMission!.serviceTimerSec = 0.1;
    state.consists = state.consists.filter((c) => c !== cut);
    const restored = importSaveJson(exportSaveJson(state));
    runFor(restored, 1);
    const ext = restored.consists.find((c) => c.id === notice.consistId)!;
    expect(ext).toBeDefined();
    expect(ext.externalMission?.hazmatBlockedReason).toContain('隔离车');
    const order = restored.contracts.find((c) => c.id === ord2.id)!;
    expect(order.hazmatWarning).toContain('隔离车');

    // Recalling the blocked loco uncouples the freight cut and lets the loco depart cleanly
    const recalled = commandRecallBlockedExternalLoco(restored, ext.id);
    expect(recalled).toBe(true);
    expect(order.pickupCalled).toBe(false);
    expect(ext.externalMission?.phase).toBe('departing');
    expect(ext.vehicles.length).toBe(1);
  });
});
