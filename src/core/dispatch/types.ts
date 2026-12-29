/** Distances are metres, speeds metres per second and all costs seconds. */
export type Direction = 1 | -1;

export interface ConflictGroups {
  conflictGroupId?: string;
  conflictGroupIds?: readonly string[];
}

export interface PortRoute extends ConflictGroups {
  id: string;
  fromEdgeId: string;
  toEdgeId: string;
  bidirectional?: boolean;
  speedMps?: number;
  switchCostSec?: number;
  turnPenaltySec?: number;
  /** Independent actuators on the same node may be set concurrently. */
  actuatorId?: string;
  passive?: boolean;
}

export interface PortNode extends ConflictGroups {
  id: string;
  /** An explicit matrix is exhaustive. An empty matrix closes the node. */
  routes?: readonly PortRoute[];
  allowReversal?: boolean;
  decisionPoint?: boolean;
  position?: readonly [number, number];
}

export interface BerthSpec<Role extends string = string> {
  /** A sink removes the body from this network after the booked movement. */
  sink?: boolean;
  berthId: string;
  poolId: string;
  roles: readonly Role[];
  sMin?: number;
  sMax?: number;
  usableLengthM?: number;
  entryDirections?: readonly Direction[];
  exitDirections?: readonly Direction[];
  isDeadEnd?: boolean;
  conflictGroupIds?: readonly string[];
}

export interface PortEdge<Role extends string = string> extends ConflictGroups {
  id: string;
  from: string;
  to: string;
  lengthM: number;
  speedMps: number;
  direction?: Direction | 'both';
  curvePenaltySec?: number;
  berths?: readonly BerthSpec<Role>[];
  /** Without explicit metadata an unmarked edge has no stopping capacity. */
  kind?: 'transit' | 'throat' | 'holding';
  poolId?: string;
  roles?: readonly Role[];
  corridorId?: string;
  corridorDirection?: Direction;
  bottleneck?: boolean;
}

export interface DirectedPortGraph<Role extends string = string> {
  readonly nodes: readonly PortNode[];
  readonly edges: readonly PortEdge<Role>[];
}

export interface PoolBerth extends Required<BerthSpec> {
  edgeId: string;
}

export interface HoldingPool {
  poolId: string;
  berths: readonly PoolBerth[];
  corridorIds: readonly string[];
}

export interface TransitCorridor {
  corridorId: string;
  edgeIds: readonly string[];
  poolIds: readonly string[];
  adjacentCorridorIds: readonly string[];
  bidirectionalBottleneck: boolean;
  capacity: 0;
}

export interface PoolTarget {
  poolId: string;
  /** Other places that must be vacated to reach the next resource. */
  viaBerthIds?: readonly string[];
  /** Optional approach constraints and the cost of continuing beyond each place. */
  entries?: readonly { berthId: string; direction: Direction; costSec?: number }[];
  /** A single authorized contact, never a clearance on intermediate sections. */
  contact?: { berthId: string; occupantId: string; direction: Direction };
  stopS?: number;
  role?: string;
  minRequiredLengthM?: number;
  requireForwardExit?: boolean;
  canAssist?: boolean;
  preferredExitDirection?: Direction;
  nonPreferredExitPenaltySec?: number;
}

export interface Origin {
  nodeId: string;
  /** A body already partway along its first edge cannot change its origin port. */
  firstEdgeId?: string;
  s?: number;
  /** Edge just traversed, used to enforce the first port transition. */
  incomingEdgeId?: string;
}

export interface CostOptions {
  speedMps?: number;
  reversalPenaltySec?: number;
  activeRoutes?: Readonly<Record<string, string>>;
  occupancyPenaltySec?: Readonly<Record<string, number>>;
}

export interface PassageRequest extends CostOptions {
  agentId: string;
  agentLengthM: number;
  start: Origin;
  target: PoolTarget;
  /** Subsequent resource claim for the safe-finish test, if any. */
  nextTarget?: PoolTarget;
}

export interface RouteSelection {
  nodeId: string;
  routeId: string;
  actuatorId: string | null;
}

export interface CorridorUse {
  corridorId: string;
  direction: Direction;
}

export interface PathSection {
  edgeId: string;
  direction: Direction;
  sMin: number;
  sMax: number;
  entryRoute: RouteSelection | null;
  conflictGroupIds: string[];
  corridor: CorridorUse | null;
  reversal: boolean;
  costSec: number;
}

export interface PathPlan {
  berthId: string | null;
  sections: PathSection[];
  costSec: number;
}

export interface PoolIntent {
  request: PassageRequest;
  corridors: CorridorUse[];
}

export interface PbsReservation {
  contact?: PoolTarget['contact'];
  agentId: string;
  berthId: string;
  /** Transit approach under the body when a fresh plan starts at a boundary. */
  approach: PathSection | null;
  sections: PathSection[];
  clearedSections: number;
  enteredBerth: boolean;
  nextTarget: PoolTarget | null;
}

export interface BerthOccupancy {
  agentId: string;
  berthId: string;
  nextTarget: PoolTarget | null;
}

export interface UnscheduledOccupancy {
  agentId: string;
  intervals?: readonly { edgeId: string; sMin?: number; sMax?: number }[];
  berthIds?: readonly string[];
  conflictGroupIds?: readonly string[];
}

export interface WaitEdge {
  waiter: string;
  holder: string;
  resource: string;
}

export interface DispatchState {
  intents: PoolIntent[];
  reservations: PbsReservation[];
  occupants: BerthOccupancy[];
  unscheduled: UnscheduledOccupancy[];
}

export type BlockReason =
  | 'length_exceeded' | 'role_mismatch' | 'no_forward_exit' | 'unreachable'
  | 'pool_full' | 'passing_reserve' | 'unsafe_exchange' | 'already_reserved'
  | 'yield_WaitForOpposingClear' | 'opposing_corridor_active' | 'throat_conflict';

export type PassageDecision =
  | { ok: true; plan: PathPlan }
  | { ok: false; reason: BlockReason; waits: WaitEdge[] };
