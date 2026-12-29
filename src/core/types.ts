// Pure headless TypeScript types for Yardmaster simulation engine.
// ZERO React / DOM / Canvas dependencies allowed in src/core/.

import type { DispatchState, BlockReason, WaitEdge } from './dispatch';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Pose {
  x: number;
  y: number;
  angle: number; // radians
}

export interface OBB {
  cx: number;
  cy: number;
  halfLength: number;
  halfWidth: number;
  angle: number; // radians
}

export type TrackNodeKind = 'switch' | 'buffer' | 'portal' | 'junction' | 'crossing';
export type SwitchPosition = 'straight' | 'diverging';
export type RoutePosition = SwitchPosition | 2 | 3;
export type TurnoutNumber = 6 | 8 | 9 | 12 | 16;
export type TrackworkAssemblyKind =
  | 'simple_turnout' | 'symmetric_wye' | 'curved_wye'
  | 'symmetric_three_way' | 'asymmetric_three_way' | 'single_slip'
  | 'double_slip_inside' | 'double_slip_outside'
  | 'diamond_crossing' | 'movable_point_diamond'
  | 'crossover' | 'scissors_crossover' | 'gauntlet_track';

export interface NodePortRoute {
  id: string;
  index: number;
  edgePair: [string, string];
  kind: 'through' | 'diverging';
  turnoutNumber: TurnoutNumber | null;
  maxSpeedKmh: number | null; // null leaves line, vehicle and curvature limits in force
  curveResistanceFactor: number;
}

export interface TrackworkAssembly {
  id: string;
  kind: TrackworkAssemblyKind;
  nodeIds: string[];
  edgeIds: string[];
  clearanceGroupId?: string;
}

export type TrackFacility =
  | { id: string; kind: 'buffer_stop'; nodeId: string; type: 'fixed' | 'friction_hydraulic';
      setbackM: number; impactToleranceMps: number }
  | { id: string; kind: 'derailer'; edgeId: string; s: number; direction: 1 | -1; name?: string }
  | { id: string; kind: 'expansion_joint'; edgeId: string; s: number; direction: 1 | -1;
      name: string; bridgeId: string; inspection: string };

export interface DerailerState {
  position: 'engaged' | 'retracted';
  lockedBy?: string;
  trainId?: string;
}

export interface SwitchConfig {
  facingEdgeId: string;
  straightEdgeId: string;
  divergingEdgeId: string;
  initialState: SwitchPosition | 'normal' | 'reverse';
  turnoutNumber?: TurnoutNumber;
  throwDurationSec?: number; // default 2.5s in Stage 0 manual mode
}

export interface CrossingConfig {
  pairA: [string, string];
  pairB: [string, string];
}

export interface PortalConfig {
  label: string;
  direction: 'west' | 'east';
  role?: 'inbound' | 'outbound' | 'bidirectional'; // defaults to 'bidirectional'
}

/** Drawing dimensions in metres. Overrides describe the permanent way, independently of signalling. */
export interface TrackworkDimensions {
  gauge: number;
  railHead: number;
  guardGap: number;
  crossingGap: number;
  flareGap: number;
  switchGap: number;
  throw: number;
  tipOffset: number;
  heelOffset: number;
  bearerPitch: number;
  bearerEnd: number;
}

export interface TrackNode {
  id: string;
  name?: string;
  kind: TrackNodeKind;
  pos: Vec2;
  assemblyKind?: TrackworkAssemblyKind;
  routes?: NodePortRoute[];
  initialRouteIndex?: number;
  turnoutNumber?: TurnoutNumber;
  bladeOffsetM?: number;
  outsideBlades?: boolean;
  trackwork?: Partial<Omit<TrackworkDimensions, 'gauge' | 'railHead' | 'bearerPitch' | 'bearerEnd'>>;
  switchConfig?: SwitchConfig;
  crossingConfig?: CrossingConfig;
  portalConfig?: PortalConfig;
}

export type TrackType =
  | 'mainline'
  | 'yard'
  | 'headshunt'
  | 'platform'
  | 'runaround'
  | 'lead'
  | 'siding'
  | 'industry';

