import type { CargoType, Consist, TrackEdge, YardMapData } from './types';
import { bodyOffsets, computeConsistLength } from '../rolling-stock/geometry';
import { compileMapEdges, walkBackwardAlongChain } from './geometry';
import { createMapCache } from './mapCache';
import { getRailNetwork } from './railTopology';

export interface SpottingZone {
  edgeId: string;
  shipper: string;
  spotMinS: number;
  spotMaxS: number;
  parallelCars: number;
  cargos: readonly CargoType[];
}

const cache = createMapCache<ReadonlyMap<string, SpottingZone>>();

function compileZone(edge: TrackEdge, lo: number, hi: number): SpottingZone {
  const data = edge.spotting;
  const spotMinS = Math.max(lo, data?.spotMinS ?? lo);
  const spotMaxS = Math.min(hi, data?.spotMaxS ?? hi);
  const parallelCars = data?.parallelCars ?? Math.max(1, Math.floor((hi - lo) / 16));
  if (!(spotMinS < spotMaxS) || !Number.isInteger(parallelCars) || parallelCars < 1) {
    throw new Error('装卸区范围或并行车位无效 ' + edge.code);
  }
  return { edgeId: edge.id, spotMinS, spotMaxS, parallelCars,
    shipper: data?.shipper ?? edge.name, cargos: edge.platformCargoTypes ?? ['general'] };
}

export function getSpottingZones(map: YardMapData) {
  const prior = cache.get(map);
  if (prior) return prior;
  const zones = new Map<string, SpottingZone>();
  const network = getRailNetwork(map);
  for (const e of map.edges) {
    const berth = network.berths.get(e.id);
    if (!berth?.roles.includes('industrial_spot')) continue;
    zones.set(e.id, compileZone(e, berth.sMin, berth.sMax));
  }
  cache.set(map, zones);
  return zones as ReadonlyMap<string, SpottingZone>;
}

/** Arc coordinates at both body ends, including the gap after each preceding body. */
export function carLocations(map: YardMapData, consist: Consist) {
  const tracks = compileMapEdges(map);
  const zones = getSpottingZones(map);
  let distance = 0;
  return consist.vehicles.map((v, i) => {
    const offsets = bodyOffsets(v, distance, consist.vehicles[i + 1]);
    const a = walkBackwardAlongChain(consist.chain, consist.headS, offsets.start, tracks);
    const b = walkBackwardAlongChain(consist.chain, consist.headS, offsets.end, tracks);
    distance = offsets.next;
    const zone = zones.get(a.edgeId);
    const inside = !!zone && !consist.portalExit && a.chainIndex === b.chainIndex &&
      !a.overflowDist && !b.overflowDist && Math.min(a.s, b.s) >= zone.spotMinS - 1e-6 &&
      Math.max(a.s, b.s) <= zone.spotMaxS + 1e-6;
    return { vehicle: v, zone, inside };
  });
}

// All positions are measured from the moving end, including on a push.
// A locomotive or a buffer must fit the berth but does not need a loading bay.
export function spottingPlan(map: YardMapData, consist: Consist, edgeId: string) {
  const pending = (v: Consist['vehicles'][number]) => v.targetPlatformEdgeId === edgeId &&
    !v.isLocomotive && v.service !== 'buffer' && v.service !== 'transfer' && (v.loadingProgress ?? 0) < 1;
  if (consist.externalMission || !consist.vehicles.some(pending)) return;
  const zone = getSpottingZones(map).get(edgeId);
  const berth = getRailNetwork(map).berths.get(edgeId);
  if (!zone || !berth) return;

  const length = computeConsistLength(consist.vehicles);
  const stops = [];
  let needsReposition = false;
  const pendingCount = consist.vehicles.filter(pending).length;
  for (const mode of ['forward', 'reverse'] as const) {
    const cars = mode === 'forward' ? consist.vehicles : [...consist.vehicles].reverse();
    const spans = [];
    let distance = 0;
    for (const [i, v] of cars.entries()) {
      const body = bodyOffsets(v, distance, cars[i + 1]);
      distance = body.next;
      if (pending(v)) spans.push(body);
    }
    for (const dir of [1, -1] as const) {
      const lo = dir === 1 ? berth.sMin + length : berth.sMin;
      const hi = dir === 1 ? berth.sMax : berth.sMax - length;
      if (lo > hi) continue;
      // Prefer the largest consecutive set of unfinished cars. The station
      // will cycle them through parallelCars slots without moving the train.
      let best;
      for (let i = 0; i < spans.length; i++) {
        for (let j = i; j < spans.length; j++) {
          const start = Math.max(lo, zone.spotMinS + (dir === 1 ? spans[j].end : -spans[i].start));
          const end = Math.min(hi, zone.spotMaxS + (dir === 1 ? spans[i].start : -spans[j].end));
          if (start > end) break;
          const count = j - i + 1;
          if (!best || count > best.count || (count === best.count && end - start > best.end - best.start)) {
            best = { start, end, count };
          }
        }
      }
      if (!best) continue;
      // The automatic brake settles just short of the target. In a very
      // narrow window allow for up to 8 cm without aiming outside it.
      const middle = (best.start + best.end) / 2;
      const stopS = middle + dir * Math.min(0.08, (best.end - best.start) / 2);
      needsReposition ||= best.count < pendingCount;
      stops.push({ edgeId, stopS, requiredDir: dir, requiredMode: mode });
    }
  }
  return { stops, pendingCount, needsReposition };
}

export function spottingStops(map: YardMapData, consist: Consist, edgeId: string) {
  return spottingPlan(map, consist, edgeId)?.stops;
}
