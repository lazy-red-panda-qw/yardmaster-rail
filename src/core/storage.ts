import { mapForVehicleRules, savedVehicleRules, identifyLegacyVehicles } from './rollingStock';
// Pure headless IndexedDB persistence + schema-versioned JSON save migration.
// Safe in Node/Vitest (guards globalThis.indexedDB gracefully).

import { RouteSectionStatus, SimState, YardMapData } from './types';
import { binaryPosition, nodeRoutes, positionIndex, routePosition } from './trackwork';
import { initialDerailers } from './facilities';
import { validateMap } from './topology';
import {
  DEFAULT_INITIAL_FUNDS,
  createDefaultUpgrades,
} from './upgrades';
import { createInitialIndustryState } from './industry';
import { isAutomaticBlock } from './interlocking';
import { restoreRailSchedule } from './simCoreBridge';
import { hydrateBrakes } from './brakes';
import { hydrateEconomy } from './economy';
import { initServiceClock } from './servicePlan';

function normalizeMachines(map: YardMapData, switches: SimState['switches'], routes: SimState['lockedRoutes']) {
  for (const node of map.nodes) {
    const sw = switches[node.id];
    if (!sw || node.kind !== 'switch') continue;
    const matrix = nodeRoutes(node);
    const count = matrix.length;
    const current = sw.routeIndex ?? positionIndex(sw.position);
    const target = sw.targetRouteIndex ?? positionIndex(sw.targetPosition ?? sw.position);
    if (!matrix[current] || !matrix[target]) throw new Error(`存档道岔 ${node.id} 路由越界`);
    sw.position = binaryPosition(current);
    sw.targetPosition = binaryPosition(target);
    if (count > 2) {
      sw.routeIndex = current;
      sw.targetRouteIndex = target;
    } else {
      delete sw.routeIndex;
      delete sw.targetRouteIndex;
    }
    if (!Number.isFinite(sw.bladePos)) sw.bladePos = current / (count - 1);
  }
  for (const route of routes) {
    for (const [id, pos] of Object.entries(route.switchPositions)) {
      route.switchPositions[id] = routePosition(positionIndex(pos));
    }
  }
}

export const CURRENT_SCHEMA_VERSION = 3;
const DB_NAME = 'yardmaster_saves_v1';
const STORE_NAME = 'snapshots';
const LEGACY_AUTOSAVE_KEY = 'autosave_latest';
const LAST_MAP_ID_KEY = 'last_map_id';

function mapSlotKey(mapId: string): string {
  return `autosave_map_${mapId}`;
}

/**
 * Migrates any Phase 1 / Phase 1.5 / Phase 2 JSON snapshot cleanly into a valid Phase 2 SimState.
 */
