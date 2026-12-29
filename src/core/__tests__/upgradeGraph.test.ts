import { describe, expect, it } from 'vitest';
import oakridgeData from '../../../public/maps/industrial_branch_yard.json';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  UPGRADE_CATALOG,
  buildUpgradeGraph,
  createSimulationState,
  parseMapJson,
  purchaseUpgrade,
} from '../index';

describe('Phase 3.2e-C upgrade DAG graph & multi-map facility mapping', () => {
  it('derives edges 1-to-1 from UPGRADE_CATALOG.requires with strict acyclicity', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(oakridgeData)));
    const graph = buildUpgradeGraph(state);

    const expectedPairs: string[] = [];
    for (const def of UPGRADE_CATALOG) {
      for (const req of def.requires ?? []) {
        expectedPairs.push(`${req}->${def.id}`);
      }
    }
    const actualPairs = graph.edges.map((e) => `${e.fromId}->${e.toId}`);
    expect(actualPairs.sort()).toEqual(expectedPairs.sort());

    // Strict topological ordering (tier(from) < tier(to) guarantees DAG is acyclic)
    for (const e of graph.edges) {
      expect(graph.nodeMap[e.fromId].tier).toBeLessThan(graph.nodeMap[e.toId].tier);
    }
  });

  it('computes recursive upstreamIds and downstreamIds accurately', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(oakridgeData)));
    const graph = buildUpgradeGraph(state);

    expect(graph.nodeMap.ars_auto_routing.upstreamIds.sort()).toEqual(
      ['electric_switches', 'interlocking', 'track_circuit'].sort()
    );
    expect(graph.nodeMap.track_circuit.downstreamIds.sort()).toEqual(
      ['ars_auto_routing', 'electric_switches', 'interlocking'].sort()
    );
    expect(graph.nodeMap.p3_container.downstreamIds).toEqual(['p3_hazmat']);
    expect(graph.nodeMap.p3_hazmat.upstreamIds).toEqual(['p3_container']);
    expect(graph.nodeMap.p1_crane_1.downstreamIds).toEqual(['p1_crane_2']);
  });

  it('evaluates all four states (locked / insufficient_funds / available / unlocked) & missingFunds accurately', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(oakridgeData)));
    const tcCost = UPGRADE_CATALOG.find((u) => u.id === 'track_circuit')!.cost;

    // 1. locked (prerequisite unmet)
    state.funds = 500000;
    let graph = buildUpgradeGraph(state);
    expect(graph.nodeMap.electric_switches.status).toBe('locked');
    expect(graph.nodeMap.electric_switches.prereqDetails[0].met).toBe(false);

    // 2. insufficient_funds (exact 1-unit boundary below cost)
    state.funds = tcCost - 1;
    graph = buildUpgradeGraph(state);
    expect(graph.nodeMap.track_circuit.status).toBe('insufficient_funds');
    expect(graph.nodeMap.track_circuit.missingFunds).toBe(1);

    // 3. available (exact boundary === cost)
    state.funds = tcCost;
    graph = buildUpgradeGraph(state);
    expect(graph.nodeMap.track_circuit.status).toBe('available');
    expect(graph.nodeMap.track_circuit.missingFunds).toBe(0);

    // 4. unlocked after purchase + downstream edge turns 'ready'
    expect(purchaseUpgrade(state, 'track_circuit').ok).toBe(true);
    graph = buildUpgradeGraph(state);
    expect(graph.nodeMap.track_circuit.status).toBe('unlocked');
    expect(graph.nodeMap.track_circuit.isInitialEquipped).toBe(false);
    const edgeToElec = graph.edges.find(
      (e) => e.fromId === 'track_circuit' && e.toId === 'electric_switches'
    );
    expect(edgeToElec?.state).toBe('ready');
    expect(graph.nodeMap.electric_switches.status).toBe('insufficient_funds');
  });

  it('preserves Oakridge copy and dynamically maps JR Yokkaichi platforms (CEM/FT/OIL) without P1/P2/P3 leaks', () => {
    // Oakridge keeps exact legacy names
    const oakState = createSimulationState(parseMapJson(JSON.stringify(oakridgeData)));
    const oakGraph = buildUpgradeGraph(oakState);
    expect(oakGraph.nodeMap.p1_crane_1.displayTitle).toBe('P1 煤炭卸车机 I 级');
    expect(oakGraph.nodeMap.p1_crane_1.affectedTargets).toContain('P1');
    expect(oakGraph.nodeMap.p2_dock_1.displayTitle).toBe('P2 仓储叉车扩编 I 级');
    expect(oakGraph.nodeMap.p2_dock_1.affectedTargets).toContain('P2');
    expect(oakGraph.nodeMap.p3_hazmat.affectedTargets).toContain('P3');

    // JR Yokkaichi dynamically maps to CEM1/CEM2, FT1/FT2, OIL1/OIL2 with ZERO Oakridge leaks
    const yokState = createSimulationState(parseMapJson(JSON.stringify(yokkaichiData)));
    const yokGraph = buildUpgradeGraph(yokState);
    const platformIds = [
      'p1_crane_1',
      'p1_crane_2',
      'p2_dock_1',
      'p2_dock_2',
      'p3_container',
      'p3_hazmat',
    ] as const;
    for (const id of platformIds) {
      const n = yokGraph.nodeMap[id];
      expect(n.displayTitle).not.toContain('煤炭卸车机');
      expect(n.displayTitle).not.toMatch(/\bP[123]\b/);
      expect(n.displayDescription).not.toMatch(/\bP[123]\b/);
      expect(n.affectedTargets.join(',')).not.toMatch(/\bP[123]\b/);
    }

    expect(yokGraph.nodeMap.p1_crane_1.affectedTargets).toEqual(
      expect.arrayContaining(['CEM1'])
    );
    expect(yokGraph.nodeMap.p2_dock_1.affectedTargets).toEqual(
      expect.arrayContaining(['FT1'])
    );
    expect(yokGraph.nodeMap.p3_container.affectedTargets).toEqual(
      expect.arrayContaining(['FT1'])
    );
    expect(yokGraph.nodeMap.p3_hazmat.affectedTargets).toEqual(
      expect.arrayContaining(['OIL1'])
    );

    // Pre-equipped upgrades on Yokkaichi are flagged as initial equipped
    expect(yokGraph.nodeMap.ars_auto_routing.status).toBe('unlocked');
    expect(yokGraph.nodeMap.ars_auto_routing.isInitialEquipped).toBe(true);
    expect(yokGraph.nodeMap.p3_hazmat.status).toBe('unlocked');
    expect(yokGraph.nodeMap.p3_hazmat.isInitialEquipped).toBe(true);
  });
});
