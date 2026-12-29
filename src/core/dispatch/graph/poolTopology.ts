import type {
  DirectedPortGraph, Direction, HoldingPool, PoolBerth, PoolTarget, TransitCorridor,
} from '../types.js';
import { buildSegmentGraph, directions, isHolding, nonnegative, positive, type SegmentGraph } from './segmentGraph.js';

export interface PoolTopology {
  pools: ReadonlyMap<string, HoldingPool>;
  berths: ReadonlyMap<string, PoolBerth>;
  corridors: ReadonlyMap<string, TransitCorridor>;
  corridorByEdge: ReadonlyMap<string, TransitCorridor>;
  sharing: ReadonlyMap<string, ReadonlySet<string>>;
  bridges: ReadonlySet<string>;
}

// Iterative low-link traversal. Skip the parent edge, not the parent node:
// a parallel edge is a real return path.
function findBridges(graph: SegmentGraph) {
  const bridges = new Set<string>();
  const seen = new Map<string, number>(), low = new Map<string, number>();
  const frame = (id: string, parentEdge = '') => {
    const number = seen.size;
    seen.set(id, number);
    low.set(id, number);
    return { id, parentEdge, index: 0 };
  };
  for (const id of graph.nodes.keys()) {
    if (seen.has(id)) continue;
    const stack = [frame(id)];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const e = graph.incident.get(top.id)![top.index++];
      if (e) {
        if (e.id === top.parentEdge) continue;
        const next = e.from === top.id ? e.to : e.from;
        if (!seen.has(next)) stack.push(frame(next, e.id));
        else low.set(top.id, Math.min(low.get(top.id)!, seen.get(next)!));
      } else {
        stack.pop();
        if (!stack.length) continue;
        const parent = stack[stack.length - 1].id;
        if (low.get(top.id)! > seen.get(parent)!) bridges.add(top.parentEdge);
        low.set(parent, Math.min(low.get(parent)!, low.get(top.id)!));
      }
    }
  }
  return bridges;
}

export function fitsBerth(b: PoolBerth, target: PoolTarget, length: number, dir?: Direction): boolean {
  return b.poolId === target.poolId &&
    (target.role === undefined || b.roles.includes(target.role)) &&
    b.usableLengthM >= Math.max(length, target.minRequiredLengthM ?? 0) &&
    b.entryDirections.some((d) => (dir === undefined || dir === d) &&
      (!target.entries || target.entries.some((v) => v.berthId === b.berthId && v.direction === d)) &&
      (!target.contact || (target.contact.berthId === b.berthId && target.contact.direction === d)) &&
      (!target.requireForwardExit || target.canAssist || (!b.isDeadEnd && b.exitDirections.includes(d))));
}

const cache = new WeakMap<DirectedPortGraph, PoolTopology>();