export type CargoType = 'coal' | 'ore' | 'general' | 'fuel' | 'container' | 'cement' | 'none';

export type EdgeGeometry =
  | { type: 'line' }
  | { type: 'quadratic'; control: Vec2 }
  | { type: 'cubic'; control1: Vec2; control2: Vec2 }
  | { type: 'polyline'; points: Vec2[] };

export interface TrackEdge {
  id: string;
  /** Pieces of one continuous drawn rail, ordered in the same direction. Geometry only. */
  centerlineId?: string;
  code: string;
  name: string;
  fromNodeId: string;
  toNodeId: string;
  trackType: TrackType;
  maxSpeedMps: number;
  maxSpeedKmh?: number;
  geometry: EdgeGeometry;
  allowSwitchback?: boolean;
  passengerPlatform?: boolean;
  travelDirection?: 1 | -1;
  gradePermille?: number;
  gradeStartS?: number;
  gradeEndS?: number;
  spotting?: { spotMinS: number; spotMaxS: number; parallelCars: number; shipper: string };
  clearanceGroupId?: string;
  platformCargoTypes?: CargoType[];
}

export type SignalKind = 'main' | 'shunt';
export type SignalRole = 'mainline_home' | 'mainline_block' | 'shunting';
export type SignalAspect =
  | 'red'
  | 'yellow_diverging'
  | 'yellow'
  | 'yellow_green'
  | 'green'
  | 'white';
export type SignalSystemId = 'CN' | 'US' | 'JP' | 'EU';
export type SignalMountType = 'high' | 'dwarf';
export type SignalSide = 'left' | 'right';

export interface SignalDef {
  id: string;
  name: string;
  kind: SignalKind;
  requestThroughExit?: boolean; // departure reference for through-route extension only
  role?: SignalRole; // optional explicit role override; auto-derived via resolveSignalRole if omitted
  edgeId: string;
  s: number; // distance in meters from edge.fromNodeId
  direction: 1 | -1; // governs trains travelling in this edge direction
  initialAspect: SignalAspect;
  sideOverride?: SignalSide; // overrides regional default side for narrow track spacing
  mountType?: SignalMountType; // inferred if omitted: main -> high, shunt -> dwarf
}

export type SceneryKind =
  | 'ballast_pad'
  | 'concrete_pad'
  | 'platform'
  | 'warehouse'
  | 'signal_box'
  | 'coal_pile'
  | 'container_pad'
  | 'foliage'
  | 'water'
  | 'tank'
  | 'bridge_deck'
  | 'label';

export interface SceneryItem {
  id: string;
  kind: SceneryKind;
  x: number;
  y: number;
  w?: number;
  h?: number;
  angle?: number;
  text?: string;
  color?: string;
  fontSize?: number;
}

export type VehicleKind =
  | 'shunter'
  | 'mainline_loco'
  | 'gondola'
  | 'boxcar'
  | 'tankcar'
  | 'flatcar'
  | 'passenger_coach';

export interface Vehicle {
  sequenceIndex?: number;
  kickVented?: boolean;
  destinationBlockId?: string;
  id: string;
  code: string;
  kind: VehicleKind;
  dimensions?: import('../rolling-stock/scale').VehicleDimensions;
  unitRole?: 'cab' | 'motorCab' | 'intermediate';
  length: number; // body length in metres, excluding the gap between cars
  width: number; // meters
  color: string;
  cargoType: CargoType;
  cargoLoaded: boolean;
  loadState?: 'empty' | 'loaded';
  tareMassTons?: number;
  cargoMassTons?: number;
  service?: ServiceAction;
  servicing?: boolean;
  leased?: boolean;
  destinationHint?: string;
  targetPlatformEdgeId?: string;
  isLocomotive: boolean;
  flipped: boolean;
  modelId?: string; // catalog identity, independent of running number and paint
  contractId?: string; // linked FreightContract ID
  loadingProgress?: number; // 0..1 while servicing at matching platform
  wrongPlatformSec?: number; // elapsed stationary seconds on a mismatched platform
  wrongPlatformWarned?: boolean; // avoids repeating log spam for same stop
  maxSpeedKmh?: number; // optional per-vehicle structural max speed override
  massTons?: number; // optional total service mass override
  tareTons?: number; // optional freight car empty weight override
  cargoTons?: number; // optional freight car cargo load weight override
  powerKw?: number; // optional powered vehicle kW override
  maxTractiveEffortKn?: number; // optional powered vehicle starting TE override
}

