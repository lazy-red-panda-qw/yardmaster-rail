import type {
  BlockReason, CorridorUse, DirectedPortGraph, DispatchState, PassageDecision, PassageRequest,
  Direction, Origin, PathPlan, PathSection, PoolIntent, PoolTarget, WaitEdge,
} from '../types.js';
import { analyzePoolTopology, fitsBerth } from '../graph/poolTopology.js';
import { buildSegmentGraph, directions, positive } from '../graph/segmentGraph.js';
import { findPaths } from '../routing/yapfRouter.js';
import { resourceView } from './resources.js';

export function approachSection(graph: DirectedPortGraph, origin: Origin): PathSection | null {
  if (!origin.incomingEdgeId) return null;
  const e = buildSegmentGraph(graph).edges.get(origin.incomingEdgeId);
  if (!e || (e.from !== origin.nodeId && e.to !== origin.nodeId)) throw new Error('Invalid approach');
  const direction = e.to === origin.nodeId ? 1 : -1;
  if (!directions(e).includes(direction)) throw new Error('Approach direction prohibited');
  const link = analyzePoolTopology(graph).corridorByEdge.get(e.id);
  if (!link) return null; // Origin berth remains recorded in the occupancy ledger.
  return {
    edgeId: e.id, direction, sMin: 0, sMax: e.lengthM, reversal: false, costSec: 0,
    entryRoute: null, conflictGroupIds: [...(e.conflictGroupIds ?? [])],
    corridor: link.bidirectionalBottleneck ? {
      corridorId: link.corridorId, direction: direction * (e.corridorDirection ?? 1) as Direction,
    } : null,
  };
}

function corridorUses(plan: PathPlan, approach: PathSection | null): CorridorUse[] {
  const result: CorridorUse[] = approach?.corridor ? [approach.corridor] : [];
  for (const { corridor } of plan.sections) {
    if (corridor && !result.some((u) => u.corridorId === corridor.corridorId && u.direction === corridor.direction)) {
      result.push({ ...corridor });
    }
  }
  return result;
}

function denial(reason: BlockReason, waits: WaitEdge[] = []): PassageDecision {
  const unique = new Map(waits.map((w) => [JSON.stringify(w), w]));
  return { ok: false, reason, waits: [...unique.values()] };
}

export function onward(request: PassageRequest): PoolTarget | null {
  const next = request.nextTarget;
  if (!next) return null;
  return { ...next, minRequiredLengthM: next.minRequiredLengthM ?? request.agentLengthM };
}

// An unavailable place cannot veto an unrelated request. Pools depend on
// each other through shared clearance and the next declared capacity claim.
function capacityRegion(graph: DirectedPortGraph, state: DispatchState, request: PassageRequest) {
  const { sharing, berths } = analyzePoolTopology(graph);
  const region = new Set([request.target.poolId]);
  const links = new Map<string, string[]>();
  function connect(a: string, b?: string) {
    if (!b || a === b) return;
    const left = links.get(a) ?? [], right = links.get(b) ?? [];
    left.push(b);
    right.push(a);
    links.set(a, left);
    links.set(b, right);
  }
  function linkNext(from: string, target?: PoolTarget | null) {
    connect(from, target?.poolId);
    for (const id of target?.viaBerthIds ?? []) connect(from, berths.get(id)?.poolId);
  }
  for (const o of [...state.occupants, ...state.reservations]) {
    linkNext(berths.get(o.berthId)!.poolId, o.nextTarget);
  }
  for (const r of [request, ...state.intents.map((i) => i.request)]) {
    linkNext(r.target.poolId, r.nextTarget);
  }
  for (const pool of region) {
    for (const id of sharing.get(pool) ?? []) region.add(id);
    for (const id of links.get(pool) ?? []) region.add(id);
  }
  return region;
}

/** Project all granted arrivals, then find a finish order for the declared
 * subsequent moves. A finishing agent yields its current capacity. */
function canFinish(graph: DirectedPortGraph, state: DispatchState, region: Set<string>, projected: Map<string, {
  berthId: string; nextTarget: PoolTarget | null;
}>) {
  const { pools, berths } = analyzePoolTopology(graph);
  const occupied = new Map(state.occupants.map((o) => [o.agentId, o]));
  for (const r of state.reservations) occupied.set(r.agentId, r);
  for (const [agentId, future] of projected) occupied.set(agentId, { agentId, ...future });
  // Measurements of a moving owner describe its *current* body. In the
  // finish projection that same body has moved to its destination.
  const measured = state.unscheduled.filter((u) => !projected.has(u.agentId) &&
    !state.reservations.some((r) => r.agentId === u.agentId) && !occupied.get(u.agentId)?.nextTarget);
  // Only the safe-finish projection consumes a sink. Actual section
  // ownership is retained until explicit tail clearance.
  for (const [id, o] of occupied) if (berths.get(o.berthId)?.sink) occupied.delete(id);
  const pending = [...occupied.values()].filter((o) => o.nextTarget && region.has(o.nextTarget.poolId));
  while (pending.length) {
    const view = resourceView(graph, {
      intents: [], reservations: [], occupants: [...occupied.values()], unscheduled: measured,
    });
    const index = pending.findIndex((o) => {
      const next = o.nextTarget!;
      if (next.viaBerthIds?.some((id) => view.berth(o.agentId, id).length)) return false;
      return pools.get(next.poolId)?.berths.some((b) => b.berthId !== o.berthId &&
        fitsBerth(b, next, 0) && !view.berth(o.agentId, b.berthId).some((w) => w.holder !== next.contact?.occupantId));
    });
    if (index < 0) return false;
    const [done] = pending.splice(index, 1);
    occupied.delete(done.agentId);
  }
  return true;
}