export function migrateSimState(raw: unknown): SimState {
  if (!raw || typeof raw !== 'object') {
    throw new Error('存档 JSON 格式无效');
  }
  const obj = raw as Partial<SimState>;
  if (!obj.map || !Array.isArray(obj.consists)) {
    throw new Error('存档缺少 map 或 consists 数据');
  }
  const version = savedVehicleRules(obj.vehicleRulesVersion);
  obj.map = mapForVehicleRules(obj.map, version);
  const validation = validateMap(obj.map);
  if (!validation.valid) {
    throw new Error(`存档内地图校验失败: ${validation.errors.join('; ')}`);
  }

  const switches = obj.switches ?? {};
  normalizeMachines(obj.map, switches, Array.isArray(obj.lockedRoutes) ? obj.lockedRoutes : []);

  // Backfill default controlMode on consists
  for (const c of obj.consists) {
    if (!c.controlMode) {
      c.controlMode = 'player_shunter';
    }
  }

  // Backfill commandedOpen on signals for legacy saves
  const signals = obj.signals ?? {};
  for (const def of obj.map.signals) {
    const sig = signals[def.id];
    if (sig && sig.commandedOpen === undefined) {
      sig.commandedOpen = isAutomaticBlock(def) || sig.aspect !== 'red';
    }
  }

  // Backfill sectionStates on lockedRoutes for legacy saves
  const lockedRoutes = Array.isArray(obj.lockedRoutes) ? obj.lockedRoutes : [];
  for (const r of lockedRoutes) {
    if (!r.sectionStates) {
      const states: Record<string, RouteSectionStatus> = {};
      for (const eid of r.edgeIds) {
        states[eid] = 'pending';
      }
      r.sectionStates = states;
    }
  }

  const migrated: SimState = {
    skates: obj.skates,
    economy: obj.economy,
    serviceClock: obj.serviceClock,
    dispatch: obj.dispatch,
    dispatchTick: obj.dispatchTick,
    deadlockClock: obj.deadlockClock,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    vehicleRulesVersion: version,
    map: obj.map,
    simTimeSec: typeof obj.simTimeSec === 'number' ? obj.simTimeSec : 0,
    paused: Boolean(obj.paused),
    timeScale: typeof obj.timeScale === 'number' ? obj.timeScale : 1,
    funds:
      typeof obj.funds === 'number'
        ? obj.funds
        : obj.map.initialFunds ?? DEFAULT_INITIAL_FUNDS,
    interlockingMode: obj.interlockingMode ?? obj.map.initialInterlockingMode ?? 'stage0_manual',
    arsMainlineEnabled:
      typeof obj.arsMainlineEnabled === 'boolean'
        ? obj.arsMainlineEnabled
        : Boolean(obj.upgrades?.arsAutoRouting),
    arsShuntingEnabled:
      typeof obj.arsShuntingEnabled === 'boolean'
        ? obj.arsShuntingEnabled
        : Boolean(obj.upgrades?.arsAutoRouting),
    switches,
    derailers: { ...initialDerailers(obj.map), ...obj.derailers },
    signals,
    consists: obj.consists,
    contracts: Array.isArray(obj.contracts) ? obj.contracts : [],
    externalTrains: Array.isArray(obj.externalTrains) ? obj.externalTrains : [],
    industry: obj.industry && obj.industry.depots
      ? {
          ...createInitialIndustryState(obj.map),
          ...obj.industry,
        }
      : createInitialIndustryState(obj.map),
    upgrades: obj.upgrades
      ? {
          ...createDefaultUpgrades(),
          ...obj.upgrades,
          unlocked: Array.isArray(obj.upgrades.unlocked) ? obj.upgrades.unlocked : [],
        }
      : createDefaultUpgrades(),
    lockedRoutes,
    incidents: Array.isArray(obj.incidents) ? obj.incidents : [],
    activeDeadlocks: Array.isArray(obj.activeDeadlocks) ? obj.activeDeadlocks : [],
    logs: Array.isArray(obj.logs) ? obj.logs : [],
    dispatchedCount: typeof obj.dispatchedCount === 'number' ? obj.dispatchedCount : 0,
    totalFines: typeof obj.totalFines === 'number' ? obj.totalFines : 0,
    nextThroughTrainSec:
      typeof obj.nextThroughTrainSec === 'number' ? obj.nextThroughTrainSec : 0,
    nextId: typeof obj.nextId === 'number' ? obj.nextId : 100,
  };

  for (const c of migrated.consists) identifyLegacyVehicles(migrated.map.id, c.vehicles);
  migrated.consists.forEach(hydrateBrakes);
  hydrateEconomy(migrated);
  initServiceClock(migrated);
  restoreRailSchedule(migrated);
  return migrated;
}

export function exportSaveJson(state: SimState): string {
  const payload: SimState = { ...state, schemaVersion: CURRENT_SCHEMA_VERSION };
  return JSON.stringify(payload);
}

export function importSaveJson(json: string): SimState {
  const parsed = JSON.parse(json) as unknown;
  return migrateSimState(parsed);
}

// Quick saves and history share the same format. Full exports remain self-contained.
export function serializeRuntimeSnapshot(state: SimState): string {
  const { map, ...runtime } = state;
  // Each machine's key already carries its node ID. Keep all transient
  // movement fields, including interrupted multi-position throws.
  const switches = Object.fromEntries(Object.entries(state.switches).map(([id, machine]) => {
    const { nodeId, ...motion } = machine;
    return [id, motion];
  }));
  return JSON.stringify({ ...runtime, switches, mapId: map.id, schemaVersion: CURRENT_SCHEMA_VERSION });
}