export interface InitialConsistDef {
  id: string;
  name: string;
  edgeId: string;
  headS: number; // arc-length from fromNodeId of A-end front bumper
  dir: 1 | -1; // direction along edgeId pointing from B-end toward A-end
  maxSpeedMps?: number;
  accelMps2?: number;
  decelMps2?: number;
  vehicles: Omit<Vehicle, 'flipped'>[];
}

export interface MapBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface TrafficProfile {
  clockface?: 'kansai' | 'oakridge';
  firstServiceSec?: number;
  rapidPassThrough?: boolean;
  mode: 'branch_relaxed' | 'mixed_corridor' | 'busy_trunk';
  throughTrainIntervalSec?: number; // > 0 enables periodic through trains
  allowPassengerThrough?: boolean;
}

export interface IndustryDepotConfig {
  id: string;
  label: string;
  platformEdgeId: string;
  cargoType: CargoType;
  role: 'raw_input' | 'product_output' | 'logistics';
  capacity: number;
  initialStock: number;
  passiveRatePerSec?: number; // negative = natural consumption, positive = autonomous output
  requiresUpgrade?: UpgradeId;
}

export interface IndustryRecipeConfig {
  id: string;
  label: string;
  inputs: Array<{ depotId: string; amount: number }>;
  outputs: Array<{ depotId: string; amount: number }>;
  cycleSec: number;
  requiresUpgrade?: UpgradeId;
}

export interface ConsistLengthLimit {
  minCars: number;
  maxCars: number;
}

export interface YardIndustryConfig {
  depots: IndustryDepotConfig[];
  recipes: IndustryRecipeConfig[];
  consistLengthLimit?: ConsistLengthLimit;
}

export interface IndustryDepotRuntime {
  id: string;
  label: string;
  platformEdgeId: string;
  cargoType: CargoType;
  role: 'raw_input' | 'product_output' | 'logistics';
  capacity: number;
  stock: number;
  passiveRatePerSec: number;
  requiresUpgrade?: UpgradeId;
}

export interface IndustryState {
  depots: Record<string, IndustryDepotRuntime>;
  recipeTimers: Record<string, number>;
  deliveredUnits: number;
  shippedUnits: number;
  computedMinCars: number;
  computedMaxCars: number;
}

export interface PortalBlockStatus {
  blocked: boolean;
  reason?: string;
  blockingConsistId?: string;
}

export interface BasemapWaterPolygon {
  points: Vec2[];
  name?: string;
}

export interface BasemapWaterway {
  points: Vec2[];
  widthM: number;
}

export interface BasemapLandusePolygon {
  kind: 'industrial' | 'green' | 'urban' | 'port';
  points: Vec2[];
}

export interface BasemapRoad {
  kind: 'highway' | 'primary' | 'secondary';
  points: Vec2[];
  widthM: number;
}

export interface BasemapBuilding {
  kind: 'building' | 'tank' | 'silo';
  points?: Vec2[];
  center?: Vec2;
  radiusM?: number;
}

export interface MapBasemapData {
  waterPolygons: BasemapWaterPolygon[];
  waterways: BasemapWaterway[];
  landusePolygons: BasemapLandusePolygon[];
  roads: BasemapRoad[];
  buildings: BasemapBuilding[];
}

export interface CameraBookmark {
  id: string;
  label: string;
  center: Vec2;
  zoom: number;
}