interface Pending {
  request: PassageRequest;
  berths: string[];
}

// Augmenting paths detect shortages within any subset of compatible places.
// With independent places and no onward demand this is the complete test.
function hasMatching(pending: Pending[], start: number, available: (id: string) => boolean) {
  const holder = new Map<string, number>();
  function assign(i: number, seen: Set<string>): boolean {
    for (const id of pending[i].berths) {
      if (seen.has(id) || !available(id)) continue;
      seen.add(id);
      const prior = holder.get(id);
      if (prior === undefined || assign(prior, seen)) {
        holder.set(id, i);
        return true;
      }
    }
    return false;
  }
  for (let i = start; i < pending.length; i++) if (!assign(i, new Set())) return false;
  return true;
}

// Matching is provisional. Only coupled places or future resource claims need
// an explicit assignment to check mutual exclusion and a safe finish order.
function preservesCapacity(
  graph: DirectedPortGraph, state: DispatchState, request: PassageRequest, candidate: PathPlan,
  pending: Pending[], region: Set<string>
): 'safe' | 'passing_reserve' | 'unsafe_exchange' {
  const { berths } = analyzePoolTopology(graph);
  const edges = buildSegmentGraph(graph).edges;
  const claimed = new Map([[request.agentId, { berthId: candidate.berthId!, nextTarget: onward(request) }]]);
  const held = new Set<string>();
  const resourcesById = new Map<string, string[]>();
  const keys = (id: string) => {
    const known = resourcesById.get(id);
    if (known) return known;
    const b = berths.get(id)!;
    const groups = [...b.conflictGroupIds, ...(edges.get(b.edgeId)!.conflictGroupIds ?? [])];
    const result = ['berth/' + id, ...groups.map((g) => 'group/' + g)];
    resourcesById.set(id, result);
    return result;
  };
  for (const key of keys(candidate.berthId!)) held.add(key);
  const available = (id: string) => keys(id).every((k) => !held.has(k));
  const future = request.nextTarget || pending.some((p) => p.request.nextTarget) ||
    [...state.occupants, ...state.reservations].some((o) => o.nextTarget && region.has(o.nextTarget.poolId));
  if (!future && pending.every((p) => p.berths.every((id) => keys(id).length === 1))) {
    return hasMatching(pending, 0, available) ? 'safe' : 'passing_reserve';
  }
  let matched = false;
  function search(i: number): boolean {
    if (i === pending.length) {
      matched = true;
      return canFinish(graph, state, region, claimed);
    }
    if (!hasMatching(pending, i, available)) return false;
    const { request: req, berths: choices } = pending[i];
    for (const id of choices) {
      const resources = keys(id);
      if (!available(id)) continue;
      for (const key of resources) held.add(key);
      claimed.set(req.agentId, { berthId: id, nextTarget: onward(req) });
      if (search(i + 1)) return true;
      claimed.delete(req.agentId);
      for (const key of resources) held.delete(key);
    }
    return false;
  }
  return search(0) ? 'safe' : matched ? 'unsafe_exchange' : 'passing_reserve';
}

function opposingClaims(state: DispatchState, requester: string) {
  const claims: { holder: string; use: CorridorUse }[] = [];
  for (const i of state.intents) if (i.request.agentId !== requester) {
    for (const use of i.corridors) claims.push({ holder: i.request.agentId, use });
  }
  for (const r of state.reservations) if (r.agentId !== requester) {
    if (r.approach?.corridor) claims.push({ holder: r.agentId, use: r.approach.corridor });
    for (const section of r.sections.slice(r.clearedSections)) {
      if (section.corridor) claims.push({ holder: r.agentId, use: section.corridor });
    }
  }
  return claims;
}