export function restoreRuntimeSnapshot(json: string, mapRef: YardMapData): SimState {
  const parsed = JSON.parse(json) as Omit<SimState, 'map'> & { mapId?: string; map?: YardMapData };
  if (!parsed || (parsed.mapId ?? parsed.map?.id) !== mapRef.id) {
    throw new Error('快照与当前地图不匹配，无法恢复。');
  }
  if (parsed.map) return migrateSimState({ ...parsed, map: mapRef });
  const { mapId, ...runtime } = parsed;
  if (!mapId || runtime.schemaVersion !== CURRENT_SCHEMA_VERSION ||
      !Array.isArray(runtime.consists) || !Array.isArray(runtime.lockedRoutes) ||
      !Array.isArray(runtime.logs) || !Number.isFinite(runtime.simTimeSec)) {
    throw new Error('快照格式或版本无效。');
  }
  if (!runtime.signals || !runtime.switches ||
      mapRef.signals.some((sig) => !runtime.signals[sig.id]) ||
      mapRef.nodes.some((n) => n.kind === 'switch' && !runtime.switches[n.id])) {
    throw new Error('快照中的信号机或道岔与当前地图不匹配。');
  }
  normalizeMachines(mapRef, runtime.switches, runtime.lockedRoutes);
  for (const [id, machine] of Object.entries(runtime.switches)) machine.nodeId = id;
  runtime.derailers = { ...initialDerailers(mapRef), ...runtime.derailers };
  const vehicleRulesVersion = savedVehicleRules(runtime.vehicleRulesVersion);
  const state = { ...runtime, vehicleRulesVersion, map: mapForVehicleRules(mapRef, vehicleRulesVersion) };
  for (const c of state.consists) identifyLegacyVehicles(mapRef.id, c.vehicles);
  state.consists.forEach(hydrateBrakes);
  hydrateEconomy(state);
  initServiceClock(state);
  restoreRailSchedule(state);
  return state;
}

const REWIND_SECONDS = 15;
const REWIND_STEPS = 10;

/** Sample at most once per simulated second, retaining ten 15-second jumps. */
export class RewindHistory {
  private entries: { time: number; json: string }[] = [];

  reset(state: SimState): void {
    this.entries = [];
    this.capture(state);
  }

  capture(state: SimState): void {
    const time = state.simTimeSec;
    const last = this.entries.at(-1);
    if (last && Math.floor(time) <= Math.floor(last.time)) return;
    this.entries.push({ time, json: serializeRuntimeSnapshot(state) });
    const cutoff = time - REWIND_SECONDS * REWIND_STEPS;
    while (this.entries.length > 1 && this.entries[1].time <= cutoff) this.entries.shift();
  }

  count(time: number): number {
    const elapsed = time - (this.entries[0]?.time ?? time);
    return Math.min(REWIND_STEPS, Math.max(0, Math.floor((elapsed + 1e-6) / REWIND_SECONDS)));
  }

  rewind(state: SimState): SimState | null {
    if (!this.count(state.simTimeSec)) return null;
    const target = state.simTimeSec - REWIND_SECONDS;
    let index = this.entries.length - 1;
    while (index > 0 && this.entries[index].time > target) index--;
    const next = this.entries[index + 1];
    if (next && next.time - target < target - this.entries[index].time) index++;
    const restored = restoreRuntimeSnapshot(this.entries[index].json, state.map);
    this.entries.length = index + 1;
    return restored;
  }
}

function openDb(dbName = DB_NAME): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = globalThis.indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function saveStateToIndexedDB(state: SimState): Promise<boolean> {
  return writeMapSlot(state.map.id, state);
}

export function rememberLastMapId(mapId: string): Promise<boolean> {
  return writeMapSlot(mapId);
}

async function writeMapSlot(mapId: string, state?: SimState): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const serialized = state && exportSaveJson(state);
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      if (serialized) store.put(serialized, mapSlotKey(mapId));
      store.put(mapId, LAST_MAP_ID_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

function getRawKey(db: IDBDatabase, key: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadLastMapIdFromIndexedDB(dbName = DB_NAME): Promise<string | null> {
  const db = await openDb(dbName);
  if (!db) return null;
  try {
    return await getRawKey(db, LAST_MAP_ID_KEY);
  } finally {
    db.close();
  }
}

export async function loadStateFromIndexedDB(mapId?: string): Promise<SimState | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const parse = (raw: string | null): SimState | null => {
      if (!raw) return null;
      try {
        return importSaveJson(raw);
      } catch {
        return null;
      }
    };

    if (mapId) {
      const slot = parse(await getRawKey(db, mapSlotKey(mapId)));
      if (slot) return slot;
      const legacy = parse(await getRawKey(db, LEGACY_AUTOSAVE_KEY));
      return legacy && legacy.map.id === mapId ? legacy : null;
    }

    const lastMapId = await getRawKey(db, LAST_MAP_ID_KEY);
    if (lastMapId) {
      const slot = parse(await getRawKey(db, mapSlotKey(lastMapId)));
      if (slot) return slot;
    }
    return parse(await getRawKey(db, LEGACY_AUTOSAVE_KEY));
  } finally {
    db.close();
  }
}

export async function clearIndexedDBSave(mapId?: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const key = mapId ? mapSlotKey(mapId) : LEGACY_AUTOSAVE_KEY;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