export function analyzePoolTopology(input: DirectedPortGraph): PoolTopology {
  const prior = cache.get(input);
  if (prior) return prior;
  const g = buildSegmentGraph(input);
  const bridges = findBridges(g);
  const berths = new Map<string, PoolBerth>();
  const pools = new Map<string, HoldingPool>();
  const corridors = new Map<string, TransitCorridor>();
  const corridorByEdge = new Map<string, TransitCorridor>();
  const places = new Map<string, PoolBerth[]>();
  const groups = new Map<string, string[]>();
  const membership = new Map<string, string[]>();

  for (const e of input.edges) {
    if (!isHolding(e)) {
      const id = e.corridorId ?? e.id;
      const ids = groups.get(id) ?? [];
      ids.push(e.id);
      groups.set(id, ids);
      continue;
    }
    if (e.kind === 'throat' || e.kind === 'transit' || e.corridorId) throw new Error('Conflicting space roles ' + e.id);
    const specs = e.berths?.length ? e.berths : [{
      berthId: e.id, poolId: e.poolId ?? e.id, roles: e.roles ?? [],
    }];
    const siblings: PoolBerth[] = [];
    const allowed = directions(e);
    for (const spec of specs) {
      const sMin = nonnegative(spec.sMin ?? 0), sMax = positive(spec.sMax ?? e.lengthM);
      const usableLengthM = positive(spec.usableLengthM ?? sMax - sMin);
      if (!spec.poolId || !spec.berthId || berths.has(spec.berthId) || sMax > e.lengthM ||
          usableLengthM > sMax - sMin || siblings.some((b) => sMin < b.sMax && b.sMin < sMax)) {
        throw new Error('Invalid or overlapping berth ' + spec.berthId);
      }
      // A forward exit must have a continuation through the far port.
      const exits = allowed.filter((dir) => {
        const end = dir === 1 ? e.to : e.from;
        const n = g.nodes.get(end)!;
        return g.outgoing.get(end)!.some((out) => out.edge !== e && (!n.routes ||
          n.routes.some((r) => (r.fromEdgeId === e.id && r.toEdgeId === out.edge.id) ||
            (r.bidirectional !== false && r.toEdgeId === e.id && r.fromEdgeId === out.edge.id))));
      });
      const b: PoolBerth = {
        ...spec, sink: spec.sink ?? false, edgeId: e.id, sMin, sMax, usableLengthM,
        entryDirections: spec.entryDirections ?? allowed,
        exitDirections: spec.exitDirections ?? exits,
        // A return connection at the entry end is not a through exit.
        isDeadEnd: spec.isDeadEnd ?? (spec.exitDirections !== undefined
          ? spec.exitDirections.length === 0
          : !exits.length || [e.from, e.to].some((id) => g.incident.get(id)!.length === 1)),
        conflictGroupIds: spec.conflictGroupIds ?? [],
      };
      if (!b.entryDirections.length || [...b.entryDirections, ...b.exitDirections].some((d) => !allowed.includes(d))) {
        throw new Error('Invalid berth direction ' + b.berthId);
      }
      berths.set(b.berthId, b);
      siblings.push(b);
      const list = places.get(b.poolId) ?? [];
      list.push(b);
      places.set(b.poolId, list);
    }
    membership.set(e.id, siblings.map((b) => b.poolId));
  }

  const poolLinks = new Map<string, Set<string>>();
  for (const [corridorId, ids] of groups) {
    const links = new Set<string>(), adjacent = new Set<string>();
    let bottleneck = false;
    for (const id of ids) {
      const e = g.edges.get(id)!;
      bottleneck ||= directions(e).length === 2 && (e.bottleneck ?? bridges.has(id));
      for (const end of [e.from, e.to]) for (const other of g.incident.get(end)!) {
        const otherId = other.corridorId ?? other.id;
        if (isHolding(other)) {
          for (const pool of membership.get(other.id)!) links.add(pool);
        } else if (otherId !== corridorId) adjacent.add(otherId);
      }
    }
    const corridor: TransitCorridor = {
      corridorId, capacity: 0, edgeIds: ids, poolIds: [...links],
      adjacentCorridorIds: [...adjacent], bidirectionalBottleneck: bottleneck,
    };
    corridors.set(corridorId, corridor);
    for (const id of ids) corridorByEdge.set(id, corridor);
    for (const pool of links) {
      const list = poolLinks.get(pool) ?? new Set<string>();
      list.add(corridorId);
      poolLinks.set(pool, list);
    }
  }
  for (const [poolId, list] of places) {
    pools.set(poolId, { poolId, berths: list, corridorIds: [...(poolLinks.get(poolId) ?? [])] });
  }
  const sharing = new Map<string, Set<string>>();
  const groupOwner = new Map<string, string>();
  for (const pool of pools.keys()) sharing.set(pool, new Set());
  for (const b of berths.values()) {
    for (const id of [...b.conflictGroupIds, ...(g.edges.get(b.edgeId)!.conflictGroupIds ?? [])]) {
      const owner = groupOwner.get(id);
      if (!owner) groupOwner.set(id, b.poolId);
      else if (owner !== b.poolId) {
        sharing.get(owner)!.add(b.poolId);
        sharing.get(b.poolId)!.add(owner);
      }
    }
  }
  const result = { pools, berths, corridors, corridorByEdge, bridges, sharing };
  cache.set(input, result);
  return result;
}
