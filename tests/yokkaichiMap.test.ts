import { describe, expect, it } from 'vitest';
import yokkaichiData from '../public/maps/yokkaichi_jr_yard.json';
import {
  createSimulationState,
  enqueueTask,
  getCompiledEdges,
  parseMapJson,
  spawnTestThroughTrain,
  stepSimulation,
  validateMap,
} from '../src/core';
import {
  computeSignalWorldAnchor,
  getYardTrackStaticCache,
} from '../src/renderer/switchGeometry';

describe('JR Yokkaichi real-world OSM map integrity & smoke test', () => {
  it('passes validateMap() with authentic JP topology (switches, crossings, double-track portals)', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const validation = validateMap(map);
    expect(validation.valid).toBe(true);
    expect(map.signalSystem).toBe('JP');
    expect(typeof map.northAngleDeg).toBe('number');
    expect(Number.isFinite(map.northAngleDeg)).toBe(true);

    const switches = map.nodes.filter((n) => n.kind === 'switch');
    const crossings = map.nodes.filter((n) => n.kind === 'crossing');
    const portals = map.nodes.filter((n) => n.kind === 'portal');
    const platforms = map.edges.filter((e) => e.trackType === 'platform');

    expect(switches.length).toBeGreaterThanOrEqual(60);
    expect(crossings.length).toBe(2);
    expect(portals.length).toBe(4);
    expect(portals.some((p) => p.portalConfig?.role === 'inbound')).toBe(true);
    expect(portals.some((p) => p.portalConfig?.role === 'outbound')).toBe(true);
    expect(platforms.some((e) => e.platformCargoTypes?.includes('fuel'))).toBe(true);
    expect(platforms.some((e) => e.platformCargoTypes?.includes('ore'))).toBe(true);
    expect(platforms.some((e) => e.platformCargoTypes?.includes('container'))).toBe(true);

    // Verify real OSM basemap layers
    expect(map.basemap).toBeDefined();
    expect(map.basemap!.waterPolygons.length + map.basemap!.waterways.length).toBeGreaterThan(0);
    expect(map.basemap!.roads.length).toBeGreaterThan(0);
    expect(map.basemap!.buildings.length).toBeGreaterThan(0);
    expect(
      map.basemap!.buildings.filter((b) => b.kind === 'tank' || b.kind === 'silo').length
    ).toBeGreaterThan(0);

    // Verify industrial branches (PT1 / Port / Cosmo) are strictly 'lead', NEVER 'yard'
    const branchEdges = map.edges.filter((e) =>
      /^(PT|CS|CM)/.test(e.code) || /四日市港線|末広橋梁|コスモ石油|太平洋セメント/.test(e.name)
    );
    expect(branchEdges.length).toBeGreaterThan(0);
    for (const be of branchEdges) {
      expect(be.trackType, `${be.code} (${be.name}) should not be yard`).not.toBe('yard');
    }

    // Verify all platform codes are human-readable semantic codes (not raw numeric IDs)
    for (const pe of platforms) {
      expect(/^\d+$/.test(pe.code), `platform ${pe.id} has numeric code ${pe.code}`).toBe(false);
    }

    // Verify signal count includes auto-block intermediate signals within safe realistic range
    expect(map.signals.length).toBeGreaterThanOrEqual(20);
    expect(map.signals.length).toBeLessThanOrEqual(65);

    // Verify auto-block subdivision capped all mainline/lead edges <= 220m
    const compiledForLen = getCompiledEdges(map);
    for (const e of map.edges) {
      if (e.trackType === 'mainline' || e.trackType === 'lead') {
        expect(
          compiledForLen[e.id].length,
          `${e.code} (${e.trackType}) exceeds 220m block cap`
        ).toBeLessThanOrEqual(220.5);
      }
    }

    // Every node connects to at least one edge (no isolated nodes)
    const connectedIds = new Set<string>();
    for (const e of map.edges) {
      connectedIds.add(e.fromNodeId);
      connectedIds.add(e.toNodeId);
    }
    for (const n of map.nodes) {
      expect(connectedIds.has(n.id), `isolated node ${n.id}`).toBe(true);
    }
  });

  it('builds static turnout/crossing geometry cache without NaN and verifies signal clearances', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const compiled = getCompiledEdges(map);
    const cache = getYardTrackStaticCache(map, compiled);

    expect(Object.keys(cache.turnouts).length).toBe(
      map.nodes.filter((n) => n.kind === 'switch').length
    );
    expect(Object.keys(cache.crossings).length).toBe(2);

    for (const st of Object.values(cache.turnouts)) {
      expect(Number.isFinite(st.frog.theoreticalTip.x)).toBe(true);
      expect(Number.isFinite(st.frog.theoreticalTip.y)).toBe(true);
      expect(Number.isFinite(st.bbox.minX)).toBe(true);
    }

    // Strict geometric clearance check on every auto-generated signal
    const nodeById = new Map(map.nodes.map((n) => [n.id, n]));
    for (const sig of map.signals) {
      const anchor = computeSignalWorldAnchor(sig, compiled, map.signalSystem);
      expect(anchor, `signal ${sig.id} anchor`).not.toBeNull();
      const selfEdge = compiled[sig.edgeId].edge;

      for (const [nodeId, distFromNode] of [
        [selfEdge.fromNodeId, sig.s] as const,
        [selfEdge.toNodeId, compiled[sig.edgeId].length - sig.s] as const,
      ]) {
        const node = nodeById.get(nodeId);
        if (node?.kind === 'switch' && node.switchConfig) {
          const isTrailing =
            node.switchConfig.straightEdgeId === sig.edgeId ||
            node.switchConfig.divergingEdgeId === sig.edgeId;
          if (isTrailing) {
            const sleeperEnd = (cache.turnouts[nodeId]?.frog.frogDistA ?? 10.4) + 2.4;
            expect(
              distFromNode,
              `${sig.id} too close to ${nodeId} (${distFromNode.toFixed(1)}m <= ${sleeperEnd.toFixed(1)}m)`
            ).toBeGreaterThan(sleeperEnd);
          }
        }
      }

      let minOther = Infinity;
      for (const otherEdge of map.edges) {
        if (otherEdge.id === sig.edgeId) continue;
        for (const sp of compiled[otherEdge.id].samples) {
          const d = Math.hypot(sp.x - anchor!.mastPos.x, sp.y - anchor!.mastPos.y);
          if (d < minOther) minOther = d;
        }
      }
      expect(
        minOther,
        `${sig.id} mast only ${minOther.toFixed(2)}m from adjacent track`
      ).toBeGreaterThanOrEqual(1.8);
    }
  });

  it('runs a 60-second end-to-end simulation smoke test cleanly with zero NaN or incidents', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);

    expect(state.funds).toBe(65000);
    expect(state.consists.length).toBe(2);
    expect(state.contracts.length).toBeGreaterThanOrEqual(3);
    expect(state.interlockingMode).toBe('stage2_interlocking');
    expect(state.upgrades.electricSwitches).toBe(true);
    expect(state.upgrades.arsAutoRouting).toBe(true);
    expect(state.arsMainlineEnabled).toBe(true);
    expect(state.arsShuntingEnabled).toBe(true);
    expect(state.upgrades.p3ContainerUnlocked).toBe(true);
    expect(state.upgrades.p3HazmatUnlocked).toBe(true);
    expect(map.cameraBookmarks?.length).toBe(4);

    // Spawn a passenger through train on Kansai Main Line
    spawnTestThroughTrain(state, true);

    // Verify dynamically generated contracts use readable semantic destination hints
    const sampleContract = state.contracts.find((c) => c.carSpecs.length > 0);
    if (sampleContract) {
      const targetEdge = map.edges.find((e) => e.id === sampleContract.carSpecs[0].targetPlatformEdgeId);
      expect(targetEdge).toBeDefined();
      expect(/^\d+$/.test(targetEdge!.code)).toBe(false);
    }

    // Enqueue a move order for the primary DE10 shunter onto a platform/yard edge
    const de10 = state.consists[0];
    const targetEdge = map.edges.find(
      (e) => e.id !== de10.chain[0].edgeId && e.trackType === 'yard'
    )!;
    enqueueTask(state, de10.id, {
      type: 'move',
      targetEdgeId: targetEdge.id,
      label: '烟雾测试调车',
    });

    for (let i = 0; i < 600; i++) {
      stepSimulation(state, 0.1);
    }

    expect(state.incidents.length).toBe(0);
    for (const c of state.consists) {
      expect(Number.isFinite(c.headS)).toBe(true);
      expect(Number.isFinite(c.speed)).toBe(true);
      expect(c.derailed).toBe(false);
    }
  });
});
