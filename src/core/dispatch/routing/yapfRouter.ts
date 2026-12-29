import type {
  CostOptions, DirectedPortGraph, Origin, PathPlan, PathSection, PoolBerth, PoolTarget, PortRoute,
} from '../types.js';
import { buildSegmentGraph, directions, nonnegative, positive, type Arc } from '../graph/segmentGraph.js';
import { analyzePoolTopology, fitsBerth } from '../graph/poolTopology.js';

export interface RouteQuery extends CostOptions {
  start: Origin;
  target: PoolTarget | { edgeId: string };
  agentLengthM?: number;
  compress?: boolean;
  /** Return all reachable berths for capacity matching, in one search. */
  allBerths?: boolean;
  /** One actuator cannot take two different positions within one grant. */
  atomic?: boolean;
  accept?: (section: PathSection, berth: PoolBerth | null) => boolean;
}

interface Label {
  node: string;
  incoming?: string;
  cost: number;
  score: number;
  order: number;
  previous?: Label;
  sections: PathSection[];
  settings?: ReadonlyMap<string, string>;
  key: string;
}

function before(a: Label, b: Label) {
  return a.score < b.score || (a.score === b.score && a.order < b.order);
}

class Frontier {
  private heap: Label[] = [];
  push(value: Label) {
    let i = this.heap.length;
    this.heap.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!before(value, this.heap[parent])) break;
      this.heap[i] = this.heap[parent];
      i = parent;
    }
    this.heap[i] = value;
  }
  pop(): Label | undefined {
    const head = this.heap[0], tail = this.heap.pop();
    if (this.heap.length && tail) {
      let i = 0;
      while (2 * i + 1 < this.heap.length) {
        let child = 2 * i + 1;
        if (this.heap[child + 1] && before(this.heap[child + 1], this.heap[child])) child++;
        if (!before(this.heap[child], tail)) break;
        this.heap[i] = this.heap[child];
        i = child;
      }
      this.heap[i] = tail;
    }
    return head;
  }
}

function reconstruct(label: Label, last: PathSection[]): PathSection[] {
  const parts = [last];
  for (let p: Label | undefined = label; p; p = p.previous) parts.push(p.sections);
  return parts.reverse().flat();
}

// A tie must not depend on how many heap operations a compressed chain saved.
function comparePaths(a: PathSection[], b: PathSection[]) {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.edgeId !== y.edgeId) return x.edgeId < y.edgeId ? -1 : 1;
    if (x.direction !== y.direction) return x.direction - y.direction;
    const u = x.entryRoute?.routeId ?? '', v = y.entryRoute?.routeId ?? '';
    if (u !== v) return u < v ? -1 : 1;
  }
  return 0;
}

function value(table: Readonly<Record<string, number>> | undefined, id: string) {
  return table && Object.hasOwn(table, id) ? nonnegative(table[id]) : 0;
}

