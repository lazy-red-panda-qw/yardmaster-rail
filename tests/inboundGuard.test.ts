import { describe, expect, it } from 'vitest';
import yokkaichiData from '../public/maps/yokkaichi_jr_yard.json';
import {
  acceptContract,
  commandGrantExternalClearance,
  createSimulationState,
  listPortalConnections,
  parseMapJson,
  stepSimulation,
} from '../src/core';

describe('Phase 3.2c inbound premature uncoupling guard', () => {
  it('never uncouples freight cars on a portal throat when initial targetYardEdgeId is invalid/unreachable', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);

    const inbound = state.contracts.find((c) => c.status === 'available' && c.kind === 'inbound');
    expect(inbound).toBeDefined();
    expect(acceptContract(state, inbound!.id).ok).toBe(true);

    const notice = state.externalTrains.find((t) => t.contractId === inbound!.id)!;
    expect(notice).toBeDefined();

    // Deliberately point targetYardEdgeId at a bogus/unreachable edge ID
    notice.targetYardEdgeId = 'E_NON_EXISTENT_999';

    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(true);
    const ext = state.consists.find((c) => c.id === notice.consistId)!;
    expect(ext).toBeDefined();

    const portalEdges = new Set(listPortalConnections(map).map((p) => p.edgeId));
    const initialTotalCars = ext.vehicles.length;
    expect(initialTotalCars).toBeGreaterThan(1);

    // Advance 5 seconds (50 ticks)
    for (let i = 0; i < 50; i++) {
      stepSimulation(state, 0.1);
    }

    // Check: if any consist still sits on a portal throat edge, freight cars MUST remain coupled to the loco!
    for (const c of state.consists) {
      if (c.dispatched) continue;
      const onPortal = c.chain.some((seg) => portalEdges.has(seg.edgeId));
      if (onPortal && c.vehicles.some((v) => !v.isLocomotive)) {
        expect(
          c.vehicles.some((v) => v.isLocomotive),
          `freight cut was prematurely uncoupled on portal throat ${c.chain[0].edgeId}!`
        ).toBe(true);
      }
    }

    // Also verify the train was automatically reassigned to a valid reachable yard edge
    expect(ext.externalMission?.targetYardEdgeId).not.toBe('E_NON_EXISTENT_999');
    const assignedEdge = map.edges.find((e) => e.id === ext.externalMission?.targetYardEdgeId);
    expect(assignedEdge?.trackType).toBe('yard');
  });

  it('holds inbound consist safely with waitReason when every yard track is disconnected', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);

    // Make all yard edges unavailable via non-existent mission edge & zero speed check:
    const inbound = state.contracts.find((c) => c.status === 'available' && c.kind === 'inbound')!;
    expect(acceptContract(state, inbound.id).ok).toBe(true);
    const notice = state.externalTrains.find((t) => t.contractId === inbound.id)!;
    expect(commandGrantExternalClearance(state, notice.id).ok).toBe(true);
    const ext = state.consists.find((c) => c.id === notice.consistId)!;

    // Force an artificial stuck state right on the portal edge with empty task queue
    ext.tasks = [];
    ext.activeRoute = null;
    ext.speed = 0;
    ext.externalMission!.phase = 'entering_yard';
    ext.externalMission!.targetYardEdgeId = 'E_BLOCKED_NONE';

    for (let i = 0; i < 30; i++) {
      stepSimulation(state, 0.1);
    }

    // Must NOT enter servicing or drop freight on the portal throat!
    expect(ext.externalMission?.phase).toBe('entering_yard');
    expect(ext.vehicles.length).toBeGreaterThan(1);
    expect(ext.vehicles.some((v) => v.isLocomotive)).toBe(true);
  });
});
