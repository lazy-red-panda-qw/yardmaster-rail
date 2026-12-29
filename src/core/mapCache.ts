import type { YardMapData } from './types';

// Only module-level caches register here. Keys remain weak, including imported maps.
const caches: WeakMap<YardMapData, unknown>[] = [];

export function createMapCache<T>(): WeakMap<YardMapData, T> {
  const cache = new WeakMap<YardMapData, T>();
  caches.push(cache);
  return cache;
}

/** Call after editing a map in place, before compiling or querying it again. */
export function invalidateMapCaches(map: YardMapData): void {
  for (const cache of caches) cache.delete(map);
}