export function findPaths(input: DirectedPortGraph, q: RouteQuery) {
  const graph = buildSegmentGraph(input, q.compress);
  const topology = analyzePoolTopology(input);
  const target = q.target;
  const length = nonnegative(q.agentLengthM ?? 0);
  const speed = q.speedMps === undefined ? Infinity : positive(q.speedMps);
  const reverse = nonnegative(q.reversalPenaltySec ?? 30);
  const { nodeId, incomingEdgeId } = q.start;
  if (!graph.nodes.has(nodeId) || (incomingEdgeId !== undefined &&
      !graph.incident.get(nodeId)!.some((e) => e.id === incomingEdgeId &&
        directions(e).includes(e.to === nodeId ? 1 : -1)))) throw new Error('Invalid origin');
  const pool = 'poolId' in target ? target : null;
  const fixed = 'edgeId' in target ? target.edgeId : null;
  const goals = new Map<string, PoolBerth[]>();
  if (pool) {
    nonnegative(pool.minRequiredLengthM ?? 0);
    nonnegative(pool.nonPreferredExitPenaltySec ?? 0);
    for (const b of topology.pools.get(pool.poolId)?.berths ?? []) {
      if (!fitsBerth(b, pool, length)) continue;
      const list = goals.get(b.edgeId) ?? [];
      list.push(b);
      goals.set(b.edgeId, list);
    }
  } else if (fixed && graph.edges.has(fixed)) goals.set(fixed, []);
  // Distance to the nearest possible entry endpoint is a lower bound even
  // when a goal lies inside an edge. Missing coordinates give h = 0.
  const endpoints = [...goals.keys()].flatMap((id) => {
    const edge = graph.edges.get(id)!;
    return [graph.nodes.get(edge.from)!.position, graph.nodes.get(edge.to)!.position];
  });
  const estimate = (id: string) => {
    const point = graph.nodes.get(id)!.position;
    if (!graph.lowerBoundSecPerM || !point) return 0;
    let d = Infinity;
    for (const p of endpoints) if (p) d = Math.min(d, Math.hypot(p[0] - point[0], p[1] - point[1]));
    return d * graph.lowerBoundSecPerM;
  };

  function section(arc: Arc, route: PortRoute | null, reversal: boolean, berth: PoolBerth | null, first: boolean): PathSection {
    const { edge: e, from, direction } = arc;
    const corridor = topology.corridorByEdge.get(e.id);
    const limit = Math.min(e.speedMps, speed, route?.speedMps ?? Infinity);
    const actuator = route && !route.passive ? route.actuatorId ?? from : null;
    const switched = actuator !== null && q.activeRoutes && Object.hasOwn(q.activeRoutes, actuator) &&
      q.activeRoutes[actuator] === route?.id;
    const start = first ? q.start.s : undefined;
    const sMin = direction > 0 ? start ?? 0 : berth ? pool?.stopS ?? berth.sMin : 0;
    const sMax = direction < 0 ? start ?? e.lengthM : berth ? pool?.stopS ?? berth.sMax : e.lengthM;
    if (sMin < 0 || sMax > e.lengthM) throw new Error('Position outside edge');
    const costSec = Math.max(0, sMax - sMin) / limit + (e.curvePenaltySec ?? 0) +
      (route?.turnPenaltySec ?? 0) + (route?.passive || switched ? 0 : route?.switchCostSec ?? 0) +
      (reversal ? reverse : 0) + value(q.occupancyPenaltySec, e.id);
    return {
      edgeId: e.id, direction, sMin, sMax, reversal, costSec,
      entryRoute: route ? { nodeId: from, routeId: route.id, actuatorId: actuator } : null,
      conflictGroupIds: [...new Set([...(e.conflictGroupIds ?? []), ...(graph.nodes.get(from)!.conflictGroupIds ?? []),
        ...(route?.conflictGroupIds ?? []),
        ...(berth?.conflictGroupIds ?? [])])],
      corridor: corridor?.bidirectionalBottleneck ? {
        corridorId: corridor.corridorId, direction: e.corridorDirection === -1 ? (direction === 1 ? -1 : 1) : direction,
      } : null,
    };
  }

  const best = new Map<string, Label>();
  const results = new Map<string, PathPlan>();
  const queue = new Frontier();
  let order = 0, expanded = 0, cheapest = Infinity, incompatibleSettings = false;
  if (goals.size) queue.push({
    node: nodeId, incoming: incomingEdgeId, sections: [], key: '', cost: 0, score: 0, order: order++,
  });

  function extend(current: Label, first: Arc, route: PortRoute | null, reversal: boolean) {
    let settings = current.settings;
    if (q.atomic && route && !route.passive) {
      const actuator = route.actuatorId ?? first.from;
      // Only actuators shared across nodes need to distinguish labels
      // arriving at a merge. Check local revisits on the predecessor chain.
      if (graph.sharedActuators.has(actuator)) {
        const previous = settings?.get(actuator);
        if (previous && previous !== route.id) {
          incompatibleSettings = true;
          return;
        }
        if (!previous) settings = new Map(settings).set(actuator, route.id);
      } else {
        for (let p: Label | undefined = current; p; p = p.previous) {
          const prior = p.sections[0]?.entryRoute;
          if (prior?.actuatorId === actuator && prior.routeId !== route.id) {
            incompatibleSettings = true;
            return;
          }
        }
      }
    }
    const { segment, index } = graph.locations.get(first)!;
    const steps: PathSection[] = [];
    let cost = current.cost;
    for (let i = index; i < segment.arcs.length; i++) {
      const arc = segment.arcs[i];
      const entry = i === index ? route : null;
      const reversing = i === index && reversal;
      const candidates = goals.get(arc.edge.id);
      if (candidates) {
        for (const berth of fixed ? [null] : candidates) {
          if (berth && pool && !fitsBerth(berth, pool, length, arc.direction)) continue;
          const tail = section(arc, entry, reversing, berth, !current.previous && i === index);
          if (tail.sMax < tail.sMin) continue;
          if (q.accept && !q.accept(tail, berth)) continue;
          const penalty = pool?.preferredExitDirection && berth &&
            (arc.direction !== pool.preferredExitDirection || !berth.exitDirections.includes(arc.direction))
            ? pool.nonPreferredExitPenaltySec ?? reverse : 0;
          const continuation = pool?.entries?.find((v) => v.berthId === berth?.berthId && v.direction === arc.direction);
          tail.costSec += penalty + nonnegative(continuation?.costSec ?? 0);
          const total = cost + tail.costSec;
          const id = berth?.berthId ?? '';
          const old = results.get(id);
          if (!old || total <= old.costSec) {
            const sections = reconstruct(current, [...steps, tail]);
            if (total === old?.costSec && comparePaths(sections, old.sections) >= 0) continue;
            results.set(id, { berthId: berth?.berthId ?? null, sections, costSec: total });
            cheapest = Math.min(cheapest, total);
          }
        }
        if (fixed) return;
      }
      const part = section(arc, entry, reversing, null, !current.previous && i === index);
      if (q.accept && !q.accept(part, null)) return;
      steps.push(part);
      // Keep the same floating-point evaluation order with compression disabled.
      cost += part.costSec;
    }
    const key = JSON.stringify([segment.segmentId, first.direction, route?.id ?? null,
      settings && [...settings].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);
    const other = best.get(key);
    if (other && (cost > other.cost ||
        (cost === other.cost && comparePaths(reconstruct(current, steps), reconstruct(other, [])) >= 0))) return;
    const label = {
      key, cost, settings, score: cost + estimate(segment.to), node: segment.to, previous: current,
      incoming: steps[steps.length - 1].edgeId, sections: steps, order: order++,
    };
    best.set(key, label);
    queue.push(label);
  }

  for (let label = queue.pop(); label; label = queue.pop()) {
    if (!q.allBerths && label.score > cheapest) break;
    if (label.key && best.get(label.key) !== label) continue;
    expanded++;
    const node = graph.nodes.get(label.node)!;
    for (const arc of graph.outgoing.get(node.id)!) {
      if (!label.previous && q.start.firstEdgeId && q.start.firstEdgeId !== arc.edge.id) continue;
      const prior = label.incoming;
      if (prior === arc.edge.id) {
        if (node.allowReversal) extend(label, arc, null, true);
      } else if (!prior || !node.routes) extend(label, arc, null, false);
      else for (const r of node.routes) {
        if ((r.fromEdgeId === prior && r.toEdgeId === arc.edge.id) ||
            (r.bidirectional !== false && r.toEdgeId === prior && r.fromEdgeId === arc.edge.id)) {
          extend(label, arc, r, false);
        }
      }
    }
  }
  const plans = [...results.values()].sort((a, b) => a.costSec - b.costSec ||
    (a.berthId === b.berthId ? 0 : (a.berthId ?? '') < (b.berthId ?? '') ? -1 : 1));
  return { plans, expanded, incompatibleSettings };
}

export function findPath(input: DirectedPortGraph, query: RouteQuery): PathPlan | null {
  return findPaths(input, query).plans[0] ?? null;
}
