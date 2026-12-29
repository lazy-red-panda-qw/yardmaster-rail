import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import yokkaichi from '../public/maps/yokkaichi_jr_yard.json';
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_INITIAL_FUNDS,
  RewindHistory,
  createSimulationState,
  exportSaveJson,
  importSaveJson,
  migrateSimState,
  parseMapJson,
  restoreRuntimeSnapshot,
  serializeRuntimeSnapshot,
  stepSimulation,
} from '../src/core';

function deepFreeze(value: unknown): void {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
}

describe('storage & schema migration', () => {
  it('rewinds from 19 to 4 seconds, discards future history and bounds the timeline', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    const history = new RewindHistory();
    history.reset(state);
    for (let i = 0; i < 76; i++) {
      stepSimulation(state, 0.25);
      history.capture(state);
    }
    const restored = history.rewind(state)!;
    expect(restored.simTimeSec).toBeCloseTo(4, 0);
    expect(history.count(restored.simTimeSec)).toBe(0);
    expect(history.rewind(restored)).toBeNull();
    for (let i = 0; i < 680; i++) {
      stepSimulation(restored, 0.25);
      history.capture(restored);
    }
    expect(history.count(restored.simTimeSec)).toBe(10);
    let current = restored;
    for (let i = 0; i < 10; i++) {
      const earlier = history.rewind(current)!;
      expect(current.simTimeSec - earlier.simTimeSec).toBeCloseTo(15, 0);
      current = earlier;
    }
    expect(history.rewind(current)).toBeNull();
  });

  it('rewinds a deeply frozen JR map exactly and rejects a different map', () => {
    const map = parseMapJson(JSON.stringify(yokkaichi));
    deepFreeze(map);
    const state = createSimulationState(map);
    for (let i = 0; i < 300; i++) stepSimulation(state, 0.05);
    const snapshot = serializeRuntimeSnapshot(state);
    const parsed = JSON.parse(snapshot);
    expect(parsed.mapId).toBe(map.id);
    expect(parsed).not.toHaveProperty('map');
    expect(snapshot).not.toContain('"basemap"');
    expect(new TextEncoder().encode(snapshot).byteLength).toBeLessThan(20 * 1024);
    const full = exportSaveJson(state);
    expect(new TextEncoder().encode(full).byteLength).toBeGreaterThan(500_000);
    const saved = JSON.parse(full);
    state.consists[0].headS += 1;
    Object.values(state.switches)[0].moving = true;
    Object.values(state.signals)[0].aspect = 'yellow_green';
    const restored = restoreRuntimeSnapshot(snapshot, map);
    expect(restored.map).toBe(map);
    expect(restored.consists).toEqual(saved.consists);
    expect(restored.switches).toEqual(saved.switches);
    expect(restored.signals).toEqual(saved.signals);
    expect(serializeRuntimeSnapshot(restored)).toBe(snapshot);
    expect(importSaveJson(full).map).toEqual(map);
    expect(restoreRuntimeSnapshot(full, map).map).toBe(map);
    const other = parseMapJson(JSON.stringify(goldenData));
    expect(() => restoreRuntimeSnapshot(snapshot, other)).toThrow('地图不匹配');
    expect(() => restoreRuntimeSnapshot('{}', map)).toThrow('地图不匹配');
  });

  it('migrates legacy Phase 1 JSON save without funds/upgrades/bladePos cleanly', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    const legacy = JSON.parse(exportSaveJson(state)) as Record<string, unknown>;
    delete legacy.schemaVersion;
    delete legacy.funds;
    delete legacy.upgrades;
    delete legacy.contracts;
    delete legacy.externalTrains;
    delete legacy.lockedRoutes;

    const migrated = migrateSimState(legacy);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.funds).toBe(DEFAULT_INITIAL_FUNDS);
    expect(migrated.upgrades.unlocked).toEqual([]);
    expect(migrated.lockedRoutes).toEqual([]);
  });

  it('round-trips full Phase 2 state via JSON export/import', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(goldenData)));
    state.funds = 54321;
    state.upgrades.p1Level = 2;

    const restored = importSaveJson(exportSaveJson(state));
    expect(restored.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(restored.funds).toBe(54321);
    expect(restored.upgrades.p1Level).toBe(2);
    expect(restored.contracts.length).toBe(state.contracts.length);
  });
});