export function evaluatePassage(
  graph: DirectedPortGraph, state: DispatchState, request: PassageRequest, jit: boolean
): PassageDecision {
  const { agentId, agentLengthM, target } = request;
  positive(agentLengthM);
  if (!agentId) throw new Error('Missing agent ID');
  if (state.reservations.some((r) => r.agentId === agentId)) return denial('already_reserved');
  const topology = analyzePoolTopology(graph);
  const pool = topology.pools.get(target.poolId);
  if (!pool) return denial('unreachable');
  const roles = pool.berths.filter((b) => target.role === undefined || b.roles.includes(target.role));
  if (!roles.length) return denial('role_mismatch');
  const long = roles.filter((b) => b.usableLengthM >= Math.max(agentLengthM, target.minRequiredLengthM ?? 0));
  if (!long.length) return denial('length_exceeded');
  if (!long.some((b) => fitsBerth(b, target, agentLengthM))) return denial('no_forward_exit');

  const view = resourceView(graph, state);
  const claims = opposingClaims(state, agentId);
  const opposing: WaitEdge[] = [], busy: WaitEdge[] = [], full: WaitEdge[] = [];
  const approach = approachSection(graph, request.start);
  function canEnter(use: CorridorUse | null) {
    if (!use) return true;
    const conflict = claims.find((c) => c.use.corridorId === use.corridorId && c.use.direction !== use.direction);
    if (!conflict) return true;
    opposing.push({ waiter: agentId, holder: conflict.holder, resource: 'corridor/' + use.corridorId });
    return false;
  }
  const yieldReason = jit ? 'opposing_corridor_active' : 'yield_WaitForOpposingClear';
  if (approach) {
    if (!canEnter(approach.corridor)) return denial(yieldReason, opposing);
    const occupied = view.section(agentId, approach);
    if (jit && occupied.length) return denial('throat_conflict', occupied);
  }
  const own = state.occupants.find((o) => o.agentId === agentId)?.berthId;
  const { plans, incompatibleSettings } = findPaths(graph, {
    ...request, allBerths: true, atomic: jit,
    accept(section, berth) {
      if (!canEnter(section.corridor)) return false;
      if (berth) {
        if (berth.berthId === own && request.start.firstEdgeId !== berth.edgeId) return false;
        const blocked = view.berth(agentId, berth.berthId).filter((w) => w.holder !== target.contact?.occupantId);
        if (blocked.length) {
          full.push(...blocked);
          return false;
        }
      }
      if (!jit) return true;
      const blocked = view.section(agentId, section).filter((w) => !(berth && w.holder === target.contact?.occupantId &&
        w.resource === 'edge/' + section.edgeId));
      busy.push(...blocked);
      return !blocked.length;
    },
  });
  if (!plans.length) {
    if (opposing.length) return denial(yieldReason, opposing);
    if (full.length) return denial('pool_full', full);
    if (busy.length || incompatibleSettings) return denial('throat_conflict', busy);
    return denial('unreachable');
  }

  const region = capacityRegion(graph, state, request);
  const pending = state.intents.filter((i) => i.request.agentId !== agentId &&
    region.has(i.request.target.poolId) &&
    // A sink is reusable after each exit. Do not reserve it as a permanent
    // passing berth for a queued intent behind the body trying to exit.
    // Live occupancy, opposing traffic and JIT section locks still apply.
    !topology.pools.get(i.request.target.poolId)?.berths.every((b) => b.sink)).map((intent) => {
    const req = intent.request;
    const choices = findPaths(graph, { ...req, allBerths: true,
      accept(section, berth) {
        if (section.corridor && !intent.corridors.some((c) =>
          c.corridorId === section.corridor!.corridorId && c.direction === section.corridor!.direction)) return false;
        return !berth || (!view.berth(req.agentId, berth.berthId).some((w) => w.holder !== req.target.contact?.occupantId) &&
          !state.occupants.some((o) => o.agentId === req.agentId && o.berthId === berth.berthId));
      },
    });
    return { request: req, berths: choices.plans.map((p) => p.berthId!) };
  }).sort((a, b) => a.berths.length - b.berths.length);
  let reason: BlockReason = 'passing_reserve';
  for (const plan of plans) {
    const result = preservesCapacity(graph, state, request, plan, pending, region);
    if (result === 'safe') return { ok: true, plan };
    if (result === 'unsafe_exchange') reason = result;
  }
  const waits = pending.map(({ request: r }) => ({
    waiter: agentId, holder: r.agentId, resource: 'capacity/' + r.target.poolId,
  }));
  if (reason === 'unsafe_exchange') {
    for (const owner of [...state.occupants, ...state.reservations]) {
      const poolId = topology.berths.get(owner.berthId)!.poolId;
      if (owner.agentId !== agentId && region.has(poolId)) {
        waits.push({ waiter: agentId, holder: owner.agentId, resource: 'capacity/' + poolId });
      }
    }
  }
  return denial(reason, waits);
}

/** The route is only a preview. Commit capacity and directional intent. */
export function requestPoolIntent(
  graph: DirectedPortGraph, state: DispatchState, request: PassageRequest
): PassageDecision {
  const result = evaluatePassage(graph, state, request, false);
  if (!result.ok) return result;
  const intent: PoolIntent = {
    request: JSON.parse(JSON.stringify(request)) as PassageRequest,
    corridors: corridorUses(result.plan, approachSection(graph, request.start)),
  };
  state.intents = [...state.intents.filter((i) => i.request.agentId !== request.agentId), intent];
  return result;
}