export interface YardMapData {
  vehicleRulesVersion?: import('../rolling-stock/catalog').VehicleRulesVersion;
  trackwork?: Partial<TrackworkDimensions> & { profile?: string };
  id: string;
  name: string;
  description: string;
  version: string;
  signalSystem?: SignalSystemId; // defaults to 'CN' if omitted
  northAngleDeg?: number; // clockwise angle from screen-up to true North
  initialFunds?: number; // overrides DEFAULT_INITIAL_FUNDS for large real-world maps
  initialInterlockingMode?: InterlockingMode; // overrides default 'stage0_manual'
  initialUpgrades?: UpgradeId[] | Partial<UpgradeState>; // pre-unlocked upgrades on map load
  shunterFleetCap?: number; // overrides default fleet cap (3 for small yards, 6 for large yards)
  cameraBookmarks?: CameraBookmark[];
  trafficProfile?: TrafficProfile;
  industryConfig?: YardIndustryConfig;
  bounds: MapBounds;
  nodes: TrackNode[];
  edges: TrackEdge[];
  signals: SignalDef[];
  scenery?: SceneryItem[];
  assemblies?: TrackworkAssembly[];
  facilities?: TrackFacility[];
  basemap?: MapBasemapData;
  initialConsists: InitialConsistDef[];
}

// --- Runtime simulation types ---

export interface ChainEdge {
  edgeId: string;
  dir: 1 | -1; // points from B-end toward A-end
}

export type ShuntTask =
  | {
      id: string;
      type: 'move';
      targetEdgeId: string;
      targetS?: number;
      label: string;
    }
  | {
      id: string;
      type: 'couple';
      targetConsistId: string;
      preferredEnd?: 'auto' | 'east' | 'west';
      pickupEnd?: 'east' | 'west'; // physical end selected by the last pickup plan
      waitingForBypass?: boolean;
      label: string;
    }
  | {
      id: string;
      type: 'push_uncouple';
      targetEdgeId: string;
      targetS?: number;
      uncoupleCount: number;
      splitAfterIndex?: number;
      label: string;
    }
  | {
      id: string;
      type: 'dispatch';
      portalNodeId: string;
      label: string;
    };

export interface RouteStep {
  edgeId: string;
  dir: 1 | -1; // direction of travel along this edge for this leg
}

export interface RouteLeg {
  directionMode: 'forward' | 'reverse'; // forward = A-end leading, reverse = B-end leading
  steps: RouteStep[];
  stopEdgeId: string;
  stopS: number;
  isSwitchbackLeg: boolean;
}

export interface PlannedRoute {
  legs: RouteLeg[];
  currentLegIndex: number;
  totalCost: number;
  switchbackCount: number;
}

export type ConsistAIState =
  | 'idle'
  | 'moving'
  | 'reversing'
  | 'waiting_signal'
  | 'waiting_switch'
  | 'waiting_obstacle'
  | 'coupling'
  | 'derailed'
  | 'dispatched';

export type ConsistControlMode = 'player_shunter' | 'external_ai';

export type ExternalMissionKind =
  | 'inbound_dropoff'
  | 'outbound_pickup'
  | 'through_pass';

export type ExternalMissionPhase =
  | 'approaching'
  | 'entering_yard'
  | 'servicing'
  | 'departing';

export interface ExternalTrainMission {
  tripId?: string;
  priorityRank?: number;
  platformStop?: boolean;
  pickupOrderIds?: string[];
  kind: ExternalMissionKind;
  contractId?: string;
  targetYardEdgeId?: string;
  exitPortalNodeId: string;
  phase: ExternalMissionPhase;
  targetConsistId?: string;
  preferredCoupleEnd?: 'auto' | 'west' | 'east';
  serviceTimerSec?: number;
  awaitingHazmatFix?: boolean;
  blockedPickupEnd?: 'east' | 'west';
  hazmatBlockedReason?: string;
  scheduledAtSec?: number;
  deadlineSec?: number;
  trainNumber?: string;
}

export interface PortalExitState {
  portalNodeId: string;
  edgeId: string;
  outwardDir: 1 | -1;
  overshootM: number; // meters past the portal boundary (tail clears when >= totalLength + 2.0)
}

