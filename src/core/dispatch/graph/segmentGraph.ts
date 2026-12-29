import type { ConflictGroups, DirectedPortGraph, Direction, PortEdge, PortNode } from '../types.js';

export interface Arc {
  edge: PortEdge;
  direction: Direction;
  from: string;
  to: string;
}

export interface CompressedSegment {
  segmentId: number;
  direction: Direction;
  from: string;
  to: string;
  lengthM: number;
  arcs: readonly Arc[];
}

export interface SegmentGraph {
  nodes: ReadonlyMap<string, PortNode>;
  edges: ReadonlyMap<string, PortEdge>;
  incident: ReadonlyMap<string, readonly PortEdge[]>;
  outgoing: ReadonlyMap<string, readonly Arc[]>;
  segments: readonly CompressedSegment[];
  locations: ReadonlyMap<Arc, { segment: CompressedSegment; index: number }>;
  sharedActuators: ReadonlySet<string>;
  lowerBoundSecPerM: number;
}

export function nonnegative(n: number): number {
  if (!Number.isFinite(n) || n < 0) throw new RangeError('Expected a finite nonnegative value');
  return n;
}

export function positive(n: number): number {
  if (!nonnegative(n)) throw new RangeError('Expected a positive value');
  return n;
}

export function directions(edge: PortEdge): Direction[] {
  return !edge.direction || edge.direction === 'both' ? [1, -1] : [edge.direction];
}

export function isHolding(edge: PortEdge): boolean {
  return edge.kind === 'holding' || !!edge.berths?.length;
}

function compatible(a: PortEdge, b: PortEdge) {
  return !isHolding(a) && !isHolding(b) && a.kind === b.kind &&
    a.speedMps === b.speedMps && a.curvePenaltySec === b.curvePenaltySec &&
    a.corridorId === b.corridorId && a.bottleneck === b.bottleneck &&
    directions(a).length === directions(b).length &&
    !a.conflictGroupIds?.length && !b.conflictGroupIds?.length;
}

const cache = new WeakMap<DirectedPortGraph, SegmentGraph>();

function normalizeGroups<T extends ConflictGroups>(item: T): T {
  if (item.conflictGroupId === undefined) return item;
  return { ...item, conflictGroupIds: [...new Set([item.conflictGroupId, ...(item.conflictGroupIds ?? [])])] };
}

/** Graphs are immutable snapshots. Replace the graph object after any edit. */
export function buildSegmentGraph(graph: DirectedPortGraph, compress = true): SegmentGraph {
  const known = compress && cache.get(graph);
  if (known) return known;
  const nodes = new Map<string, PortNode>();
  const edges = new Map<string, PortEdge>();
  const incident = new Map<string, PortEdge[]>();
  const outgoing = new Map<string, Arc[]>();
  for (const n of graph.nodes) {
    if (!n.id || nodes.has(n.id)) throw new Error('Invalid node ' + n.id);
    if (n.position && !n.position.every(Number.isFinite)) throw new Error('Invalid coordinates');
    const normalized = normalizeGroups(n);
    nodes.set(n.id, n.routes ? { ...normalized, routes: n.routes.map(normalizeGroups) } : normalized);
    incident.set(n.id, []);
    outgoing.set(n.id, []);
  }
  const arcs: Arc[] = [];
  let lower = Infinity;
  for (const raw of graph.edges) {
    const e = normalizeGroups(raw);
    if (!e.id || edges.has(e.id) || !nodes.has(e.from) || !nodes.has(e.to) || e.from === e.to) {
      throw new Error('Invalid edge ' + e.id);
    }
    if (e.direction !== undefined && ![1, -1, 'both'].includes(e.direction)) throw new Error('Invalid direction');
    if (e.corridorDirection !== undefined && ![1, -1].includes(e.corridorDirection)) throw new Error('Invalid corridor direction');
    positive(e.lengthM);
    positive(e.speedMps);
    nonnegative(e.curvePenaltySec ?? 0);
    const a = nodes.get(e.from)!.position, b = nodes.get(e.to)!.position;
    if (!a || !b) lower = 0;
    else {
      const span = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (span) lower = Math.min(lower, e.lengthM / e.speedMps / span);
    }
    edges.set(e.id, e);
    incident.get(e.from)!.push(e);
    incident.get(e.to)!.push(e);
    for (const direction of directions(e)) {
      const from = direction === 1 ? e.from : e.to;
      const to = direction === 1 ? e.to : e.from;
      const arc = { edge: e, direction, from, to };
      outgoing.get(from)!.push(arc);
      arcs.push(arc);
    }
  }
  const actuatorNodes = new Map<string, string>(), sharedActuators = new Set<string>();
  for (const n of graph.nodes) {
    const ids = new Set<string>();
    for (const r of n.routes ?? []) {
      if (!r.id || ids.has(r.id) || r.fromEdgeId === r.toEdgeId ||
          ![r.fromEdgeId, r.toEdgeId].every((id) => incident.get(n.id)!.some((e) => e.id === id))) {
        throw new Error('Invalid port route at ' + n.id);
      }
      ids.add(r.id);
      if (!r.passive) {
        const key = r.actuatorId ?? n.id;
        if (actuatorNodes.has(key) && actuatorNodes.get(key) !== n.id) sharedActuators.add(key);
        actuatorNodes.set(key, n.id);
      }
      nonnegative(r.switchCostSec ?? 0);
      nonnegative(r.turnPenaltySec ?? 0);
      if (r.speedMps !== undefined) positive(r.speedMps);
    }
  }

  const successor = new Map<Arc, Arc>();
  const interior = new Set<Arc>();
  if (compress) for (const arc of arcs) {
    const n = nodes.get(arc.to)!;
    if (n.routes || n.allowReversal || n.decisionPoint || n.conflictGroupIds?.length ||
        incident.get(n.id)!.length !== 2) continue;
    const next = outgoing.get(n.id)!.find((x) => x.edge !== arc.edge);
    if (!next || !compatible(arc.edge, next.edge)) continue;
    successor.set(arc, next);
    interior.add(next);
  }

  const segments: CompressedSegment[] = [];
  const locations = new Map<Arc, { segment: CompressedSegment; index: number }>();
  function trace(first: Arc) {
    const chain: Arc[] = [];
    const segment = {
      segmentId: segments.length, direction: first.direction, from: first.from, to: first.to,
      lengthM: 0, arcs: chain,
    };
    let arc: Arc | undefined = first;
    while (arc && !locations.has(arc)) {
      locations.set(arc, { segment, index: chain.length });
      chain.push(arc);
      segment.lengthM += arc.edge.lengthM;
      segment.to = arc.to;
      arc = successor.get(arc);
    }
    segments.push(segment);
  }
  for (const arc of arcs) if (!interior.has(arc)) trace(arc);
  // A pure degree-two ring has no boundary. Pick its first input arc.
  for (const arc of arcs) if (!locations.has(arc)) trace(arc);
  const result = { nodes, edges, incident, outgoing, segments, locations, sharedActuators,
    lowerBoundSecPerM: Number.isFinite(lower) ? lower : 0 };
  if (compress) cache.set(graph, result);
  return result;
}
