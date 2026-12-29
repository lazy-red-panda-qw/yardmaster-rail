import type { DirectedPortGraph, DispatchState, PassageDecision, PassageRequest, PbsReservation } from '../types.js';
import { approachSection, evaluatePassage, onward } from './slotGate.js';

/** Call at the decision boundary with a fresh origin and real-time costs.
 * No mutations until every section and the projected capacity test succeed. */
export function requestPbsThroatPassage(
  graph: DirectedPortGraph, state: DispatchState, request: PassageRequest
): PassageDecision {
  const result = evaluatePassage(graph, state, request, true);
  if (!result.ok) return result;
  const reservation: PbsReservation = {
    agentId: request.agentId, berthId: result.plan.berthId!,
    ...(request.target.contact ? { contact: { ...request.target.contact } } : {}),
    approach: approachSection(graph, request.start),
    sections: result.plan.sections.map((s) => ({
      ...s, entryRoute: s.entryRoute && { ...s.entryRoute },
      conflictGroupIds: [...s.conflictGroupIds], corridor: s.corridor && { ...s.corridor },
    })),
    clearedSections: 0, enteredBerth: false, nextTarget: onward(request),
  };
  state.reservations.push(reservation);
  state.intents = state.intents.filter((i) => i.request.agentId !== request.agentId);
  return result;
}

export interface OccupancyAdvance {
  agentId: string;
  /** Absolute count in the original path. Last section = fully settled. */
  clearedSections: number;
  sourceCleared?: boolean;
  approachCleared?: boolean;
  enteredBerth?: boolean;
}

/** Front entry and tail clearance are independent for a long body. */
export function advanceOccupancyAndRelease(state: DispatchState, update: OccupancyAdvance) {
  const { agentId, clearedSections } = update;
  const r = state.reservations.find((x) => x.agentId === agentId);
  if (!r || !Number.isInteger(clearedSections) || clearedSections < r.clearedSections ||
      clearedSections > r.sections.length) throw new RangeError('Invalid tail progress');
  const settled = clearedSections === r.sections.length;
  if (update.approachCleared || clearedSections > 0) r.approach = null;
  if (settled || update.sourceCleared || clearedSections > 0) {
    state.occupants = state.occupants.filter((o) => o.agentId !== agentId || o.berthId === r.berthId);
  }
  if ((update.enteredBerth || settled) && !r.enteredBerth) {
    state.occupants.push({ agentId, berthId: r.berthId, nextTarget: r.nextTarget });
    r.enteredBerth = true;
  }
  r.clearedSections = clearedSections;
  if (settled) state.reservations = state.reservations.filter((x) => x !== r);
}