export type SecurementState = 'air_holding' | 'chocked' | 'unsecured';
export interface Consist {
  kick?: import('./kick').KickMotion;
  brakePrepState?: 'charging' | 'ready';
  pipePressureKpa?: number;
  charging?: { start: number; seconds: number; initialKpa: number; keepChocks?: boolean };
  securementState?: SecurementState;
  airUntilSec?: number;
  pendingCut?: { index: number; left: string; right: string; finish: number; airOnly: boolean };
  manualThrottle?: number; // absent = automatic, 0 = service brake, 1..100 = traction
  dragWarning?: 'chocks' | 'air';
  pbs?: {
    taskId: string;
    leg: number;
    stage: 'intent' | 'locked' | 'exit' | 'waiting';
    exiting?: boolean;
    interlocked?: boolean;
    berthId?: string;
    reason?: BlockReason | 'yield_for_priority';
    waits?: WaitEdge[];
    guardId?: string;
    stopEdgeId?: string;
    stopS?: number;
    retryAt?: number;
    holdHere?: boolean;
  };
  id: string;
  name: string;
  vehicles: Vehicle[];
  chain: ChainEdge[]; // chain[0] holds A-end front bumper; chain[k].dir points B->A
  headS: number; // arc-length on chain[0] of A-end front bumper
  speed: number; // m/s (> 0 moving A-end forward, < 0 moving B-end forward)
  maxSpeedMps: number;
  accelMps2: number;
  decelMps2: number;
  tasks: ShuntTask[];
  activeRoute: PlannedRoute | null;
  aiState: ConsistAIState;
  waitReason?: string;
  reversingTimerSec: number;
  obstacleWaitSec?: number;
  lastRerouteAtSec?: number;
  lastInboundRetrySec?: number;
  routeWaitSec?: number; // consecutive waiting seconds for external dynamic bypass reroute
  lastDynamicRerouteAtSec?: number;
  portalExit?: PortalExitState;
  holdSignal?: boolean; // when true, ARS never auto-opens signals for this consist
  arsBlockReason?: string; // transient UI diagnostic when ARS cannot route this consist
  arsConflict?: RouteConflictInfo;
  derailed: boolean;
  incidentId?: string;
  dispatched?: boolean;
  controlMode?: ConsistControlMode; // defaults to 'player_shunter' for legacy saves
  externalMission?: ExternalTrainMission;
  zoneLabel?: string; // optional operator-assigned yard zone tag (e.g. '主货场' / 'コスモ石油')
  purchaseCost?: number; // original acquisition cost used for 60% retirement refund
  activeSignalAspect?: SignalAspect; // last passed main signal aspect governing current block
  activeSignalLimitMps?: number; // speed limit enforced by last passed main signal
  divergingHold?: {
    direction: 1 | -1;
    remainingM: number; // until the trailing end leaves the last turnout
    returnM: number; // withdrawal past the approach signal after reversing
    nextAspect?: 'yellow' | 'yellow_green';
  };
}

export interface SwitchRuntimeState {
  nodeId: string;
  position: SwitchPosition;
  targetPosition: SwitchPosition;
  routeIndex?: number; // multi-position devices; binary machines use the legacy fields
  targetRouteIndex?: number;
  startBladePos?: number;
  startRouteWeights?: number[];
  bladePos: number; // continuous 0.0 (straight) .. 1.0 (diverging)
  moving: boolean;
  progress: number; // 0..1 remaining-travel progress
  throwDurationSec: number;
}

export interface SignalRuntimeState {
  id: string;
  aspect: SignalAspect;
  divergingSpeedKmh?: number;
  commandedOpen?: boolean; // permission to open, independent of temporary occupancy
}

export type InterlockingMode =
  | 'stage0_manual'
  | 'stage1_track_circuit'
  | 'stage2_interlocking';

export type IncidentType =
  | 'sideswipe'
  | 'split_switch'
  | 'collision'
  | 'derailer'
  | 'buffer_strike';

export interface IncidentRecord {
  id: string;
  timeSec: number;
  type: IncidentType;
  pos: Vec2;
  consistIds: string[];
  title: string;
  detail: string;
  recoveryFee: number;
  resolved: boolean;
}

