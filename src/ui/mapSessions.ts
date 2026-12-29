import { sessionDatabase } from './buildProfile';
import {
  exportSaveJson, importSaveJson, parseMapJson, restoreRuntimeSnapshot, serializeRuntimeSnapshot,
  mapForVehicleRules, NEW_GAME_VEHICLE_RULES, type SimState, type YardMapData,
} from '../core';
import type { BuiltinMapOption } from './TopBar';

// Only the immutable map is shared. Runtime objects always come from a fresh parse.
export class MapLibrary {
  private readonly requests = new Map<string, Promise<YardMapData>>();
  private readonly originals = new WeakSet<YardMapData>();

  constructor(private readonly entries: readonly BuiltinMapOption[]) {}

  get(id: string): Promise<YardMapData> {
    const hit = this.requests.get(id);
    if (hit) return hit;
    const entry = this.entries.find((m) => m.id === id);
    if (!entry) return Promise.reject(new Error(`缺少快照所需的地图 ${id}`));
    const request = fetch(entry.url).then(async (res) => {
      if (!res.ok) throw new Error(`加载地图失败 (HTTP ${res.status})`);
      const map = parseMapJson(await res.text());
      if (map.id !== id) throw new Error(`地图标识与 ${id} 不符`);
      this.originals.add(map);
      this.originals.add(mapForVehicleRules(map, NEW_GAME_VEHICLE_RULES));
      return map;
    }).catch((err) => {
      this.requests.delete(id);
      throw err;
    });
    this.requests.set(id, request);
    return request;
  }

  encode(state: SimState): string {
    // Imported maps can reuse a built-in name with different geometry.
    return this.originals.has(state.map) ? serializeRuntimeSnapshot(state) : exportSaveJson(state);
  }

  async restore(raw: string, expectedId?: string): Promise<SimState> {
    const header = JSON.parse(raw);
    const id = header.map?.id ?? header.mapId;
    if (!id || (expectedId && expectedId !== id)) throw new Error('存档地图与所选车站不符');
    if (header.map) return importSaveJson(raw);
    return restoreRuntimeSnapshot(raw, await this.get(id));
  }
}

// StrictMode remounts, imports and map changes share one owner of the visible session.
export class SessionRequest {
  private version = 0;
  pending = false;

  begin() {
    this.pending = true;
    const version = ++this.version;
    return () => this.version === version;
  }

  cancel() {
    this.pending = false;
    this.version++;
  }
}

// Same v1 keys as core/storage. Use one connection so consecutive slot writes and
// reads are submitted in call order. A map and its resume pointer commit together.
let connection: Promise<IDBDatabase> | undefined;
function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(sessionDatabase, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('snapshots');
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    connection = undefined;
    throw err;
  });
}

export async function readMapSlot(id: string) {
  if (typeof indexedDB === 'undefined') return null;
  const db = await database();
  const store = db.transaction('snapshots').objectStore('snapshots');
  const read = (key: string) => new Promise<string | undefined>((resolve, reject) => {
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const [slot, legacy] = await Promise.all([read('autosave_map_' + id), read('autosave_latest')]);
  if (slot) return slot;
  return legacy && JSON.parse(legacy).map?.id === id ? legacy : null;
}

export async function writeMapSlot(id: string, json: string) {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('snapshots', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('车站存档写入中止'));
    const store = tx.objectStore('snapshots');
    store.put(json, 'autosave_map_' + id);
    store.put(id, 'last_map_id');
  });
}
