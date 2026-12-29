import type { YardMapData } from './types';

export const YOKKAICHI_51 = 'yokkaichi_jr_yard_v1';
export const YOKKAICHI_44 = 'yokkaichi_signals44_v1';

// Topography and deterministic traffic are shared. Persistence, lookup caches
// and the route policy must always use the variant's own identity.
export function siteId(map: Pick<YardMapData, 'id'>) {
  return map.id === YOKKAICHI_44 ? YOKKAICHI_51 : map.id;
}