export interface SimLogEntry {
  id: string;
  timeSec: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export type ContractKind = 'inbound' | 'outbound';
export type FreightFlow = 'unit_cycle' | 'mixed_manifest' | 'transit_reblock';
export type ServiceAction = 'load' | 'unload' | 'transfer' | 'buffer';
export type ContractStatus =
  | 'available'
  | 'accepted'
  | 'in_progress'
  | 'ready_for_pickup'
  | 'completed'
  | 'cancelled';

export interface ContractCarSpec {
  service?: ServiceAction;
  modelId?: string;
  kind: VehicleKind;
  cargoType: CargoType;
  count: number;
  targetPlatformEdgeId: string;
  color: string;
  length: number;
  width: number;
  codePrefix: string;
}

export interface PlatformProgressGroup {
  platformEdgeId: string;
  platformCode: string;
  total: number;
  done: number;
  wrongPlatformCars: Array<{
    code: string;
    currentPlatform: string;
    targetPlatform: string;
  }>;
}

export interface FreightContract {
  strictBlockOrder?: boolean;
  blockGrade?: import('./blockOrder').BlockGrade;
  blockOrderBonus?: number;
  reclassificationCost?: number;
  flow?: FreightFlow;
  shipperIds?: string[];
  pickupPortalNodeId?: string;
  handshakeSec?: number;
  freeTimeSec?: number;
  demurrageCost?: number;
  demurrageRate?: number;
  impactDamageCost?: number;
  surcharge?: number;
  billedTons?: number;
  severeLate?: boolean;
  departurePayout?: number;
  id: string;
  code: string;
  title: string;
  kind: ContractKind;
  cargoType: CargoType;
  carCount: number;
  carSpecs: ContractCarSpec[];
  targetPlatformEdgeId: string;
  status: ContractStatus;
  baseReward: number;
  onTimeBonus: number;
  latePenalty: number;
  windowDurationSec: number;
  acceptedAtSec?: number;
  deadlineSec?: number;
  serviceDurationPerCarSec: number;
  loadingProgress: number; // 0..1 aggregate across contract vehicles
  vehicleIds: string[];
  pickupCalled?: boolean;
  hazmatWarning?: string;
  requiresHazmatBuffer?: boolean;
  originPortalNodeId?: string;
  exitPortalNodeId?: string;
  shipper?: string;
  urgency?: 'normal' | 'high' | 'urgent';
}

export interface ExternalTrainNotice {
  trip?: import('./servicePlan').Trip;
  actualEntrySec?: number;
  actualArrivalSec?: number;
  actualDepartureSec?: number;
  actualExitSec?: number;
  delaySec?: number;
  delayPenalty?: number;
  platformEdgeId?: string;
  automaticService?: boolean;
  pickupOrderIds?: string[];
  id: string;
  trainNumber: string;
  label: string;
  kind: ExternalMissionKind;
  entryPortalNodeId: string;
  exitPortalNodeId: string;
  targetYardEdgeId?: string;
  contractId?: string;
  targetConsistId?: string;
  preferredCoupleEnd?: 'auto' | 'west' | 'east';
  spawnAtSec: number; // original eligibility time for an automatic request
  retryAtSec?: number; // absent on old saves, new requests and admitted trains
  deadlineSec?: number;
  status: 'awaiting_clearance' | 'scheduled' | 'active' | 'completed';
  admissionHoldReason?: string; // portal capacity gate reason while waiting outside map
  consistId?: string;
  isPassenger?: boolean;
  carSpecs?: ContractCarSpec[];
}

export type UpgradeId =
  | 'track_circuit'
  | 'electric_switches'
  | 'interlocking'
  | 'ars_auto_routing'
  | 'p1_crane_1'
  | 'p1_crane_2'
  | 'p2_dock_1'
  | 'p2_dock_2'
  | 'p3_container'
  | 'p3_hazmat';

export interface UpgradeState {
  unlocked: UpgradeId[];
  electricSwitches: boolean;
  arsAutoRouting: boolean;
  p1Level: number; // 0 | 1 | 2
  p2Level: number; // 0 | 1 | 2
  p3ContainerUnlocked: boolean;
  p3HazmatUnlocked: boolean;
}

export type RouteConflictKind =
  | 'wrong_mode'
  | 'no_route'
  | 'already_locked'
  | 'edge_occupied'
  | 'switch_locked'
  | 'crossing_locked'
  | 'edge_locked'
  | 'switch_occupied'
  | 'corridor_conflict';

export interface RouteConflictInfo {
  kind: RouteConflictKind;
  edgeId?: string;
  nodeId?: string;
  blockingConsistId?: string;
  blockingRouteId?: string;
}

export interface RouteSetResult {
  ok: boolean;
  partial?: boolean;
  alreadyLocked?: boolean;
  route?: LockedRoute;
  reason: string;
  conflict?: RouteConflictInfo;
}

export type RouteSectionStatus = 'pending' | 'occupied' | 'cleared';

export interface LockedRoute {
  id: string;
  originSignalId: string;
  destEdgeId: string;
  edgeIds: string[];
  switchPositions: Record<string, RoutePosition>;
  derailerIds?: string[];
  crossingNodeIds?: string[];
  sectionStates?: Record<string, RouteSectionStatus>;
  switchEdgePairs?: Record<string, [string, string]>;
  crossingEdgePairs?: Record<string, [string, string]>;
  consistId?: string;
  governedSignalIds?: string[];
  guardSignalId?: string; // protected stopping point of a partial route
  createdAtSec: number;
  trainEntered: boolean;
  signalOpened: boolean;
  label: string;
}

export interface DeadlockCycle {
  id: string; // canonical sorted consistIds key
  consistIds: string[]; // ordered around the cycle A -> B -> ... -> A
  edgeIds: string[];
  detectedAtSec: number;
  durationSec: number;
  summary: string;
}

export interface SimState {
  skates?: Record<string, number>;
  serviceClock?: import('./servicePlan').ServiceClock;
  economy?: import('./economy').Economy;
  dispatch?: DispatchState;
  dispatchTick?: number;
  deadlockClock?: { scan: number; since: Record<string, number>; retry: Record<string, number> };
  schemaVersion: number;
  readonly vehicleRulesVersion: import('../rolling-stock/catalog').VehicleRulesVersion;
  map: YardMapData;
  simTimeSec: number;
  paused: boolean;
  timeScale: number;
  funds: number;
  interlockingMode: InterlockingMode;
  arsMainlineEnabled: boolean;
  arsShuntingEnabled: boolean;
  switches: Record<string, SwitchRuntimeState>;
  derailers: Record<string, DerailerState>;
  signals: Record<string, SignalRuntimeState>;
  consists: Consist[];
  contracts: FreightContract[];
  externalTrains: ExternalTrainNotice[];
  industry: IndustryState;
  upgrades: UpgradeState;
  lockedRoutes: LockedRoute[];
  incidents: IncidentRecord[];
  activeDeadlocks?: DeadlockCycle[];
  logs: SimLogEntry[];
  dispatchedCount: number;
  totalFines: number;
  nextThroughTrainSec: number;
  nextId: number;
}

export interface ArcSample {
  s: number;
  x: number;
  y: number;
  angle: number;
}

export interface CompiledEdge {
  edge: TrackEdge;
  samples: ArcSample[];
  length: number;
  bbox: MapBounds;
}

export interface EdgeSpan {
  edgeId: string;
  sMin: number;
  sMax: number;
}

export interface ConsistGeometrySnapshot {
  consistId: string;
  vehiclePoses: Pose[];
  vehicleOBBs: OBB[];
  vehicleOutDistM: number[]; // > 0 when car lies on a virtual portal entry/exit ray outside the map
  occupiedEdgeSpans: EdgeSpan[];
  occupiedNodeIds: string[];
  totalLength: number;
  tailEdgeId: string;
  tailDir: 1 | -1; // still points B->A
  tailS: number;
  tailChainIndex: number;
}
