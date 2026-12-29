import type {
  DirectedPortGraph, DispatchState, PathSection, WaitEdge,
} from '../types.js';
import { analyzePoolTopology } from '../graph/poolTopology.js';
import { buildSegmentGraph } from '../graph/segmentGraph.js';

export function createDispatchState(): DispatchState {
  return { intents: [], reservations: [], occupants: [], unscheduled: [] };
}

interface Footprint {
  owner: string;
  edgeId?: string;
  sMin?: number;
  sMax?: number;
  groups?: readonly string[];
  actuator?: string | null;
  routeKey?: string;
  berthId?: string;
}

function routeKey(section: PathSection) {
  const r = section.entryRoute;
  return r ? JSON.stringify([r.nodeId, r.routeId]) : undefined;
}

/** Lock ownership is derived from the uncleared suffix. Repeated uses of
 * the same group therefore survive release of an earlier section. */
export function resourceView(graph: DirectedPortGraph, state: DispatchState) {
  const g = buildSegmentGraph(graph);
  const { berths } = analyzePoolTopology(graph);
  const footprints: Footprint[] = [];

  function spot(owner: string, berthId: string): Footprint {
    const b = berths.get(berthId);
    if (!b) throw new Error('Unknown berth ' + berthId);
    return {
      owner, berthId, edgeId: b.edgeId, sMin: b.sMin, sMax: b.sMax,
      groups: [...(g.edges.get(b.edgeId)!.conflictGroupIds ?? []), ...b.conflictGroupIds],
    };
  }
  for (const o of state.occupants) {
    const place = spot(o.agentId, o.berthId);
    // Keep exclusive berth ownership but use measured intervals for an
    // already co-located agent leaving in the unobstructed direction.
    if (state.unscheduled.some((u) => u.agentId === o.agentId &&
        u.intervals?.some((v) => v.edgeId === place.edgeId))) place.edgeId = undefined;
    footprints.push(place);
  }
  for (const o of state.unscheduled) {
    for (const id of o.berthIds ?? []) footprints.push(spot(o.agentId, id));
    for (const part of o.intervals ?? []) {
      footprints.push({ owner: o.agentId, ...part, groups: g.edges.get(part.edgeId)!.conflictGroupIds });
    }
    if (o.conflictGroupIds?.length) footprints.push({ owner: o.agentId, groups: o.conflictGroupIds });
  }
  for (const r of state.reservations) {
    if (r.approach) footprints.push({
      owner: r.agentId, edgeId: r.approach.edgeId, groups: r.approach.conflictGroupIds,
    });
    for (let i = r.clearedSections; i < r.sections.length; i++) {
      const s = r.sections[i];
      footprints.push({ owner: r.agentId, edgeId: s.edgeId, sMin: s.sMin, sMax: s.sMax,
        groups: s.conflictGroupIds, actuator: s.entryRoute?.actuatorId, routeKey: routeKey(s),
        berthId: i === r.sections.length - 1 ? r.berthId : undefined });
    }
  }

  function conflicts(candidate: Footprint): WaitEdge[] {
    const waits: WaitEdge[] = [];
    for (const other of footprints) {
      if (other.owner === candidate.owner) continue;
      let resource: string | undefined;
      if (candidate.berthId && candidate.berthId === other.berthId) resource = 'berth/' + candidate.berthId;
      else if (candidate.edgeId && other.edgeId === candidate.edgeId &&
          (candidate.sMin ?? 0) < (other.sMax ?? Infinity) && (other.sMin ?? 0) < (candidate.sMax ?? Infinity)) {
        resource = 'edge/' + candidate.edgeId;
      } else if (candidate.actuator != null && candidate.actuator === other.actuator) {
        resource = 'actuator/' + candidate.actuator;
      } else if (candidate.routeKey && candidate.routeKey === other.routeKey) {
        resource = 'route/' + candidate.routeKey;
      } else {
        const group = candidate.groups?.find((id) => other.groups?.includes(id));
        if (group !== undefined) resource = 'group/' + group;
      }
      if (resource) waits.push({ waiter: candidate.owner, holder: other.owner, resource });
    }
    return waits;
  }

  return {
    berth: (agentId: string, berthId: string) => conflicts(spot(agentId, berthId)),
    section: (agentId: string, s: PathSection) => conflicts({
      owner: agentId, edgeId: s.edgeId, sMin: s.sMin, sMax: s.sMax, groups: s.conflictGroupIds,
      actuator: s.entryRoute?.actuatorId, routeKey: routeKey(s),
    }),
  };
}
