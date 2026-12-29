import { kickCars, kickMass, kickStep, MAX_KICK_MPS } from './kick';
import { kickPreview, transferKick } from './kickControl';
import {
  ChainEdge,
  CompiledEdge,
  Consist,
  ConsistGeometrySnapshot,
  EdgeSpan,
  IncidentRecord,
  IncidentType,
  PlannedRoute,
  RouteLeg,
  ShuntTask,
  SignalAspect,
  SimLogEntry,
  SimState,
  SignalRuntimeState,
  SwitchRuntimeState,
  TrackType,
  Vec2,
  YardMapData,
} from './types';
import {
  compileMapEdges,
  computeConsistLength,
  evaluateConsistGeometry,
  getConsistEndpoints,
  normalizeAngle,
  sampleEdge,
  walkBackwardAlongChain,
} from './geometry';
import {
  isPassengerPlatform,
  FOULING_MAX_SCAN_M,
  FOULING_OCCUPANCY_PAD_M,
  FOULING_STOP_BUFFER_M,
  buildMapLookups,
  getEdgeBaseSpeedLimitMps,
  getEdgeCurveSpeedLimitMps,
  getEdgeMinCurveRadiusM,
  getEntryNodeId,
  getExitNodeId,
  getFouledNodeMap,
  getFoulingTopology,
  getNodeEdgeDir,
  getNodeEntryFoulingDistance,
  getNodeEntryFoulingInfo,
  isDeadEndTrack,
  requiredSwitchPositionForTransition,
  resolveCrossingNextEdge,
  resolveSwitchTraversal,
  validateMap,
} from './topology';
import {
  activeIndex, binaryPosition, bladeTarget, driveSwitch, nodeRoutes, positionIndex,
  routeBadge, targetIndex, transitionRoute,
} from './trackwork';
import {
  clearanceBlocked, coversDerailer, facilityIndex, initialDerailers, syncDerailers,
} from './facilities';
import { testOBBOverlap } from './sat';
import { couplingClearance, pickupEnds, validateHazmatFormation, type PickupEnd } from './timetableBridge';
import { forgetPassage, hydrateRailLedger, syncRailOccupancy } from './railLedger';
import {
  accrueRent, accrueTraction, AUTOMATIC_APPROACH, chargeImpact, closureSpeed, hydrateEconomy, MAX_CLOSURE, postLedger,
} from './economy';
import { spottingStops } from './spotting';
import { admitRailIntent, canAutomate } from './simCoreBridge';
import {
  AIR_HOLD_SEC, CUT_SEC, bookDrag, coastCut, connectAir, consistGrade, dragForce,
  hydrateBrakes, isPreparing, isRollingAway, stepCharge,
} from './brakes';
import { initServiceClock } from './servicePlan';
import {
  planCoupleRoute,
  planDispatchRoute,
  planMoveRoute,
} from './pathfinder';
import {
  getInterlockingStageNumber,
  resolveSignalRole,
  resolveSignalVisual,
} from './signalSystems';
import {
  computeConsistPhysics,
  computeTractionAccelMps2,
  resistanceKn, setFreightLoad,
  createVehicle, getVehiclePresetByKind, identifyLegacyVehicles, NEW_GAME_VEHICLE_RULES,
  fitInitialVehicle, mapForVehicleRules, savedVehicleRules,
} from './rollingStock';
import { splitOffset } from '../rolling-stock/geometry';
import {
  DEFAULT_INITIAL_FUNDS,
  createDefaultUpgrades,
} from './upgrades';
import {
  initStarterContracts,
  refillAvailableContracts,
  settleContractOnDeparture,
  stepContracts,
} from './contracts';
import {
  createInitialIndustryState,
  stepIndustry,
} from './industry';
import {
  cancelRoutesForConsist,
  getSignalAspect,
  getSignalSpeedLimitMs,
  isAutomaticBlock,
  isSwitchLockedByRoute,
  routeSignalIds,
  SIGNAL_EPSILON_M,
  stepInterlocking,
  syncAllSignalAspects,
} from './interlocking';
import {
  detectDeadlockCycles,
  getCorridorTopology,
  tryDynamicBypassReroute,
} from './corridorControl';
import {
  TimetableSimHelpers,
  grantExternalTrainClearance,
  handleExternalConsistDispatched,
  recallBlockedExternalLoco as recallBlockedImpl,
  rerouteExternalTrain,
  stepTimetable,
} from './timetable';
import {
  CURRENT_SCHEMA_VERSION,
  exportSaveJson,
  importSaveJson,
} from './storage';

export const SIGNAL_STANDOFF_M = 4.0;
export const SWITCH_STANDOFF_M = 5.5;
export const PULL_LOOKOUT_SIGHT_M = 90;
export const PULL_OBSTACLE_STANDOFF_M = 7.0;
export const PUSH_LOOKOUT_SIGHT_M = 22;
export const PUSH_OBSTACLE_STANDOFF_M = 5.0;
export const MAX_COUPLING_SPEED_MPS = MAX_CLOSURE;
export const COUPLING_TOUCH_DIST_M = 1.6;
export const PICKUP_STANDOFF_M = 12;
const PICKUP_CHECK_M = 15;
export const REVERSING_PAUSE_SEC = 0.85;
export const DEFAULT_MANUAL_THROW_SEC = 2.5;
const MAX_SUBSTEP_SEC = 0.05;
const MAX_LOGS = 120;

export function getCompiledEdges(
  map: YardMapData
): Record<string, CompiledEdge> {
  return compileMapEdges(map);
}

function allocId(state: SimState, prefix: string): string {
  const id = `${prefix}_${state.nextId}`;
  state.nextId += 1;
  return id;
}

export function addLog(
  state: SimState,
  level: SimLogEntry['level'],
  message: string
): void {
  state.logs.unshift({
    id: allocId(state, 'log'),
    timeSec: state.simTimeSec,
    level,
    message,
  });
  if (state.logs.length > MAX_LOGS) {
    state.logs.length = MAX_LOGS;
  }
}


export type SpeedLimitSource =
  | 'track'
  | 'rolling_stock'
  | 'curve'
  | 'switch_diverging'
  | 'signal'
  | 'coupling'
  | 'op_mode';

export type OperationalSpeedMode =
  | 'shunt_push'
  | 'shunt_pull'
  | 'transfer_run'
  | 'mainline_run';

export interface OperationalSpeedLimit {
  mode: OperationalSpeedMode;
  limitMps: number;
  limitKmh: number;
  label: string;
}

export interface ConsistSpeedLimitInfo {
  limitMps: number;
  limitKmh: number;
  source: SpeedLimitSource;
  sourceLabel: string;
  operationalMode: OperationalSpeedMode;
  totalMassTons: number;
  totalPowerKw: number;
  maxTractiveEffortKn: number;
  serviceDecelMps2: number;
  structuralMaxSpeedKmh: number;
}

function computeLegRemainingDistM(
  leg: RouteLeg | null | undefined,
  leadEdgeId: string | undefined,
  leadS: number,
  compiled: Record<string, CompiledEdge>
): number {
  if (!leg || leg.steps.length === 0 || !leadEdgeId) return 0;
  let stepIdx = leg.steps.findIndex((st) => st.edgeId === leadEdgeId);
  if (stepIdx < 0) stepIdx = 0;
  let total = 0;
  for (let i = stepIdx; i < leg.steps.length; i++) {
    const st = leg.steps[i];
    const comp = compiled[st.edgeId];
    if (!comp) break;
    const startS = i === stepIdx ? leadS : st.dir === 1 ? 0 : comp.length;
    const endS =
      st.edgeId === leg.stopEdgeId && i === leg.steps.length - 1
        ? leg.stopS
        : st.dir === 1
          ? comp.length
          : 0;
    total += Math.max(0, (endS - startS) * st.dir);
    if (i === leg.steps.length - 1) break;
  }
  return total;
}

const TRANSFER_THRESHOLD_M = 350;

// Only the remaining distance to this leg's stop or reversal counts.
export function resolveOperationalSpeedLimit(
  state: SimState,
  consist: Consist,
  leg?: RouteLeg | null,
  geo?: ConsistGeometrySnapshot,
  compiledEdges?: Record<string, CompiledEdge>
): OperationalSpeedLimit {
  const compiled = compiledEdges ?? getCompiledEdges(state.map);
  const activeLeg =
    leg !== undefined
      ? leg
      : consist.activeRoute?.legs[consist.activeRoute.currentLegIndex] ?? null;

  const isForward = activeLeg
    ? activeLeg.directionMode === 'forward'
    : consist.speed >= 0;
  const leadVehicle = isForward
    ? consist.vehicles[0]
    : consist.vehicles[consist.vehicles.length - 1];
  const isPulling = Boolean(leadVehicle?.isLocomotive);

  // 1. Pushing/shoving consist (cars in front) MUST stay <= 20 km/h to match 22m lookout
  if (consistHasLocomotive(consist) && !isPulling) {
    return {
      mode: 'shunt_push',
      limitMps: 20 / 3.6,
      limitKmh: 20,
      label: '推进调车',
    };
  }

  // A player dispatch remains a yard movement, including the final exit.
  if (consist.controlMode === 'external_ai') {
    return {
      mode: 'mainline_run',
      limitMps: Infinity,
      limitKmh: Infinity,
      label: '干线运行',
    };
  }

  const reverseGeo = !isForward ? geo ?? evaluateConsistGeometry(consist, compiled) : undefined;
  const leadEdgeId = reverseGeo?.tailEdgeId ?? consist.chain[0]?.edgeId;
  const leadS = reverseGeo?.tailS ?? consist.headS;
  const trackType = compiled[leadEdgeId]?.edge.trackType;
  if (
    (trackType === 'mainline' || trackType === 'lead') &&
    !isDeadEndTrack(state.map, leadEdgeId) &&
    computeLegRemainingDistM(activeLeg, leadEdgeId, leadS, compiled) > TRANSFER_THRESHOLD_M
  ) {
    const hasCars = consist.vehicles.some((v) => !v.isLocomotive);
    const kmh = 50;
    return {
      mode: 'transfer_run',
      limitMps: kmh / 3.6,
      limitKmh: kmh,
      label: hasCars ? '转场取送' : '单机转场',
    };
  }

  // 2. Standard pulling shunting mode
  return {
    mode: 'shunt_pull',
    limitMps: 35 / 3.6,
    limitKmh: 35,
    label: '牵引调车',
  };
}

function getTrackTypeLimitLabel(trackType: TrackType): string {
  switch (trackType) {
    case 'mainline':
      return '正线';
    case 'lead':
      return '咽喉线';
    case 'yard':
    case 'headshunt':
    case 'runaround':
      return '编组线';
    case 'platform':
      return '站台线';
    case 'siding':
    case 'industry':
      return '专用线';
  }
}

function getSignalAspectShortLabel(aspect?: SignalAspect): string {
  switch (aspect) {
    case 'yellow_diverging':
      return '侧股黄闪';
    case 'yellow':
      return '注意黄灯';
    case 'yellow_green':
      return '绿黄减速';
    case 'red':
      return '红灯停止';
    case 'white':
      return '调车信号';
    default:
      return '信号限速';
  }
}

function getStructuralLimitLabel(
  kind: Consist['vehicles'][number]['kind'],
  isDmu: boolean
): string {
  if (isDmu || kind === 'passenger_coach') return '客车构造';
  if (kind === 'shunter' || kind === 'mainline_loco') return '机车构造';
  return '货车构造';
}

/**
 * Pure telemetry helper computing the instantaneous winning speed limit (and its source)
 * across all 5 constraints: line base speed, rolling stock structural speed, curve radius,
 * diverging switch turnout, and active passed signal / coupling approach.
 */
export function getConsistTelemetry(
  state: SimState,
  consist: Consist,
  geos?: Record<string, ConsistGeometrySnapshot>
): ConsistSpeedLimitInfo {
  const compiled = getCompiledEdges(state.map);
  const lookups = buildMapLookups(state.map);
  const phys = computeConsistPhysics(consist.vehicles, state);
  const leg = consist.activeRoute?.legs[consist.activeRoute.currentLegIndex];
  const geo = geos?.[consist.id] ?? evaluateConsistGeometry(consist, compiled);
  const leadEdgeId = leg?.directionMode === 'reverse' ? geo.tailEdgeId : consist.chain[0]?.edgeId;
  const leadComp = leadEdgeId ? compiled[leadEdgeId] : undefined;

  let limitMps = phys.structuralMaxSpeedMps;
  let source: SpeedLimitSource = 'rolling_stock';
  let sourceLabel = getStructuralLimitLabel(phys.structuralLimitingKind, phys.isPassengerDmu);

  const consider = (mps: number, src: SpeedLimitSource, label: string) => {
    if (mps < limitMps - 1e-4) {
      limitMps = mps;
      source = src;
      sourceLabel = label;
    }
  };

  if (leadComp) {
    consider(
      getEdgeBaseSpeedLimitMps(leadComp.edge),
      'track',
      getTrackTypeLimitLabel(leadComp.edge.trackType)
    );
    const curveLimit = getEdgeCurveSpeedLimitMps(leadComp);
    if (Number.isFinite(curveLimit)) {
      consider(curveLimit, 'curve', '弯道限速');
    }
  }

  // Posted restrictions (e.g. a bridge) end when the last car clears.
  for (const span of geo.occupiedEdgeSpans) {
    if (span.edgeId === leadEdgeId) continue;
    const edge = compiled[span.edgeId].edge;
    if (edge.maxSpeedKmh !== undefined) {
      consider(getEdgeBaseSpeedLimitMps(edge), 'track', getTrackTypeLimitLabel(edge.trackType));
    }
  }

  for (const nodeId of geo.occupiedNodeIds) {
    const node = lookups.nodeMap.get(nodeId);
    const sw = state.switches[nodeId];
    if (!node || !sw) continue;
    const route = nodeRoutes(node)[activeIndex(sw)];
    if (route?.kind === 'diverging') {
      consider(route.maxSpeedKmh! / 3.6, 'switch_diverging', `#${route.turnoutNumber} 侧股道岔`);
    }
  }

  if (
    typeof consist.activeSignalLimitMps === 'number' &&
    Number.isFinite(consist.activeSignalLimitMps) &&
    consist.activeSignalLimitMps > 0
  ) {
    consider(
      consist.activeSignalLimitMps,
      'signal',
      getSignalAspectShortLabel(consist.activeSignalAspect)
    );
  }

  const opLimit = resolveOperationalSpeedLimit(state, consist, leg, geo, compiled);
  if (Number.isFinite(opLimit.limitMps)) {
    consider(opLimit.limitMps, 'op_mode', opLimit.label);
  }

  return {
    limitMps,
    limitKmh: limitMps * 3.6,
    source,
    sourceLabel,
    operationalMode: opLimit.mode,
    totalMassTons: phys.totalMassTons,
    totalPowerKw: phys.totalPowerKw,
    maxTractiveEffortKn: phys.maxTractiveEffortKn,
    serviceDecelMps2: phys.serviceDecelMps2,
    structuralMaxSpeedKmh: phys.structuralMaxSpeedKmh,
  };
}

export function consistHasLocomotive(consist: Consist): boolean {
  return consist.vehicles.some((v) => v.isLocomotive);
}

/** Start the player-facing game using the current vehicle catalog. */
export function createNewGame(map: YardMapData): SimState {
  return createSimulationState(mapForVehicleRules(map, NEW_GAME_VEHICLE_RULES));
}

/** Reproduce a map as authored. Pre-versioned map files describe 5A scenarios. */
export function createSimulationState(map: YardMapData): SimState {
  const validation = validateMap(map);
  if (!validation.valid) {
    throw new Error(`Invalid yard map: ${validation.errors.join('; ')}`);
  }
  const compiled = getCompiledEdges(map);
  const lookups = buildMapLookups(map);

  const switches: Record<string, SwitchRuntimeState> = {};
  for (const node of map.nodes) {
    if (node.kind !== 'switch') continue;
    const count = nodeRoutes(node).length;
    const index = node.initialRouteIndex ?? positionIndex(node.switchConfig?.initialState ?? 'straight');
    switches[node.id] = {
      nodeId: node.id, position: binaryPosition(index), targetPosition: binaryPosition(index),
      ...(count > 2 ? { routeIndex: index, targetRouteIndex: index } : {}),
      bladePos: index / (count - 1), moving: false, progress: 0,
      throwDurationSec: node.switchConfig?.throwDurationSec ?? DEFAULT_MANUAL_THROW_SEC,
    };
  }

  const signals: Record<string, SignalRuntimeState> = {};
  for (const sig of map.signals) {
    signals[sig.id] = {
      id: sig.id,
      aspect: sig.initialAspect,
      commandedOpen: isAutomaticBlock(sig) || sig.initialAspect !== 'red',
    };
  }

  const consists: Consist[] = [];
  const session = { map, vehicleRulesVersion: savedVehicleRules(map.vehicleRulesVersion) };
  for (const def of map.initialConsists) {
    const vehicles = def.vehicles.map((v) => ({ ...v, flipped: false }));
    identifyLegacyVehicles(map.id, vehicles);
    for (const v of vehicles) fitInitialVehicle(map, v);
    const shortTestTrack = map.id === 'trackwork_proving_ground' &&
      ['T14', 'T15', 'GA', 'GB'].includes(def.id) && def.headS === 18;
    const headS = shortTestTrack && vehicles[0]?.dimensions ? 24 : def.headS;
    const totalLen = computeConsistLength(vehicles);
    // Build chain extending backward from (def.edgeId, headS) in direction -def.dir
    const chain: ChainEdge[] = [{ edgeId: def.edgeId, dir: def.dir }];
    let rem = totalLen;
    let curEdgeId = def.edgeId;
    let curDir = def.dir;
    let avail =
      curDir === 1 ? headS : compiled[curEdgeId].length - headS;

    // Follow legal backward track if initial consist spans across a node
    let guard = 0;
    while (rem > avail + 1e-6 && guard < 10) {
      guard++;
      rem -= avail;
      const curEdge = lookups.edgeMap.get(curEdgeId)!;
      const backNodeId = getEntryNodeId(curEdge, curDir);
      const backNode = lookups.nodeMap.get(backNodeId);
      if (!backNode || backNode.kind === 'buffer' || backNode.kind === 'portal') {
        break;
      }
      const connected = lookups.nodeEdges.get(backNodeId) ?? [];
      let nextEdge = connected.find((e) => e.id !== curEdgeId);
      if (backNode.kind === 'switch') {
        const check = resolveSwitchTraversal(backNode, curEdgeId, switches[backNode.id]);
        nextEdge = check.ok ? lookups.edgeMap.get(check.nextEdgeId) : undefined;
      } else if (backNode.kind === 'crossing') {
        const nextId = resolveCrossingNextEdge(backNode, curEdgeId);
        nextEdge = nextId ? lookups.edgeMap.get(nextId) : undefined;
      }
      if (!nextEdge) break;
      // Moving from backNode into nextEdge moves backward relative to train, so B->A dir is opposite
      const travelBackDir = getNodeEdgeDir(nextEdge, backNodeId);
      const nextBtoADir: 1 | -1 = travelBackDir === 1 ? -1 : 1;
      chain.push({ edgeId: nextEdge.id, dir: nextBtoADir });
      curEdgeId = nextEdge.id;
      curDir = nextBtoADir;
      avail = compiled[curEdgeId].length;
    }

    const phys = computeConsistPhysics(vehicles, session);
    consists.push({
      id: def.id,
      name: def.name,
      controlMode: 'player_shunter',
      vehicles,
      chain,
      headS,
      speed: 0,
      maxSpeedMps: phys.structuralMaxSpeedMps,
      accelMps2: computeTractionAccelMps2(phys, 0),
      decelMps2: phys.serviceDecelMps2,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    });
  }

  const initialUpgrades = createDefaultUpgrades();
  let initialInterlocking: SimState['interlockingMode'] =
    map.initialInterlockingMode ?? 'stage0_manual';
  const pushUnlocked = (uid: SimState['upgrades']['unlocked'][number]) => {
    if (!initialUpgrades.unlocked.includes(uid)) {
      initialUpgrades.unlocked.push(uid);
    }
  };

  if (Array.isArray(map.initialUpgrades)) {
    for (const uid of map.initialUpgrades) {
      pushUnlocked(uid);
      if (uid === 'track_circuit' && initialInterlocking === 'stage0_manual') {
        initialInterlocking = 'stage1_track_circuit';
      } else if (uid === 'interlocking') {
        initialInterlocking = 'stage2_interlocking';
      } else if (uid === 'electric_switches') {
        initialUpgrades.electricSwitches = true;
      } else if (uid === 'ars_auto_routing') {
        initialUpgrades.arsAutoRouting = true;
      } else if (uid === 'p1_crane_1') {
        initialUpgrades.p1Level = Math.max(initialUpgrades.p1Level, 1);
      } else if (uid === 'p1_crane_2') {
        initialUpgrades.p1Level = Math.max(initialUpgrades.p1Level, 2);
      } else if (uid === 'p2_dock_1') {
        initialUpgrades.p2Level = Math.max(initialUpgrades.p2Level, 1);
      } else if (uid === 'p2_dock_2') {
        initialUpgrades.p2Level = Math.max(initialUpgrades.p2Level, 2);
      } else if (uid === 'p3_container') {
        initialUpgrades.p3ContainerUnlocked = true;
      } else if (uid === 'p3_hazmat') {
        initialUpgrades.p3HazmatUnlocked = true;
      }
    }
  } else if (map.initialUpgrades && typeof map.initialUpgrades === 'object') {
    const partial = map.initialUpgrades;
    if (Array.isArray(partial.unlocked)) {
      for (const uid of partial.unlocked) pushUnlocked(uid);
    }
    if (partial.electricSwitches) {
      initialUpgrades.electricSwitches = true;
      pushUnlocked('track_circuit');
      pushUnlocked('electric_switches');
    }
    if (partial.arsAutoRouting) {
      initialUpgrades.arsAutoRouting = true;
      initialUpgrades.electricSwitches = true;
      initialInterlocking = 'stage2_interlocking';
      pushUnlocked('track_circuit');
      pushUnlocked('electric_switches');
      pushUnlocked('interlocking');
      pushUnlocked('ars_auto_routing');
    }
    if (typeof partial.p1Level === 'number') initialUpgrades.p1Level = partial.p1Level;
    if (typeof partial.p2Level === 'number') initialUpgrades.p2Level = partial.p2Level;
    if (partial.p3ContainerUnlocked) {
      initialUpgrades.p3ContainerUnlocked = true;
      pushUnlocked('p3_container');
    }
    if (partial.p3HazmatUnlocked) {
      initialUpgrades.p3HazmatUnlocked = true;
      pushUnlocked('p3_hazmat');
    }
  }

  if (initialInterlocking === 'stage1_track_circuit') pushUnlocked('track_circuit');
  if (initialInterlocking === 'stage2_interlocking') {
    pushUnlocked('track_circuit');
    pushUnlocked('interlocking');
  }
  if (initialUpgrades.electricSwitches) {
    for (const sw of Object.values(switches)) {
      sw.throwDurationSec = 0.4;
    }
  }

  const state: SimState = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...session,
    simTimeSec: 0,
    paused: false,
    timeScale: 1,
    funds: map.initialFunds ?? DEFAULT_INITIAL_FUNDS,
    interlockingMode: initialInterlocking,
    arsMainlineEnabled: initialUpgrades.arsAutoRouting,
    arsShuntingEnabled: initialUpgrades.arsAutoRouting,
    switches,
    derailers: initialDerailers(map),
    signals,
    consists,
    contracts: [],
    externalTrains: [],
    industry: createInitialIndustryState(map),
    upgrades: initialUpgrades,
    lockedRoutes: [],
    incidents: [],
    activeDeadlocks: [],
    logs: [],
    dispatchedCount: 0,
    totalFines: 0,
    nextThroughTrainSec: map.trafficProfile?.firstServiceSec ?? map.trafficProfile?.throughTrainIntervalSec ?? 0,
    nextId: 1,
  };

  if (map.edges.some((e) => e.trackType === 'platform')) initStarterContracts(state);
  state.consists.forEach(hydrateBrakes);
  hydrateEconomy(state);
  initServiceClock(state);
  hydrateRailLedger(state);
  if (initialInterlocking !== 'stage0_manual') syncAllSignalAspects(state);

  addLog(
    state,
    'info',
    `已加载货场「${map.name}」。当前处于阶段 ${initialUpgrades.arsAutoRouting ? 3 : getInterlockingStageNumber(initialInterlocking)}。`
  );
  return state;
}

/**
 * Returns live occupancy snapshots for all active (non-dispatched) consists.
 */
export function computeAllGeometries(
  state: SimState
): Record<string, ConsistGeometrySnapshot> {
  const compiled = getCompiledEdges(state.map);
  const out: Record<string, ConsistGeometrySnapshot> = {};
  for (const c of state.consists) {
    if (c.dispatched) continue;
    out[c.id] = evaluateConsistGeometry(c, compiled);
  }
  return out;
}

export function getOccupiedEdgeIds(
  state: SimState,
  geos?: Record<string, ConsistGeometrySnapshot>
): Set<string> {
  const g = geos ?? computeAllGeometries(state);
  const set = new Set<string>();
  for (const snap of Object.values(g)) {
    for (const sp of snap.occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin > 0.05) {
        set.add(sp.edgeId);
      }
    }
  }
  return set;
}

export function getOccupiedSwitchNodeIds(
  state: SimState,
  geos?: Record<string, ConsistGeometrySnapshot>
): Set<string> {
  const g = geos ?? computeAllGeometries(state);
  const set = new Set<string>();
  for (const snap of Object.values(g)) {
    for (const nid of snap.occupiedNodeIds) {
      set.add(nid);
    }
  }
  return set;
}

function createIncident(
  state: SimState,
  type: IncidentType,
  pos: Vec2,
  consistIds: string[],
  title: string,
  detail: string,
  recoveryFee: number
): IncidentRecord {
  const rec: IncidentRecord = {
    id: allocId(state, 'inc'),
    timeSec: state.simTimeSec,
    type,
    pos: { x: pos.x, y: pos.y },
    consistIds: [...consistIds],
    title,
    detail,
    recoveryFee,
    resolved: false,
  };
  state.incidents.unshift(rec);
  state.totalFines += recoveryFee;
  const controlled = type === 'derailer' && consistIds.every((id) =>
    state.consists.some((c) => c.id === id && !consistHasLocomotive(c)));
  postLedger(state, controlled ? 'derailerRecoveryCost' : 'recoveryCost',
    -Math.min(recoveryFee, Math.max(0, state.funds)), title);
  for (const cid of consistIds) {
    const c = state.consists.find((x) => x.id === cid);
    if (c) {
      c.speed = 0;
      if (c.kick) clearKick(state, c);
      c.derailed = true;
      c.aiState = 'derailed';
      c.waitReason = title;
      c.incidentId = rec.id;
      c.pendingCut = undefined;
      c.manualThrottle = undefined;
      c.activeRoute = null;
      cancelRoutesForConsist(state, c.id);
    }
  }
  addLog(state, 'error', `【事故】${title}：${detail}`);
  return rec;
}

/**
 * Throws a switch to its opposite position.
 * - Stage 1 (Track Circuit): blocked when occupied by a consist.
 * - Stage 0 (Manual): 2.5s delay; throwing under a consist triggers split_switch derailment!
 */
export function commandThrowSwitch(state: SimState, nodeId: string): boolean {
  const sw = state.switches[nodeId];
  const node = state.map.nodes.find((n) => n.id === nodeId);
  if (!sw || !node) return false;

  const geos = computeAllGeometries(state);
  const occupyingConsists = state.consists.filter(
    (c) => !c.dispatched && geos[c.id]?.occupiedNodeIds.includes(nodeId)
  );

  if (isSwitchLockedByRoute(state, nodeId)) {
    addLog(
      state,
      'warn',
      `联锁拒绝扳动道岔 ${node.name ?? node.id}：该道岔已被锁闭进路占用！`
    );
    return false;
  }

  const count = nodeRoutes(node).length;
  if (state.interlockingMode !== 'stage0_manual' || count > 2 ||
      (node.assemblyKind && node.assemblyKind !== 'simple_turnout')) {
    const compiled = getCompiledEdges(state.map);
    const fouledInfo = getFouledNodeMap(state, geos, compiled).get(nodeId);
    const fouledNames = (fouledInfo?.foulingConsistIds ?? [])
      .map((cid) => state.consists.find((c) => c.id === cid)?.name ?? cid);
    if (occupyingConsists.length > 0 || fouledNames.length > 0) {
      const names =
        occupyingConsists.length > 0
          ? occupyingConsists.map((c) => c.name).join('、')
          : fouledNames.join('、');
      addLog(
        state,
        'warn',
        occupyingConsists.length > 0
          ? `联锁拒绝扳动道岔 ${node.name ?? node.id}：当前被 ${names} 压占锁闭！`
          : `联锁拒绝扳动道岔 ${node.name ?? node.id}：警冲标内被 ${names} 侵限占用！`
      );
      return false;
    }
  }
  driveSwitch(sw, count, (targetIndex(sw) + 1) % count);
  const remaining = (1 - sw.progress) * sw.throwDurationSec;
  addLog(state, 'info', `扳动 ${node.name ?? node.id} → ${routeBadge(node, sw)}（${remaining.toFixed(1)}s）`);

  if (occupyingConsists.length > 0) {
    createIncident(
      state,
      'split_switch',
      node.pos,
      occupyingConsists.map((c) => c.id),
      `道岔压车误扳脱轨 (${node.name ?? node.id})`,
      `无联锁模式下在 ${occupyingConsists.map((c) => c.name).join('、')} 压占时强行扳动道岔！`,
      12000
    );
  }
  return true;
}

export function commandToggleDerailer(state: SimState, id: string): boolean {
  const def = facilityIndex(state.map).derailers.find((d) => d.id === id);
  const device = state.derailers[id];
  if (!def || !device) return false;
  if (state.interlockingMode !== 'stage0_manual' || device.lockedBy) {
    addLog(state, 'warn', '脱轨器由联锁控制，请排列进路。');
    return false;
  }
  if (Object.values(computeAllGeometries(state)).some((g) => coversDerailer(g, def))) {
    addLog(state, 'warn', '脱轨器被车辆占压，禁止扳动。');
    return false;
  }
  device.position = device.position === 'engaged' ? 'retracted' : 'engaged';
  addLog(state, 'info', `${def.name ?? id} · ${device.position === 'engaged' ? '上轨防护' : '撤除放行'}`);
  return true;
}

export function commandToggleSignal(state: SimState, signalId: string): boolean {
  const sigDef = state.map.signals.find((s) => s.id === signalId);
  const sigState = state.signals[signalId];
  if (!sigDef || !sigState) return false;

  const geos = computeAllGeometries(state);

  if (sigDef.kind === 'shunt' || isAutomaticBlock(sigDef)) {
    const opening = !(sigState.commandedOpen ?? sigState.aspect !== 'red');
    sigState.aspect = opening ? (sigDef.kind === 'shunt' ? 'white' : 'green') : 'red';
    sigState.commandedOpen = opening;
    syncAllSignalAspects(state, geos);
  } else if (state.interlockingMode === 'stage2_interlocking') {
    if (sigState.aspect !== 'red') {
      sigState.aspect = 'red';
      sigState.commandedOpen = false;
      syncAllSignalAspects(state, geos);
    } else {
      const hasGoverningRoute = state.lockedRoutes.some((r) => {
        if (!r.signalOpened) return false;
        return routeSignalIds(r).includes(signalId);
      });
      if (!hasGoverningRoute) {
        addLog(
          state,
          'warn',
          `微机联锁阶段禁止无进路手动开放主信号 ${sigDef.name}，请先排列锁闭进路`
        );
        return false;
      }
      sigState.commandedOpen = true;
      sigState.aspect = 'green';
      const info = getSignalAspect(state, signalId, geos);
      sigState.aspect = info.aspect;
      syncAllSignalAspects(state, geos);
    }
  } else {
    const isCurrentlyOpen =
      state.interlockingMode === 'stage1_track_circuit'
        ? (sigState.commandedOpen ?? sigState.aspect !== 'red')
        : sigState.aspect !== 'red';
    if (isCurrentlyOpen) {
      sigState.aspect = 'red';
      sigState.commandedOpen = false;
    } else {
      sigState.commandedOpen = true;
      sigState.aspect = 'green';
      const info = getSignalAspect(state, signalId, geos);
      sigState.aspect = info.aspect;
    }
    syncAllSignalAspects(state, geos);
  }
  const vis = resolveSignalVisual({
    region: state.map.signalSystem ?? 'CN',
    role: resolveSignalRole(state.map, sigDef),
    aspect: sigState.aspect,
    divergingSpeedKmh: sigState.divergingSpeedKmh,
    interlockingStage: getInterlockingStageNumber(state.interlockingMode),
  });
  addLog(state, 'info', `信号机 ${sigDef.name} → ${vis.officialCode} · ${vis.aspectSummary}`);
  return true;
}

export function commandResetAllSignalsRed(state: SimState): void {
  for (const sig of Object.values(state.signals)) {
    sig.aspect = 'red';
    sig.commandedOpen = false;
  }
  addLog(state, 'warn', '所有信号机已紧急关闭为红灯。');
}

export function enqueueTask(
  state: SimState,
  consistId: string,
  taskInput:
    | Omit<Extract<ShuntTask, { type: 'move' }>, 'id'>
    | Omit<Extract<ShuntTask, { type: 'couple' }>, 'id'>
    | Omit<Extract<ShuntTask, { type: 'push_uncouple' }>, 'id'>
    | Omit<Extract<ShuntTask, { type: 'dispatch' }>, 'id'>
): ShuntTask | null {
  const consist = state.consists.find((c) => c.id === consistId && !c.dispatched);
  if (!consist) return null;
  if (consist.kick || (taskInput.type === 'couple' && state.consists.some((c) => c.kick &&
      (c.id === taskInput.targetConsistId || c.kick.contactId === taskInput.targetConsistId)))) {
    addLog(state, 'warn', '车组正在执行溜放，请等待停稳。');
    return null;
  }
  if (!consistHasLocomotive(consist)) {
    addLog(state, 'warn', `${consist.name} 无动力机车，无法接受调车指令。`);
    return null;
  }
  if (taskInput.type === 'couple' &&
      state.consists.some((c) => c.id === taskInput.targetConsistId && c.externalMission?.platformStop)) {
    addLog(state, 'warn', '站停客车按运行图作业，禁止调机连挂。');
    return null;
  }
  if ((taskInput.type === 'move' || taskInput.type === 'push_uncouple') &&
      isPassengerPlatform(buildMapLookups(state.map).edgeMap.get(taskInput.targetEdgeId)) &&
      !consist.externalMission?.platformStop) {
    addLog(state, 'warn', '客运站台禁止调车驻停或甩车，请选用其他到发线。');
    return null;
  }
  const task: ShuntTask = { ...taskInput, id: allocId(state, 'task') } as ShuntTask;
  consist.tasks.push(task);
  addLog(state, 'info', `向 ${consist.name} 派发指令：${task.label}`);

  // If idle, plan immediately so the UI shows the planned route ribbon right away
  if (!consist.derailed && !consist.pendingCut && consist.activeRoute === null && consist.tasks[0].id === task.id) {
    planNextTaskForConsist(state, consist);
    if (consist.activeRoute && canAutomate(state, consist) && !consist.externalMission) {
      const geos = computeAllGeometries(state);
      syncRailOccupancy(state, geos);
      admitRailIntent(state, consist, geos[consist.id]);
    }
  }
  return task;
}

export function ensureConsistRoutePlanned(
  state: SimState,
  consistId: string
): boolean {
  const consist = state.consists.find((c) => c.id === consistId && !c.dispatched);
  if (!consist) return false;
  if (consist.activeRoute) return true;
  if (consist.tasks.length === 0) return false;
  return planNextTaskForConsist(state, consist, true);
}

export function cancelTasks(state: SimState, consistId: string): void {
  const consist = state.consists.find((c) => c.id === consistId);
  if (!consist || (consist.kick && consist.kick.phase !== 'pushing')) return;
  if (consist.kick) clearKick(state, consist);
  consist.tasks = [];
  consist.activeRoute = null;
  consist.pendingCut = undefined;
  if (consist.manualThrottle !== undefined) consist.manualThrottle = 0;
  consist.waitReason = undefined;
  consist.arsBlockReason = undefined;
  consist.arsConflict = undefined;
  cancelRoutesForConsist(state, consist.id);
  if (!consist.derailed) {
    consist.aiState = 'idle';
  }
  addLog(state, 'info', `已清空 ${consist.name} 的调车任务队列。`);
}

export function emergencyStopConsist(state: SimState, consistId: string): void {
  const consist = state.consists.find((c) => c.id === consistId);
  if (!consist || (consist.kick && consist.kick.phase !== 'pushing')) return;
  if (consist.kick) clearKick(state, consist);
  consist.speed = 0;
  consist.activeRoute = null;
  consist.tasks = [];
  consist.pendingCut = undefined;
  if (consist.manualThrottle !== undefined) consist.manualThrottle = 0;
  consist.waitReason = '紧急停车';
  consist.arsBlockReason = undefined;
  consist.arsConflict = undefined;
  cancelRoutesForConsist(state, consist.id);
  if (!consist.derailed) {
    consist.aiState = 'idle';
  }
  addLog(state, 'warn', `对 ${consist.name} 执行紧急停车！`);
}

/**
 * Resolves an incident via paid wreck crane, restoring involved consists to operational state
 * and nudging colliding consists slightly apart along clear track when needed.
 */
export function commandWreckCrane(state: SimState, incidentId: string): boolean {
  const inc = state.incidents.find((i) => i.id === incidentId && !i.resolved);
  if (!inc) return false;

  const compiled = getCompiledEdges(state.map);
  inc.resolved = true;

  const involved = inc.consistIds
    .map((id) => state.consists.find((c) => c.id === id))
    .filter((c): c is Consist => Boolean(c));

  for (const c of involved) {
    c.derailed = false;
    if (!consistHasLocomotive(c)) {
      c.securementState = 'chocked';
      c.airUntilSec = undefined;
    }
    c.incidentId = undefined;
    c.speed = 0;
    c.aiState = 'idle';
    c.waitReason = undefined;
    c.activeRoute = null;
  }

  // Separate two consists involved in collision/sideswipe slightly along their own edges
  if (involved.length >= 2 && (inc.type === 'collision' || inc.type === 'sideswipe')) {
    const a = involved[0];
    const b = involved[1];
    const geoA = evaluateConsistGeometry(a, compiled);
    const geoB = evaluateConsistGeometry(b, compiled);
    const centerA = geoA.vehiclePoses[Math.floor(geoA.vehiclePoses.length / 2)];
    const centerB = geoB.vehiclePoses[Math.floor(geoB.vehiclePoses.length / 2)];

    if (centerA && centerB) {
      const nudgeConsistAway = (cons: Consist, awayFrom: Vec2, distM: number) => {
        const comp = compiled[cons.chain[0].edgeId];
        const pose = sampleEdge(comp, cons.headS);
        const stepPlus = sampleEdge(comp, Math.min(comp.length, cons.headS + 1));
        const dNow = Math.hypot(pose.x - awayFrom.x, pose.y - awayFrom.y);
        const dPlus = Math.hypot(stepPlus.x - awayFrom.x, stepPlus.y - awayFrom.y);
        const moveSign = dPlus >= dNow ? 1 : -1;
        const delta = moveSign * distM;
        const nextHeadS = Math.max(
          Math.min(comp.length - 1, computeConsistLength(cons.vehicles) + 1),
          Math.min(comp.length - 1, cons.headS + delta)
        );
        if (cons.chain.length === 1) {
          cons.headS = Math.max(0.5, Math.min(comp.length - 0.5, nextHeadS));
        } else {
          // Safe fallback: gently shift headS inside chain[0]
          cons.headS = Math.max(
            0.5,
            Math.min(comp.length - 0.5, cons.headS + moveSign * Math.min(distM, 4))
          );
        }
      };
      nudgeConsistAway(a, centerB, 5.0);
      nudgeConsistAway(b, centerA, 5.0);
    }
  }

  addLog(
    state,
    'info',
    `救援吊车已完成清场：${inc.title}（已计入救援费 ¥${inc.recoveryFee.toLocaleString()}）`
  );
  return true;
}

function collectObstacleSpans(
  state: SimState,
  excludeConsistIds: Set<string>,
  geos?: Record<string, ConsistGeometrySnapshot>
): EdgeSpan[] {
  const g = geos ?? computeAllGeometries(state);
  const out: EdgeSpan[] = [];
  for (const c of state.consists) {
    if (c.dispatched || excludeConsistIds.has(c.id)) continue;
    const snap = g[c.id];
    if (!snap) continue;
    for (const sp of snap.occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin > 0.05) {
        out.push(sp);
      }
    }
  }
  return out;
}

function planNextTaskForConsist(
  state: SimState,
  consist: Consist,
  allowFallback: boolean = true
): boolean {
  if (consist.tasks.length === 0) {
    consist.activeRoute = null;
    consist.aiState = 'idle';
    consist.waitReason = undefined;
    return false;
  }

  const compiled = getCompiledEdges(state.map);
  const task = consist.tasks[0];
  const exclude = new Set<string>([consist.id]);
  if (task.type === 'couple') exclude.add(task.targetConsistId);
  const obstacles = collectObstacleSpans(state, exclude);

  // A pickup leg cannot reverse where the interlocking forbids a stop.
  // Apply the existing switchback permission to this query only.
  let pickupTracks = compiled;
  if (task.type === 'couple' && consist.externalMission?.kind === 'outbound_pickup' &&
      state.interlockingMode === 'stage2_interlocking') {
    pickupTracks = { ...compiled };
    for (const corridor of getCorridorTopology(state.map, compiled).corridors) {
      if (corridor.kind !== 'single_track_bottleneck' || corridor.isPortalConnected) continue;
      for (const id of corridor.edgeIds) {
        const track = compiled[id];
        pickupTracks[id] = { ...track, edge: { ...track.edge, allowSwitchback: false } };
      }
    }
  }

  const requireBerth = canAutomate(state, consist);
  const tryPlan = (obs?: EdgeSpan[]): PlannedRoute | null => {
    switch (task.type) {
      case 'move':
        return planMoveRoute(state.map, compiled, consist, task.targetEdgeId, task.targetS, 'move',
          consist.externalMission?.platformStop ? undefined : obs, requireBerth);
      case 'push_uncouple':
        return planMoveRoute(
          state.map,
          compiled,
          consist,
          task.targetEdgeId,
          task.targetS,
          'push_uncouple',
          obs,
          requireBerth
        );
      case 'couple': {
        const target = state.consists.find(
          (c) => c.id === task.targetConsistId && !c.dispatched && c.id !== consist.id
        );
        if (!target) return null;
        return planCoupleRoute(
          state.map,
          pickupTracks,
          consist,
          target,
          task.preferredEnd ?? 'auto',
          obs,
          requireBerth
        );
      }
      case 'dispatch':
        return planDispatchRoute(state.map, compiled, consist, task.portalNodeId,
          consist.externalMission?.kind === 'through_pass' ? undefined : obs, requireBerth);
    }
  };

  if (task.type === 'couple') {
    const exists = state.consists.some(
      (c) => c.id === task.targetConsistId && !c.dispatched && c.id !== consist.id
    );
    if (!exists) {
      addLog(state, 'warn', `${consist.name} 连挂目标已不存在，跳过任务。`);
      consist.tasks.shift();
      consist.activeRoute = null;
      return false;
    }
  }

  let route = tryPlan(obstacles);
  const usedBypass = route !== null;
  if (!route && allowFallback) {
    // Fallback to topology-only plan so driver still approaches and stops via lookout if blocked
    route = tryPlan(undefined);
  }

  if (!route) {
    if (!allowFallback) return false;
    const noRoom = (task.type === 'move' || task.type === 'push_uncouple') && task.targetS === undefined &&
      spottingStops(state.map, consist, task.targetEdgeId)?.length === 0;
    addLog(state, 'warn', noRoom
      ? `${consist.name} 在目标装卸线无法安全对位，请分批取送或调整挂车端。`
      : `${consist.name} 无法为「${task.label}」规划合法调车进路（可能牵出线长度不足以完成折返换向）。`);
    consist.tasks.shift();
    consist.activeRoute = null;
    consist.aiState = 'idle';
    consist.waitReason = '无可行路径';
    return false;
  }

  if (task.type === 'couple' && consist.externalMission?.kind === 'outbound_pickup') {
    const target = state.consists.find((c) => c.id === task.targetConsistId)!;
    task.pickupEnd = plannedPickupEnd(state, target, route);
    task.waitingForBypass = !usedBypass;
  }
  consist.activeRoute = route;
  consist.waitReason = undefined;
  consist.obstacleWaitSec = 0;
  if (!allowFallback && usedBypass) {
    addLog(state, 'info', `${consist.name} 检测到前方占线，已自动绕行重算进路。`);
  } else if (route.switchbackCount > 0) {
    addLog(
      state,
      'info',
      `${consist.name} 已规划进路（含 ${route.switchbackCount} 次牵出折返换向）。`
    );
  }
  return true;
}

function plannedPickupEnd(state: SimState, target: Consist, route: PlannedRoute): PickupEnd {
  const leg = route.legs[route.legs.length - 1];
  const last = leg.steps[leg.steps.length - 1];
  const { east } = pickupEnds(target, getCompiledEdges(state.map), state.map.signalSystem);
  return last.edgeId === east.endpoint.edgeId && last.dir === -east.endpoint.dir ? 'east' : 'west';
}

function waitForPickupBuffer(state: SimState, loco: Consist, side: PickupEnd, reason: string): void {
  const mission = loco.externalMission!;
  loco.speed = 0;
  loco.aiState = 'waiting_obstacle';
  loco.waitReason = '待垫隔离车';
  loco.activeRoute = null;
  loco.tasks = [];
  mission.awaitingHazmatFix = true;
  const target = state.consists.find((c) => c.id === mission.targetConsistId);
  const ends = target && pickupEnds(target, getCompiledEdges(state.map), state.map.signalSystem, loco.vehicles);
  // If both ends were blocked, adding a buffer at either end can release auto.
  mission.blockedPickupEnd = ends && !ends.east.valid && !ends.west.valid ? undefined : side;
  mission.hazmatBlockedReason = reason;
  const contract = state.contracts.find((c) => c.id === mission.contractId);
  if (contract) contract.hazmatWarning = reason;
  cancelRoutesForConsist(state, loco.id);
  addLog(state, 'warn', `${loco.name} 待垫隔离车，未挂钩。 ${reason}`);
}

interface SpeedConstraint {
  dist: number;
  margin: number;
  limitMps: number;
  source: SpeedLimitSource;
  sourceLabel: string;
}

interface LookaheadResult {
  distToStop: number;
  blocker: 'goal' | 'signal' | 'switch' | 'obstacle' | 'couple_target' | 'pickup_buffer';
  blockedEnd?: PickupEnd;
  reason?: string;
  blockingConsistId?: string;
  followingEmergency: boolean;
  envelopeSpeedMps: number;
  envelopeSource: SpeedLimitSource | null;
  envelopeSourceLabel: string | null;
  nearestMainSignalAhead?: {
    id: string;
    stepIndex: number;
    dist: number;
    aspect: SignalAspect;
    divergingSpeedKmh?: number;
  };
}

function setCabSignal(consist: Consist, aspect?: SignalAspect): void {
  const restricted = aspect === 'yellow' || aspect === 'yellow_green' || aspect === 'yellow_diverging';
  consist.activeSignalAspect = restricted ? aspect : undefined;
  consist.activeSignalLimitMps = restricted ? getSignalSpeedLimitMs(aspect) : undefined;
}

function advanceDivergingHold(consist: Consist, signedDistance: number): void {
  const hold = consist.divergingHold;
  if (!hold) return;
  const progress = signedDistance * hold.direction;
  hold.remainingM -= progress;
  hold.returnM += progress;
  if (hold.remainingM <= 0 || hold.returnM < 0) {
    consist.divergingHold = undefined;
    setCabSignal(consist, hold.remainingM <= 0 ? hold.nextAspect : undefined);
  }
}

function passSignal(
  state: SimState,
  consist: Consist,
  leg: RouteLeg,
  signal: NonNullable<LookaheadResult['nearestMainSignalAhead']>,
  overshootM: number,
  compiled: Record<string, CompiledEdge>,
  lookups: ReturnType<typeof buildMapLookups>
): void {
  const { aspect, id } = signal;
  if (aspect === 'red' || aspect === 'white') return;
  if (aspect !== 'yellow_diverging') {
    if (consist.divergingHold) {
      consist.divergingHold.nextAspect = aspect === 'green' ? undefined : aspect;
    } else {
      setCabSignal(consist, aspect);
    }
    return;
  }

  // Measure from the passed mast through the last diverging turnout it protects.
  // The exit-side fouling post includes the crossing nose and adjacent clearances.
  const mast = lookups.signalMap.get(id)!;
  const topo = getFoulingTopology(state.map, compiled);
  let distance = 0;
  let clearance = 0;
  for (let i = signal.stepIndex; i < leg.steps.length - 1; i++) {
    const step = leg.steps[i];
    const next = leg.steps[i + 1];
    const comp = compiled[step.edgeId];
    const first = i === signal.stepIndex;
    const start = first ? mast.s : step.dir === 1 ? 0 : comp.length;
    const signals = lookups.signalsByEdgeDir.get(`${step.edgeId}|${step.dir}`) ?? [];
    if (signals.some((s) => s.kind === 'main' && s.id !== id && (s.s - start) * step.dir >= 0)) break;
    distance += step.dir === 1 ? comp.length - start : start;
    const node = lookups.nodeMap.get(getExitNodeId(comp.edge, step.dir));
    if (node && transitionRoute(node, step.edgeId, next.edgeId)?.kind === 'diverging') {
      const exitZone = getNodeEntryFoulingDistance(topo, next.edgeId, node.id);
      clearance = Math.max(clearance, distance + Math.max(SWITCH_STANDOFF_M, exitZone + FOULING_OCCUPANCY_PAD_M));
    }
  }
  const previousHoldLimit = consist.divergingHold ? consist.activeSignalLimitMps : undefined;
  const remainingM = clearance + computeConsistLength(consist.vehicles) - overshootM;
  consist.divergingHold = {
    direction: leg.directionMode === 'forward' ? 1 : -1,
    remainingM: Math.max(consist.divergingHold?.remainingM ?? 0, remainingM),
    returnM: overshootM,
  };
  consist.activeSignalAspect = aspect;
  consist.activeSignalLimitMps = Math.min(
    previousHoldLimit ?? Infinity,
    getSignalSpeedLimitMs(aspect, signal.divergingSpeedKmh)
  );
}

function lookaheadAlongLeg(
  state: SimState,
  consist: Consist,
  leg: RouteLeg,
  geo: ConsistGeometrySnapshot,
  compiled: Record<string, CompiledEdge>,
  lookups: ReturnType<typeof buildMapLookups>,
  allGeos?: Record<string, ConsistGeometrySnapshot>,
  serviceDecelMps2?: number
): LookaheadResult {
  const isForward = leg.directionMode === 'forward';
  const leadEdgeId = isForward ? consist.chain[0].edgeId : geo.tailEdgeId;
  const leadDir: 1 | -1 = isForward
    ? consist.chain[0].dir
    : geo.tailDir === 1
      ? -1
      : 1;
  const leadS = isForward ? consist.headS : geo.tailS;

  const leadVehicle = isForward
    ? consist.vehicles[0]
    : consist.vehicles[consist.vehicles.length - 1];
  const isPulling = Boolean(leadVehicle?.isLocomotive);

  const phys = computeConsistPhysics(consist.vehicles, state);
  const serviceDecel = serviceDecelMps2 ?? phys.serviceDecelMps2;
  const curSpeed = Math.abs(consist.speed);
  const currentStoppingDist = (curSpeed * curSpeed) / (2 * Math.max(0.35, serviceDecel));
  const scanDist = Math.max(380, currentStoppingDist * 1.9 + 80);
  const sightDist = isPulling
    ? Math.max(PULL_LOOKOUT_SIGHT_M, currentStoppingDist * 1.45 + 45)
    : PUSH_LOOKOUT_SIGHT_M;
  const obsStandoff = isPulling ? PULL_OBSTACLE_STANDOFF_M : PUSH_OBSTACLE_STANDOFF_M;
  const activeTask = consist.tasks[0];
  const isFinalLeg =
    consist.activeRoute !== null &&
    consist.activeRoute.currentLegIndex === consist.activeRoute.legs.length - 1;
  const exemptTargetId =
    activeTask?.type === 'couple' && isFinalLeg
      ? activeTask.targetConsistId
      : null;

  const stepIdx = Math.max(
    0,
    leg.steps.findIndex((st) => st.edgeId === leadEdgeId && st.dir === leadDir)
  );

  const foulingTopo = getFoulingTopology(state.map, compiled);
  const fouledMap = allGeos ? getFouledNodeMap(state, allGeos, compiled) : null;

  /**
   * Computes the safe stopping margin before `targetNodeId` at the exit of `leg.steps[stepIndex]`,
   * cascading backward onto upstream edges whenever the immediate approach edge is shorter than
   * the required fouling-point standoff (short-throat protection).
   */
  const computeNodeStopMargin = (stepIndex: number, targetNodeId: string): number => {
    const st = leg.steps[stepIndex];
    const fInfo = getNodeEntryFoulingInfo(foulingTopo, st.edgeId, targetNodeId);
    const fDist = fInfo?.foulingDistance ?? 0;
    let margin =
      fDist > 0
        ? Math.max(SWITCH_STANDOFF_M, fDist + FOULING_STOP_BUFFER_M)
        : SWITCH_STANDOFF_M;

    // Cascade backward if this edge is too short or fully fouled
    let curIdx = stepIndex;
    let curEdgeLen = compiled[st.edgeId]?.length ?? 0;
    let curFullyFouled = Boolean(fInfo?.fullyFouled);
    let accumBack = 0;

    while (curIdx > 0 && (curFullyFouled || curEdgeLen <= margin - accumBack)) {
      const prevStep = leg.steps[curIdx - 1];
      const prevComp = compiled[prevStep.edgeId];
      if (!prevComp) break;
      const upstreamNodeId = getExitNodeId(prevComp.edge, prevStep.dir);
      const upInfo = getNodeEntryFoulingInfo(foulingTopo, prevStep.edgeId, upstreamNodeId);
      const upDist = upInfo?.foulingDistance ?? 0;
      const upMargin =
        upDist > 0
          ? Math.max(SWITCH_STANDOFF_M, upDist + FOULING_STOP_BUFFER_M)
          : SWITCH_STANDOFF_M;

      accumBack += curEdgeLen;
      margin = Math.max(margin, accumBack + upMargin);
      curIdx -= 1;
      curEdgeLen = prevComp.length;
      curFullyFouled = Boolean(upInfo?.fullyFouled);
    }
    return margin;
  };

  let accumDist = 0;
  let nearestGoalDist = Infinity;
  let nearestMainSignalAhead: LookaheadResult['nearestMainSignalAhead'];
  const speedConstraints: SpeedConstraint[] = [];
  let nearestBlocker: {
    distToStop: number;
    blocker: LookaheadResult['blocker'];
    reason?: string;
    blockingConsistId?: string;
  } = {
    distToStop: Infinity,
    blocker: 'goal',
  };
  let followingLimit = Infinity;
  let followingEmergency = false;

  for (let i = stepIdx; i < leg.steps.length; i++) {
    if (accumDist > scanDist) break;
    const st = leg.steps[i];
    const comp = compiled[st.edgeId];
    if (!comp) break;

    const startS = i === stepIdx ? leadS : st.dir === 1 ? 0 : comp.length;
    const endS =
      st.edgeId === leg.stopEdgeId && i === leg.steps.length - 1
        ? leg.stopS
        : st.dir === 1
          ? comp.length
          : 0;
    const stepSegLen = Math.max(0, (endS - startS) * st.dir);
    const stepExitNodeId = getExitNodeId(comp.edge, st.dir);
    const pbs = consist.pbs;
    if (pbs?.stage === 'waiting' && pbs.holdHere) {
      nearestBlocker = { blocker: 'signal', distToStop: 0, reason: consist.arsBlockReason };
    } else if (pbs?.stage === 'waiting' && pbs.stopEdgeId === st.edgeId && pbs.stopS !== undefined) {
      const stop = Math.max(0, accumDist + (pbs.stopS - startS) * st.dir);
      if (stop < nearestBlocker.distToStop) {
        nearestBlocker = { blocker: 'signal', distToStop: stop, reason: consist.arsBlockReason };
      }
    }

    const devices = facilityIndex(state.map);
    for (const d of devices.byEdge.get(st.edgeId) ?? []) {
      const distance = (d.s - startS) * st.dir;
      if (distance < 0 || distance > stepSegLen) continue;
      const runtime = state.derailers[d.id];
      if (runtime.position === 'retracted' && (!runtime.trainId || runtime.trainId === consist.id)) continue;
      const stop = Math.max(0, accumDist + distance - SIGNAL_STANDOFF_M);
      if (stop < nearestBlocker.distToStop) {
        nearestBlocker = { blocker: 'signal', distToStop: stop, reason: `等待脱轨器 ${d.name ?? d.id} 撤除` };
      }
    }
    if (i > stepIdx && devices.groups.has(st.edgeId) &&
        groupEntryBlocked(state, consist, st.edgeId, allGeos)) {
      const stop = Math.max(0, accumDist - SWITCH_STANDOFF_M);
      if (stop < nearestBlocker.distToStop) {
        nearestBlocker = { blocker: 'switch', distToStop: stop, reason: '等待套线共享限界出清' };
      }
    }

    // Upcoming edge base speed & curve radius speed limit
    if (i > stepIdx) {
      if (consist.controlMode !== 'external_ai' && isDeadEndTrack(state.map, st.edgeId)) {
        speedConstraints.push({
          dist: accumDist, margin: 4, limitMps: 35 / 3.6,
          source: 'op_mode', sourceLabel: '尽头线调车',
        });
      }
      speedConstraints.push({
        dist: accumDist,
        margin: 4.0,
        limitMps: getEdgeBaseSpeedLimitMps(comp.edge),
        source: 'track',
        sourceLabel: getTrackTypeLimitLabel(comp.edge.trackType),
      });
      const curveLimit = getEdgeCurveSpeedLimitMps(comp);
      if (Number.isFinite(curveLimit)) {
        speedConstraints.push({
          dist: accumDist,
          margin: 4.0,
          limitMps: curveLimit,
          source: 'curve',
          sourceLabel: '弯道限速',
        });
      }
    }

    // 0. Driver forward lookout: scan other consists occupying this step within sight distance
    if (allGeos && accumDist <= sightDist) {
      const maxScan = Math.min(stepSegLen + 2.0, sightDist - accumDist);
      for (const other of state.consists) {
        if (other.dispatched || other.id === consist.id || other.id === exemptTargetId) {
          continue;
        }
        const og = allGeos[other.id];
        if (!og) continue;
        for (const sp of og.occupiedEdgeSpans) {
          if (sp.edgeId !== st.edgeId) continue;
          const spanMin = sp.sMin;
          const spanMax = sp.sMax;
          const nearS = st.dir === 1 ? spanMin : spanMax;
          const farS = st.dir === 1 ? spanMax : spanMin;
          const dNear = (nearS - startS) * st.dir;
          const dFar = (farS - startS) * st.dir;
          if (dFar >= -0.5 && dNear <= maxScan) {
            const rawDist = Math.max(0, accumDist + Math.max(0, dNear));
            const stopDist = Math.max(0, rawDist - obsStandoff);
            if (stopDist < nearestBlocker.distToStop) {
              const bSeg = other.chain.find((ce) => ce.edgeId === st.edgeId);
              const otherMovingSameDir =
                Boolean(bSeg) &&
                Math.abs(other.speed) > 0.2 &&
                (other.speed >= 0 ? bSeg!.dir : -bSeg!.dir) === st.dir;
              if (otherMovingSameDir) {
                // Close the gap at the relative speed. Keep fixed obstacles and red
                // signals in the separate absolute stopping-distance calculation.
                const leadSpeed = Math.abs(other.speed);
                const deltaV = Math.max(0, curSpeed - leadSpeed);
                const closingDistance = deltaV * deltaV / (2 * serviceDecel);
                const margin = Math.max(0, stopDist - deltaV * MAX_SUBSTEP_SEC);
                followingEmergency ||= deltaV > 0 && closingDistance > margin;
                // Preserve room to brake if the leader also begins slowing.
                const brakingCap = Math.sqrt(leadSpeed ** 2 + 2 * serviceDecel * 0.85 * margin);
                followingLimit = Math.min(followingLimit, brakingCap);
                continue;
              }
              nearestBlocker = {
                distToStop: stopDist,
                blocker: 'obstacle',
                reason: `前方占线 · 瞭望停车（${other.name}）`,
                blockingConsistId: other.id,
              };
            }
          }
        }
      }
    }

    // 1. Check ALL same-direction signals along this segment using live 4-aspect evaluation
    const segSigs =
      lookups.signalsByEdgeDir.get(`${st.edgeId}|${st.dir}`) ?? [];

    for (const sigDef of segSigs) {
      const deltaFromStart = (sigDef.s - startS) * st.dir;
      const segLen = (endS - startS) * st.dir;
      // A signal just replaced behind the leading end no longer governs the train.
      if (deltaFromStart < -SIGNAL_EPSILON_M || deltaFromStart > segLen + 0.5) continue;

      const rawDist = accumDist + deltaFromStart;
      // In Stage 2, syncAllSignalAspects keeps state.signals[id].aspect synchronized every substep
      const stored = state.signals[sigDef.id];
      const info = state.interlockingMode !== 'stage2_interlocking' ||
          (stored?.aspect === 'yellow_diverging' && !stored.divergingSpeedKmh)
        ? getSignalAspect(state, sigDef.id, allGeos) : undefined;
      const aspect = info?.aspect ?? stored?.aspect ?? 'red';
      const divergingSpeedKmh = info?.speedLimitKmh ?? stored?.divergingSpeedKmh;

      if (sigDef.kind === 'main' && !nearestMainSignalAhead) {
        nearestMainSignalAhead = {
          id: sigDef.id,
          stepIndex: i,
          dist: rawDist,
          aspect,
          divergingSpeedKmh,
        };
      }

      if (aspect === 'red') {
        let stopDist = rawDist - SIGNAL_STANDOFF_M;
        if (
          i < leg.steps.length - 1 &&
          getNodeEntryFoulingDistance(foulingTopo, st.edgeId, stepExitNodeId) > 0
        ) {
          const foulingStop =
            accumDist + stepSegLen - computeNodeStopMargin(i, stepExitNodeId);
          stopDist = Math.min(stopDist, foulingStop);
        }
        if (stopDist < nearestBlocker.distToStop) {
          nearestBlocker = {
            distToStop: Math.max(0, stopDist),
            blocker: 'signal',
            reason: `等待信号 ${sigDef.name} 开放`,
          };
        }
      } else if (
        aspect === 'yellow_diverging' ||
        aspect === 'yellow' ||
        aspect === 'yellow_green'
      ) {
        speedConstraints.push({
          dist: Math.max(0, rawDist),
          margin: SIGNAL_STANDOFF_M,
          limitMps: getSignalSpeedLimitMs(aspect, divergingSpeedKmh),
          source: 'signal',
          sourceLabel: getSignalAspectShortLabel(aspect),
        });
      }
    }

    // 2. If this is the final step, record goal distance
    if (i === leg.steps.length - 1) {
      nearestGoalDist = accumDist + stepSegLen;
      break;
    }

    // 3. Otherwise check the switch/crossing at exit node leading to leg.steps[i + 1]
    const exitDist = accumDist + stepSegLen;
    const exitNode = lookups.nodeMap.get(stepExitNodeId);
    const nextStep = leg.steps[i + 1];

    if (exitNode && exitNode.kind === 'switch' && nextStep) {
      const swState = state.switches[exitNode.id];
      const reqPos = requiredSwitchPositionForTransition(
        exitNode,
        st.edgeId,
        nextStep.edgeId
      );
      const route = transitionRoute(exitNode, st.edgeId, nextStep.edgeId);
      if (route?.kind === 'diverging') {
        speedConstraints.push({
          dist: exitDist,
          margin: 5.0,
          limitMps: route.maxSpeedKmh! / 3.6,
          source: 'switch_diverging',
          sourceLabel: '侧股道岔',
        });
      }
      if (!route || !swState || swState.moving || activeIndex(swState) !== route.index) {
        const stopMargin = computeNodeStopMargin(i, exitNode.id);
        const stopDist = exitDist - stopMargin;
        if (stopDist < nearestBlocker.distToStop) {
          const dirLabel = reqPos ? `第 ${positionIndex(reqPos) + 1} 路` : '合法端口';
          nearestBlocker = {
            distToStop: Math.max(0, stopDist),
            blocker: 'switch',
            reason: swState?.moving
              ? `等待道岔 ${exitNode.name ?? exitNode.id} 扳动到位`
              : `等待道岔 ${exitNode.name ?? exitNode.id} 开通${dirLabel}`,
          };
        }
      }
    }

    // 3b. Driver lookout: stop strictly outside the fouling point if another consist fouls the ahead switch/crossing
    if (
      fouledMap &&
      exitNode &&
      (exitNode.kind === 'switch' || exitNode.kind === 'crossing') &&
      nextStep &&
      exitDist <= sightDist + FOULING_MAX_SCAN_M
    ) {
      const fInfo = fouledMap.get(exitNode.id);
      if (fInfo) {
        for (const otherId of fInfo.foulingConsistIds) {
          if (otherId === consist.id) continue;
          const otherEdges = fInfo.consistEdges[otherId] ?? [];
          if (
            exemptTargetId &&
            otherId === exemptTargetId &&
            nextStep.edgeId === leg.stopEdgeId &&
            otherEdges.length > 0 &&
            otherEdges.every((eid) => eid === nextStep.edgeId)
          ) {
            continue;
          }
          const stopMargin = computeNodeStopMargin(i, exitNode.id);
          const stopDist = Math.max(0, exitDist - stopMargin);
          if (stopDist <= sightDist && stopDist < nearestBlocker.distToStop) {
            const otherName =
              state.consists.find((c) => c.id === otherId)?.name ?? otherId;
            nearestBlocker = {
              distToStop: stopDist,
              blocker: 'obstacle',
              reason: `前方${exitNode.kind === 'crossing' ? '交叉' : '道岔'} ${exitNode.name ?? exitNode.id} 警冲标侵限（${otherName}）`,
              blockingConsistId: otherId,
            };
          }
        }
      }
    }

    accumDist = exitDist;
  }

  let winnerDist = nearestBlocker.distToStop;
  let winnerBlocker = nearestBlocker.blocker;
  let winnerReason = nearestBlocker.reason;
  let winnerBlockingId = nearestBlocker.blockingConsistId;

  let blockedEnd: PickupEnd | undefined;
  if (activeTask?.type === 'couple' && isFinalLeg &&
      consist.externalMission?.kind === 'outbound_pickup' && Number.isFinite(nearestGoalDist)) {
    const target = state.consists.find((c) => c.id === activeTask.targetConsistId && !c.dispatched);
    if (target) {
      const side = activeTask.pickupEnd ?? plannedPickupEnd(state, target, consist.activeRoute!);
      const check = pickupEnds(target, compiled, state.map.signalSystem, consist.vehicles)[side];
      const end = check.endpoint;
      const finalDir = leg.steps[leg.steps.length - 1].dir;
      if (end.edgeId === leg.stopEdgeId && end.dir === -finalDir) {
        nearestGoalDist = Math.max(0, nearestGoalDist + (end.s - leg.stopS) * finalDir);
      }
      // Enter the final check at coupling speed, with enough room to stop
      // on service brakes if the player changes the leading car at 15 m.
      speedConstraints.push({
        dist: nearestGoalDist, margin: PICKUP_CHECK_M, limitMps: AUTOMATIC_APPROACH,
        source: 'coupling', sourceLabel: '提货连挂接近',
      });
      const stopDist = Math.max(0, nearestGoalDist - PICKUP_STANDOFF_M);
      const space = couplingClearance(state.map, end, computeConsistLength(consist.vehicles));
      if (!space.valid && stopDist <= winnerDist) {
        winnerBlocker = 'obstacle';
        winnerDist = stopDist;
        winnerReason = space.reason;
      } else if (!check.valid && stopDist <= winnerDist) {
        blockedEnd = side;
        winnerBlocker = 'pickup_buffer';
        winnerDist = stopDist;
        winnerBlockingId = target.id;
        winnerReason = check.reason;
      }
    }
  }

  if (activeTask?.type === 'couple' && isFinalLeg && consist.controlMode !== 'external_ai') {
    const cut = state.consists.find((c) => c.id === activeTask.targetConsistId);
    if (cut?.securementState === 'unsecured' && !cut.derailed) {
      const endpoints = getConsistEndpoints(cut, compiled);
      const dir = leg.steps.at(-1)!.dir;
      const target = [endpoints.aEnd, endpoints.bEnd].find((p) =>
        p.edgeId === leg.stopEdgeId && p.dir === -dir);
      if (target) nearestGoalDist = Math.max(0, nearestGoalDist + (target.s - leg.stopS) * dir);
    }
  }
  if (nearestGoalDist < winnerDist) {
    const task = consist.tasks[0];
    winnerDist = nearestGoalDist;
    winnerBlocker =
      task?.type === 'couple' && isFinalLeg ? 'couple_target' : 'goal';
    winnerReason = undefined;
    winnerBlockingId = undefined;
  }

  // The change of mode may be inside the braking horizon even when the
  // destination is on an edge beyond the normal lookahead scan.
  if (resolveOperationalSpeedLimit(state, consist, leg, geo, compiled).mode === 'transfer_run') {
    speedConstraints.push({
      dist: computeLegRemainingDistM(leg, leadEdgeId, leadS, compiled) - TRANSFER_THRESHOLD_M,
      margin: 0,
      limitMps: 35 / 3.6,
      source: 'op_mode',
      sourceLabel: '牵引调车',
    });
  }

  // Evaluate continuous kinematic braking envelope over all upcoming speed limits & hard stop
  const aDesign = serviceDecel * 0.85;
  let envelopeSpeedMps = followingLimit;
  let envelopeSource: SpeedLimitSource | null = null;
  let envelopeSourceLabel: string | null = null;

  for (const c of speedConstraints) {
    const d = Math.max(0, c.dist - c.margin);
    const vSafe =
      d <= 0.1
        ? c.limitMps
        : Math.sqrt(c.limitMps * c.limitMps + 2 * aDesign * d);
    if (vSafe < envelopeSpeedMps) {
      envelopeSpeedMps = vSafe;
      envelopeSource = c.source;
      envelopeSourceLabel = c.sourceLabel;
    }
  }

  const exemptPortalGoalBrake =
    activeTask?.type === 'dispatch' && isFinalLeg && winnerBlocker === 'goal';
  if (!exemptPortalGoalBrake && Number.isFinite(winnerDist)) {
    const stopSpeed =
      winnerDist <= 0.15 ? 0 : Math.sqrt(2 * aDesign * Math.max(0, winnerDist));
    if (stopSpeed < envelopeSpeedMps) {
      envelopeSpeedMps = stopSpeed;
      envelopeSource =
        winnerBlocker === 'signal'
          ? 'signal'
          : winnerBlocker === 'couple_target'
            ? 'coupling'
            : null;
      envelopeSourceLabel =
        winnerBlocker === 'signal'
          ? '前方红灯'
          : winnerBlocker === 'couple_target'
            ? '连挂接近'
            : null;
    }
  }

  return {
    distToStop: winnerDist,
    blockedEnd,
    blocker: winnerBlocker,
    reason: winnerReason,
    blockingConsistId: winnerBlockingId,
    followingEmergency,
    envelopeSpeedMps,
    envelopeSource,
    envelopeSourceLabel,
    nearestMainSignalAhead,
  };
}

function groupEntryBlocked(
  state: SimState, consist: Consist, edgeId: string, geos?: Record<string, ConsistGeometrySnapshot>
): boolean {
  if (!facilityIndex(state.map).groups.has(edgeId)) return false;
  const manual = state.lockedRoutes.find((r) => !r.consistId && r.signalOpened &&
    r.edgeIds.includes(edgeId) && r.sectionStates?.[edgeId] !== 'cleared');
  return clearanceBlocked(state, edgeId, consist.id, manual?.id, geos);
}

/**
 * Advances a consist along its track chain by signed distance `ds` meters.
 * ds > 0 moves A-end forward; ds < 0 moves B-end forward.
 * Checks live switch alignment (triggering split_switch derailment if wrong!),
 * buffer stops, and portal dispatch.
 */
function advanceConsistAlongTrack(
  state: SimState,
  consist: Consist,
  ds: number,
  compiled: Record<string, CompiledEdge>,
  lookups: ReturnType<typeof buildMapLookups>
): { moved: number; event?: 'buffer_strike' | 'derailer' | 'split_switch' | 'dispatched' } {
  if (Math.abs(ds) < 1e-7) return { moved: 0 };

  const totalLen = computeConsistLength(consist.vehicles);
  const devices = facilityIndex(state.map);
  // Sweep the leading coupler over every traversed edge, including short edges
  // that a high-speed train might enter and leave during the same substep.
  function strike(comp: CompiledEdge, start: number, dir: 1 | -1, travel: number) {
    let first: { distance: number; s: number; name: string } | undefined;
    for (const d of devices.byEdge.get(comp.edge.id) ?? []) {
      if (state.derailers[d.id].position !== 'engaged') continue;
      const distance = (d.s - start) * dir;
      if (distance >= 0 && distance <= travel && (!first || distance < first.distance)) {
        first = { distance, s: d.s, name: d.name ?? d.id };
      }
    }
    if (first) {
      const rolling = !consistHasLocomotive(consist);
      createIncident(state, 'derailer', sampleEdge(comp, first.s), [consist.id],
        rolling ? '脱轨器防溜拦截受控脱轨' : '脱轨器防护脱轨', `${consist.name} 越过上轨脱轨器 ${first.name}，已在支线截停。`, rolling ? 2400 : 6000);
    }
    return first;
  }

  if (ds > 0) {
    let rem = ds;
    let moved = 0;

    while (rem > 1e-6) {
      const seg = consist.chain[0];
      const comp = compiled[seg.edgeId];
      const stop = devices.stops.get(getExitNodeId(comp.edge, seg.dir));
      const avail = Math.max(0, (seg.dir === 1 ? comp.length - consist.headS : consist.headS) - (stop?.setbackM ?? 0));
      const hit = strike(comp, consist.headS, seg.dir, Math.min(rem, avail));
      if (hit) {
        consist.headS = hit.s;
        trimTrailingChain(consist, totalLen, compiled);
        return { moved: moved + hit.distance, event: 'derailer' };
      }

      if (rem < avail || (!stop && rem === avail)) {
        consist.headS += seg.dir * rem;
        moved += rem;
        rem = 0;
        break;
      }

      // Move up to exit node
      consist.headS += seg.dir * avail;
      moved += avail;
      rem -= avail;

      const exitNodeId = getExitNodeId(comp.edge, seg.dir);
      const exitNode = lookups.nodeMap.get(exitNodeId);
      if (!exitNode) break;

      if (exitNode.kind === 'buffer') {
        if (Math.abs(consist.speed) > (stop?.impactToleranceMps ?? 0.9)) {
          createIncident(
            state,
            'buffer_strike',
            sampleEdge(comp, consist.headS),
            [consist.id],
            `冲撞车挡 (${exitNode.name ?? exitNode.id})`,
            `${consist.name} 以 ${(Math.abs(consist.speed) * 3.6).toFixed(1)} km/h 撞击车挡！`,
            5000
          );
          trimTrailingChain(consist, totalLen, compiled);
          return { moved, event: 'buffer_strike' };
        }
        consist.speed = 0;
        break;
      }

      if (exitNode.kind === 'portal') {
        if (consist.tasks[0]?.type === 'dispatch' && consist.tasks[0].portalNodeId === exitNode.id) {
          consist.portalExit = {
            portalNodeId: exitNode.id,
            edgeId: seg.edgeId,
            outwardDir: seg.dir,
            overshootM: Math.max(0, rem),
          };
          consist.aiState = 'moving';
          consist.waitReason = undefined;
          return { moved };
        }
        consist.speed = 0;
        break;
      }

      // Switch or junction transition
      let nextEdgeId: string | null = null;
      if (exitNode.kind === 'switch') {
        const check = resolveSwitchTraversal(
          exitNode,
          seg.edgeId,
          state.switches[exitNode.id]
        );
        if (!check.ok) {
          createIncident(
            state,
            'split_switch',
            exitNode.pos,
            [consist.id],
            `挤岔脱轨 (${exitNode.name ?? exitNode.id})`,
            `${consist.name}：${check.detail}`,
            10000
          );
          trimTrailingChain(consist, totalLen, compiled);
          return { moved, event: 'split_switch' };
        }
        nextEdgeId = check.nextEdgeId;
      } else if (exitNode.kind === 'crossing') {
        nextEdgeId = resolveCrossingNextEdge(exitNode, seg.edgeId);
      } else {
        const connected = lookups.nodeEdges.get(exitNode.id) ?? [];
        nextEdgeId = connected.find((e) => e.id !== seg.edgeId)?.id ?? null;
      }

      if (!nextEdgeId || groupEntryBlocked(state, consist, nextEdgeId)) {
        consist.speed = 0;
        break;
      }
      const nextEdge = lookups.edgeMap.get(nextEdgeId)!;
      const nextDir = getNodeEdgeDir(nextEdge, exitNode.id);
      consist.chain.unshift({ edgeId: nextEdge.id, dir: nextDir });
      consist.headS = nextDir === 1 ? 0 : compiled[nextEdge.id].length;
    }

    trimTrailingChain(consist, totalLen, compiled);
    return { moved };
  }

  // ds < 0 (B-end leading): first extend tail backward, then pull headS backward by exact same distance!
  const targetAbs = -ds;
  let rem = targetAbs;
  let actualMoved = 0;
  let event: 'buffer_strike' | 'derailer' | 'split_switch' | 'dispatched' | undefined;

  const tailPt = walkBackwardAlongChain(
    consist.chain,
    consist.headS,
    totalLen,
    compiled
  );
  let tailEdgeId = tailPt.edgeId;
  let tailTravelDir: 1 | -1 = tailPt.dir === 1 ? -1 : 1; // outward direction from B-end
  let tailS = tailPt.s;

  while (rem > 1e-6) {
    const comp = compiled[tailEdgeId];
    const stop = devices.stops.get(getExitNodeId(comp.edge, tailTravelDir));
    const avail = Math.max(0, (tailTravelDir === 1 ? comp.length - tailS : tailS) - (stop?.setbackM ?? 0));
    const hit = strike(comp, tailS, tailTravelDir, Math.min(rem, avail));
    if (hit) {
      actualMoved += hit.distance;
      event = 'derailer';
      break;
    }

    if (rem < avail || (!stop && rem === avail)) {
      actualMoved += rem;
      rem = 0;
      break;
    }

    actualMoved += avail;
    rem -= avail;

    const exitNodeId = getExitNodeId(comp.edge, tailTravelDir);
    const exitNode = lookups.nodeMap.get(exitNodeId);
    if (!exitNode) break;

    if (exitNode.kind === 'buffer') {
      if (Math.abs(consist.speed) > (stop?.impactToleranceMps ?? 0.9)) {
        createIncident(
          state,
          'buffer_strike',
          sampleEdge(comp, tailS + tailTravelDir * avail),
          [consist.id],
          `冲撞车挡 (${exitNode.name ?? exitNode.id})`,
          `${consist.name} 倒车以 ${(Math.abs(consist.speed) * 3.6).toFixed(1)} km/h 撞击车挡！`,
          5000
        );
        event = 'buffer_strike';
      } else {
        consist.speed = 0;
      }
      break;
    }

    if (exitNode.kind === 'portal') {
      if (consist.tasks[0]?.type === 'dispatch' && consist.tasks[0].portalNodeId === exitNode.id) {
        consist.portalExit = {
          portalNodeId: exitNode.id,
          edgeId: tailEdgeId,
          outwardDir: tailTravelDir,
          overshootM: Math.max(0, rem),
        };
        consist.aiState = 'moving';
        consist.waitReason = undefined;
        return { moved: -actualMoved };
      }
      consist.speed = 0;
      break;
    }

    let nextEdgeId: string | null = null;
    if (exitNode.kind === 'switch') {
      const check = resolveSwitchTraversal(
        exitNode,
        tailEdgeId,
        state.switches[exitNode.id]
      );
      if (!check.ok) {
        createIncident(
          state,
          'split_switch',
          exitNode.pos,
          [consist.id],
          `挤岔脱轨 (${exitNode.name ?? exitNode.id})`,
          `${consist.name} 倒车：${check.detail}`,
          10000
        );
        event = 'split_switch';
        break;
      }
      nextEdgeId = check.nextEdgeId;
    } else if (exitNode.kind === 'crossing') {
      nextEdgeId = resolveCrossingNextEdge(exitNode, tailEdgeId);
    } else {
      const connected = lookups.nodeEdges.get(exitNode.id) ?? [];
      nextEdgeId = connected.find((e) => e.id !== tailEdgeId)?.id ?? null;
    }

    if (!nextEdgeId || groupEntryBlocked(state, consist, nextEdgeId)) {
      consist.speed = 0;
      break;
    }

    const nextEdge = lookups.edgeMap.get(nextEdgeId)!;
    const nextTravelDir = getNodeEdgeDir(nextEdge, exitNode.id);
    // B->A direction along this newly appended tail edge is opposite to backward travel direction
    const nextBtoADir: 1 | -1 = nextTravelDir === 1 ? -1 : 1;
    consist.chain.push({ edgeId: nextEdge.id, dir: nextBtoADir });
    tailEdgeId = nextEdge.id;
    tailTravelDir = nextTravelDir;
    tailS = nextTravelDir === 1 ? 0 : compiled[nextEdge.id].length;
  }

  // Pull A-end backward by exact actualMoved
  let pullRem = actualMoved;
  while (pullRem > 1e-6 && consist.chain.length > 0) {
    const seg = consist.chain[0];
    const comp = compiled[seg.edgeId];
    const avail = seg.dir === 1 ? consist.headS : comp.length - consist.headS;

    if (pullRem <= avail || consist.chain.length === 1) {
      consist.headS = Math.max(
        0,
        Math.min(comp.length, consist.headS - seg.dir * pullRem)
      );
      break;
    }

    pullRem -= avail;
    consist.chain.shift();
    const newHead = consist.chain[0];
    const newComp = compiled[newHead.edgeId];
    consist.headS = newHead.dir === 1 ? newComp.length : 0;
  }

  trimTrailingChain(consist, totalLen, compiled);
  return { moved: -actualMoved, event };
}

function trimTrailingChain(
  consist: Consist,
  totalLen: number,
  compiled: Record<string, CompiledEdge>
): void {
  const tailPt = walkBackwardAlongChain(
    consist.chain,
    consist.headS,
    totalLen,
    compiled
  );
  if (tailPt.chainIndex + 1 < consist.chain.length) {
    consist.chain.length = tailPt.chainIndex + 1;
  }
}

function markConsistDispatched(
  state: SimState,
  consist: Consist,
  portalLabel: string
): void {
  consist.dispatched = true;
  consist.speed = 0;
  consist.aiState = 'dispatched';
  consist.activeRoute = null;
  consist.tasks = [];
  cancelRoutesForConsist(state, consist.id);
  state.dispatchedCount += 1;
  const freightCount = consist.vehicles.filter((v) => !v.isLocomotive).length;
  addLog(
    state,
    'info',
    `✓ ${consist.name} 已由 ${portalLabel} 安全发往干线（共牵引 ${freightCount} 节货车）！`
  );
  if (consist.controlMode === 'external_ai') {
    handleExternalConsistDispatched(state, consist, timetableHelpers);
  }
}

const timetableHelpers: TimetableSimHelpers = {
  enqueueTask: (state, consistId, taskInput) => enqueueTask(state, consistId, taskInput),
  startFreightCut: (state, c, count) => startCut(state, c, cutIndex(c, count), false),
  uncoupleFreightFromLoco: (state, consist, count) => {
    const beforeIds = new Set(state.consists.map((c) => c.id));
    const ok = performUncouple(state, consist, count);
    if (!ok) return null;
    return state.consists.find((c) => !beforeIds.has(c.id)) ?? null;
  },
  addLog: (state, level, msg) => addLog(state, level, msg),
  settleContract: (state, contractId, formation) =>
    settleContractOnDeparture(state, contractId, (lvl, msg) => addLog(state, lvl, msg), formation),
  refillContracts: (state) => refillAvailableContracts(state),
  planDispatchCheck: (state, consist, portalNodeId) => {
    const compiled = getCompiledEdges(state.map);
    const obstacles = collectObstacleSpans(state, new Set([consist.id]));
    return planDispatchRoute(state.map, compiled, consist, portalNodeId, obstacles) !== null;
  },
  computeInitialEntrySpeed: (state, consist) => {
    const route = consist.activeRoute;
    const leg = route?.legs[route.currentLegIndex];
    if (!route || !leg) return 0;
    const compiled = getCompiledEdges(state.map);
    const lookups = buildMapLookups(state.map);
    const geos = computeAllGeometries(state);
    const geo = geos[consist.id] ?? evaluateConsistGeometry(consist, compiled);
    const phys = computeConsistPhysics(consist.vehicles, state);
    consist.maxSpeedMps = phys.structuralMaxSpeedMps;
    consist.decelMps2 = phys.serviceDecelMps2;
    const tel = getConsistTelemetry(state, consist, geos);
    const look = lookaheadAlongLeg(
      state,
      consist,
      leg,
      geo,
      compiled,
      lookups,
      geos,
      phys.serviceDecelMps2
    );
    const safeBrake =
      look.distToStop <= 0.5
        ? 0
        : Math.sqrt(2 * phys.serviceDecelMps2 * 0.75 * look.distToStop);
    const speedMag = Math.min(tel.limitMps, look.envelopeSpeedMps, safeBrake);
    return (leg.directionMode === 'forward' ? 1 : -1) * speedMag;
  },
};

export function commandRecallBlockedExternalLoco(
  state: SimState,
  consistId: string
): boolean {
  return recallBlockedImpl(state, consistId, timetableHelpers);
}

export function commandGrantExternalClearance(
  state: SimState,
  noticeId: string
): { ok: boolean; reason?: string } {
  return grantExternalTrainClearance(state, noticeId, timetableHelpers);
}

export function commandRerouteExternalTrain(
  state: SimState,
  noticeId: string,
  updates: {
    targetYardEdgeId?: string;
    exitPortalNodeId?: string;
    entryPortalNodeId?: string;
    preferredCoupleEnd?: 'auto' | 'west' | 'east';
  }
): { ok: boolean; reason?: string } {
  return rerouteExternalTrain(state, noticeId, updates, timetableHelpers);
}

/**
 * Uncouples a consist either at an exact coupler index (`splitAfterIndex`, separating
 * `0..splitAfterIndex` and `splitAfterIndex+1..n-1`) or by legacy `count` farthest from the locomotive.
 * ZERO teleportation: both resulting consists keep exact world coordinates along the existing chain.
 */
function performUncouple(
  state: SimState,
  consist: Consist,
  count: number,
  splitAfterIndex?: number,
  instantCutForKick = false
): boolean {
  const compiled = getCompiledEdges(state.map);
  const n = consist.vehicles.length;

  let keepSide: 'A' | 'B';
  let splitIdx: number;

  if (splitAfterIndex !== undefined) {
    if (splitAfterIndex < 0 || splitAfterIndex >= n - 1) {
      addLog(state, 'warn', `${consist.name} 解挂车钩位置无效。`);
      return false;
    }
    const partA = consist.vehicles.slice(0, splitAfterIndex + 1);
    const partB = consist.vehicles.slice(splitAfterIndex + 1);
    const aHasLoco = partA.some((v) => v.isLocomotive);
    const bHasLoco = partB.some((v) => v.isLocomotive);
    if (aHasLoco === bHasLoco) {
      const msg = aHasLoco
        ? '切口两侧均含机车，暂不支持拆解双动力重联。'
        : '切口两侧均无动力机车。';
      addLog(state, 'warn', `${consist.name} 无法解挂：${msg}`);
      return false;
    }
    splitIdx = splitAfterIndex + 1;
    keepSide = aHasLoco ? 'A' : 'B';
  } else {
    if (count <= 0 || count >= n) {
      addLog(state, 'warn', `${consist.name} 解挂节数 ${count} 无效（当前共 ${n} 节）。`);
      return false;
    }
    const locoIndices = consist.vehicles
      .map((v, i) => (v.isLocomotive ? i : -1))
      .filter((i) => i >= 0);
    if (locoIndices.length === 0) return false;
    const avgLocoIdx =
      locoIndices.reduce((a, b) => a + b, 0) / locoIndices.length;
    const locoCloserToA = avgLocoIdx <= (n - 1) / 2;
    keepSide = locoCloserToA ? 'A' : 'B';
    splitIdx = locoCloserToA ? n - count : count;
  }

  if (keepSide === 'A') {
    // Keep [0 .. splitIdx - 1], drop [splitIdx .. n - 1]
    const dropCount = n - splitIdx;
    const offsetToDroppedHead = splitOffset(consist.vehicles, splitIdx);

    const droppedStartPt = walkBackwardAlongChain(
      consist.chain,
      consist.headS,
      offsetToDroppedHead,
      compiled
    );
    const droppedVehicles = consist.vehicles.slice(splitIdx);
    const keptVehicles = consist.vehicles.slice(0, splitIdx);
    const droppedChain = consist.chain
      .slice(droppedStartPt.chainIndex)
      .map((seg) => ({ ...seg }));

    const droppedConsist: Consist = {
      id: allocId(state, 'cut'),
      name: `车组 ${droppedVehicles[0]?.code ?? ''}`.trim(),
      vehicles: droppedVehicles,
      chain: droppedChain,
      headS: droppedStartPt.s,
      speed: instantCutForKick ? consist.speed : 0,
      securementState: instantCutForKick ? 'unsecured' : 'chocked',
      maxSpeedMps: 6,
      accelMps2: 0.9,
      decelMps2: 1.4,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    };

    consist.vehicles = keptVehicles;
    trimTrailingChain(consist, computeConsistLength(keptVehicles), compiled);
    trimTrailingChain(
      droppedConsist,
      computeConsistLength(droppedVehicles),
      compiled
    );
    state.consists.push(droppedConsist);
    if (!instantCutForKick || !consist.kick) cancelRoutesForConsist(state, consist.id);
    addLog(
      state,
      'info',
      `${consist.name} 已在尾端解挂 ${dropCount} 节车厢 → ${droppedConsist.name}`
    );
    return true;
  } else {
    // Keep [splitIdx .. n - 1], drop [0 .. splitIdx - 1] at A-end
    const dropCount = splitIdx;
    const offsetToKeptHead = splitOffset(consist.vehicles, splitIdx);

    const keptStartPt = walkBackwardAlongChain(
      consist.chain,
      consist.headS,
      offsetToKeptHead,
      compiled
    );
    const droppedVehicles = consist.vehicles.slice(0, splitIdx);
    const keptVehicles = consist.vehicles.slice(splitIdx);

    const droppedConsist: Consist = {
      id: allocId(state, 'cut'),
      name: `车组 ${droppedVehicles[0]?.code ?? ''}`.trim(),
      vehicles: droppedVehicles,
      chain: consist.chain.map((seg) => ({ ...seg })),
      headS: consist.headS,
      speed: instantCutForKick ? consist.speed : 0,
      securementState: instantCutForKick ? 'unsecured' : 'chocked',
      maxSpeedMps: 6,
      accelMps2: 0.9,
      decelMps2: 1.4,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
    };

    consist.vehicles = keptVehicles;
    consist.chain = consist.chain
      .slice(keptStartPt.chainIndex)
      .map((seg) => ({ ...seg }));
    consist.headS = keptStartPt.s;
    trimTrailingChain(consist, computeConsistLength(keptVehicles), compiled);
    trimTrailingChain(
      droppedConsist,
      computeConsistLength(droppedVehicles),
      compiled
    );
    state.consists.push(droppedConsist);
    if (!instantCutForKick || !consist.kick) cancelRoutesForConsist(state, consist.id);
    addLog(
      state,
      'info',
      `${consist.name} 已在前端解挂 ${dropCount} 节车厢 → ${droppedConsist.name}`
    );
    return true;
  }
}

/**
 * Uncouples a stationary consist immediately in place at the coupler between
 * `splitAfterIndex` and `splitAfterIndex + 1`.
 */
export function commandUncoupleInPlace(
  state: SimState,
  consistId: string,
  splitAfterIndex: number,
  instantCutForKick = false
): { ok: boolean; reason?: string } {
  const consist = state.consists.find((c) => c.id === consistId && !c.dispatched);
  if (!consist) return { ok: false, reason: '车组不存在' };
  if (consist.derailed) return { ok: false, reason: '车组已脱轨，请先呼叫救援吊车' };
  if (consist.kick && !instantCutForKick) return { ok: false, reason: '请使用溜放提钩指令' };
  if (!instantCutForKick && Math.abs(consist.speed) > 0.05) {
    return { ok: false, reason: '请先停稳车组后再原地解挂' };
  }
  const n = consist.vehicles.length;
  if (splitAfterIndex < 0 || splitAfterIndex >= n - 1) {
    return { ok: false, reason: '无效的车钩切口' };
  }
  const aHasLoco = consist.vehicles.slice(0, splitAfterIndex + 1).some((v) => v.isLocomotive);
  const bHasLoco = consist.vehicles.slice(splitAfterIndex + 1).some((v) => v.isLocomotive);
  if (aHasLoco === bHasLoco) {
    return {
      ok: false,
      reason: aHasLoco ? '切口两侧均含机车' : '切口两侧均无动力机车',
    };
  }
  const ok = performUncouple(state, consist, 0, splitAfterIndex, instantCutForKick);
  return ok ? { ok: true } : { ok: false, reason: '解挂失败' };
}

function cutIndex(c: Consist, count: number) {
  return c.vehicles[0]?.isLocomotive ? c.vehicles.length - count - 1 : count - 1;
}

function startCut(state: SimState, c: Consist, index: number, airOnly: boolean) {
  if (isPreparing(c) || c.derailed || c.dispatched || Math.abs(c.speed) > 0.05 || c.activeRoute ||
      !Number.isInteger(index) || index < 0 || index >= c.vehicles.length - 1) return false;
  const left = c.vehicles.slice(0, index + 1).some((v) => v.isLocomotive);
  if (left === c.vehicles.slice(index + 1).some((v) => v.isLocomotive)) return false;
  cancelRoutesForConsist(state, c.id);
  c.speed = 0;
  if (c.manualThrottle !== undefined) c.manualThrottle = 0;
  c.pendingCut = { index, left: c.vehicles[index].id, right: c.vehicles[index + 1].id,
    finish: state.simTimeSec + CUT_SEC, airOnly };
  c.waitReason = '关塞门 · 摘钩';
  return true;
}

export function requestUncouple(state: SimState, id: string, index: number, airOnly = false) {
  const c = state.consists.find((item) => item.id === id);
  if (!c || c.controlMode === 'external_ai' || !startCut(state, c, index, airOnly)) {
    return { ok: false, reason: '请停稳并完成试风，确认切口仅一侧有动力。' };
  }
  return { ok: true };
}

function stepCut(state: SimState, c: Consist) {
  const cut = c.pendingCut!;
  if (Math.abs(c.speed) > 0.05 || c.vehicles[cut.index]?.id !== cut.left ||
      c.vehicles[cut.index + 1]?.id !== cut.right) {
    c.pendingCut = undefined;
    c.waitReason = '编组或停车状态改变，摘钩已取消';
    addLog(state, 'warn', c.name + ' · ' + c.waitReason);
    return;
  }
  c.speed = 0;
  if (state.simTimeSec + 1e-8 < cut.finish) return;
  c.pendingCut = undefined;
  const result = commandUncoupleInPlace(state, c.id, cut.index);
  if (!result.ok) {
    c.waitReason = result.reason ?? '摘钩未完成';
    addLog(state, 'warn', c.name + ' · ' + c.waitReason);
    return;
  }
  const detached = state.consists.at(-1)!;
  if (cut.airOnly) {
    detached.securementState = 'air_holding';
    detached.airUntilSec = state.simTimeSec + AIR_HOLD_SEC;
  }
  const m = c.externalMission;
  if (m?.kind === 'inbound_dropoff' && m.contractId) {
    const order = state.contracts.find((o) => o.id === m.contractId);
    if (order) {
      order.status = order.flow === 'transit_reblock' ? 'ready_for_pickup' : 'in_progress';
      if (order.flow === 'transit_reblock') order.loadingProgress = 1;
      order.vehicleIds = detached.vehicles.map((v) => v.id);
    }
  }
  c.waitReason = undefined;
}

function flipConsistInPlace(
  consist: Consist,
  compiled: Record<string, CompiledEdge>
): void {
  const geo = evaluateConsistGeometry(consist, compiled);
  consist.vehicles.reverse();
  for (const v of consist.vehicles) {
    v.flipped = !v.flipped;
  }
  const newChain = consist.chain
    .slice(0, geo.tailChainIndex + 1)
    .reverse()
    .map((seg) => ({
      edgeId: seg.edgeId,
      dir: (seg.dir === 1 ? -1 : 1) as 1 | -1,
    }));
  consist.chain = newChain;
  consist.headS = geo.tailS;
  consist.speed = -consist.speed;
}

/**
 * Merges `target` consist cleanly onto `actor` consist without teleportation.
 * Keeps `actor`'s ID, name, and remaining task queue.
 */
function contactEnds(state: SimState, actor: Consist, target: Consist) {
  const compiled = getCompiledEdges(state.map);
  const epA = getConsistEndpoints(actor, compiled);
  const epT = getConsistEndpoints(target, compiled);

  const pairs = [
    { kind: 'AA' as const, d: Math.hypot(epA.aEnd.pos.x - epT.aEnd.pos.x, epA.aEnd.pos.y - epT.aEnd.pos.y) },
    { kind: 'AB' as const, d: Math.hypot(epA.aEnd.pos.x - epT.bEnd.pos.x, epA.aEnd.pos.y - epT.bEnd.pos.y) },
    { kind: 'BA' as const, d: Math.hypot(epA.bEnd.pos.x - epT.aEnd.pos.x, epA.bEnd.pos.y - epT.aEnd.pos.y) },
    { kind: 'BB' as const, d: Math.hypot(epA.bEnd.pos.x - epT.bEnd.pos.x, epA.bEnd.pos.y - epT.bEnd.pos.y) },
  ];
  pairs.sort((x, y) => x.d - y.d);
  const best = pairs[0];
  const actorEnd = best.kind[0] === 'A' ? epA.aEnd : epA.bEnd;
  const cutEnd = best.kind[1] === 'A' ? epT.aEnd : epT.bEnd;
  const heading = (end: typeof actorEnd) => sampleEdge(compiled[end.edgeId], end.s).angle + (end.dir < 0 ? Math.PI : 0);
  const aligned = Math.cos(heading(actorEnd) - heading(cutEnd)) < -Math.cos(Math.PI / 12);
  const touched = actorEnd.edgeId === cutEnd.edgeId && actorEnd.dir === -cutEnd.dir &&
    (cutEnd.s - actorEnd.s) * actorEnd.dir <= 0;
  return { best, epT, aligned, touched, actorEnd, deltaV: closureSpeed(actor, target, best.kind) };
}

function performCouple(state: SimState, actor: Consist, target: Consist): boolean {
  const compiled = getCompiledEdges(state.map);
  if (target.derailed || target.kick || target.pendingCut || actor.kick || isPreparing(actor) ||
      state.consists.some((c) => c.kick?.contactId === target.id)) return false;
  const { best, epT, aligned, deltaV } = contactEnds(state, actor, target);
  if (!aligned || deltaV > MAX_COUPLING_SPEED_MPS || best.d > COUPLING_TOUCH_DIST_M) return false;
  const space = couplingClearance(state.map, best.kind[1] === 'A' ? epT.aEnd : epT.bEnd,
    computeConsistLength(actor.vehicles));
  if (!space.valid) {
    actor.speed = 0;
    actor.waitReason = space.reason;
    actor.aiState = 'waiting_obstacle';
    cancelRoutesForConsist(state, actor.id);
    return false;
  }

  // Both the proximity path and the physical contact path enter here.
  // Validate the actual touching ends before reversing or mutating either cut.
  if (actor.controlMode === 'external_ai' && actor.externalMission?.kind === 'outbound_pickup') {
    if (target.vehicles.some((v) => v.isLocomotive) || Math.abs(target.speed) > 0.05) return false;
    const atA = best.kind[1] === 'A';
    const actorCars = best.kind[0] === 'A' ? [...actor.vehicles].reverse() : actor.vehicles;
    const targetCars = atA ? target.vehicles : [...target.vehicles].reverse();
    const check = validateHazmatFormation([...actorCars, ...targetCars], state.map.signalSystem);
    if (!check.valid) {
      const { east } = pickupEnds(target, compiled, state.map.signalSystem);
      waitForPickupBuffer(state, actor, east.atA === atA ? 'east' : 'west', check.reason!);
      return false;
    }
  }

  const damage = chargeImpact(state, actor, target, deltaV);
  if (damage > 0) {
    addLog(state, 'warn', `粗暴连挂 · 闭合速度 ${(deltaV * 3.6).toFixed(1)} km/h · 货损赔付 ¥${damage}`);
  }
  if (best.kind === 'AA') {
    flipConsistInPlace(target, compiled);
    // Now actor.A meets target.B -> target in front, actor behind
    actor.vehicles = [...target.vehicles, ...actor.vehicles];
    actor.chain = stitchChains(target.chain, actor.chain);
    actor.headS = target.headS;
  } else if (best.kind === 'AB') {
    // actor.A meets target.B -> target in front, actor behind
    actor.vehicles = [...target.vehicles, ...actor.vehicles];
    actor.chain = stitchChains(target.chain, actor.chain);
    actor.headS = target.headS;
  } else if (best.kind === 'BA') {
    // actor.B meets target.A -> actor in front, target behind
    actor.vehicles = [...actor.vehicles, ...target.vehicles];
    actor.chain = stitchChains(actor.chain, target.chain);
  } else {
    // BB: flip target so actor.B meets target.A
    flipConsistInPlace(target, compiled);
    actor.vehicles = [...actor.vehicles, ...target.vehicles];
    actor.chain = stitchChains(actor.chain, target.chain);
  }

  trimTrailingChain(actor, computeConsistLength(actor.vehicles), compiled);
  actor.speed = 0;

  connectAir(state, actor, target);

  // Remove target from active consists
  cancelRoutesForConsist(state, actor.id);
  cancelRoutesForConsist(state, target.id);
  state.consists = state.consists.filter((c) => c.id !== target.id);
  addLog(
    state,
    'info',
    `✓ ${actor.name} 已连挂 ${target.name}（现共 ${actor.vehicles.length} 节车辆）。`
  );
  return true;
}

function stitchChains(front: ChainEdge[], back: ChainEdge[]): ChainEdge[] {
  const out = front.map((s) => ({ ...s }));
  for (const seg of back) {
    const last = out[out.length - 1];
    if (last && last.edgeId === seg.edgeId && last.dir === seg.dir) {
      continue;
    }
    out.push({ ...seg });
  }
  return out;
}

// An unbraked cut can be nudged without the couplers latching. Only slow,
// axial end contact qualifies. Side strikes and hard impacts remain accidents.
function nudgeFreeCut(state: SimState, a: Consist, b: Consist, overlap: number) {
  if (a.derailed || b.derailed || a.controlMode === 'external_ai' || b.controlMode === 'external_ai') return false;
  if (a.securementState !== 'unsecured' && b.securementState !== 'unsecured') return false;
  if (!consistHasLocomotive(a) && a.securementState !== 'unsecured' ||
      !consistHasLocomotive(b) && b.securementState !== 'unsecured') return false;
  const hit = contactEnds(state, a, b);
  if (!hit.aligned || !hit.touched || hit.best.d > COUPLING_TOUCH_DIST_M || hit.deltaV > 1.4) return false;
  const m1 = computeConsistPhysics(a.vehicles, state).totalMassTons;
  const m2 = computeConsistPhysics(b.vehicles, state).totalMassTons;
  const impulse = 1.1 * hit.deltaV / (1 / m1 + 1 / m2);
  const da = hit.best.kind[0] === 'A' ? -1 : 1, db = hit.best.kind[1] === 'A' ? -1 : 1;
  a.speed += da * impulse / m1;
  b.speed += db * impulse / m2;
  const cut = a.securementState === 'unsecured' ? a : b;
  advanceConsistAlongTrack(state, cut, (cut === a ? da : db) * (overlap + 0.01),
    getCompiledEdges(state.map), buildMapLookups(state.map));
  if (isRollingAway(cut)) addLog(state, 'warn', '溜逸告警 · ' + cut.name + ' 被顶动');
  return true;
}

function isValidCouplingPair(
  state: SimState,
  cA: Consist,
  idxA: number,
  cB: Consist,
  idxB: number
): { actor: Consist; target: Consist } | null {
  const isEndA = idxA === 0 || idxA === cA.vehicles.length - 1;
  const isEndB = idxB === 0 || idxB === cB.vehicles.length - 1;
  if (!isEndA || !isEndB) return null;

  const contact = contactEnds(state, cA, cB);
  if (!contact.aligned || contact.best.d > COUPLING_TOUCH_DIST_M || contact.deltaV > MAX_COUPLING_SPEED_MPS) return null;
  const taskA = cA.tasks[0];
  if (
    taskA?.type === 'couple' &&
    taskA.targetConsistId === cB.id
  ) {
    return { actor: cA, target: cB };
  }

  const taskB = cB.tasks[0];
  if (
    taskB?.type === 'couple' &&
    taskB.targetConsistId === cA.id
  ) {
    return { actor: cB, target: cA };
  }

  return null;
}

/**
 * Main fixed-timestep simulation step (pure, deterministic).
 */
export function stepSimulation(state: SimState, rawDtSec: number): void {
  if (state.paused) return;
  const totalDt = Math.max(0, Math.min(0.25, rawDtSec)) * state.timeScale;
  if (totalDt <= 0) return;

  let remaining = totalDt;
  while (remaining > 1e-6) {
    const dt = Math.min(MAX_SUBSTEP_SEC, remaining);
    stepSub(state, dt, remaining < totalDt);
    remaining -= dt;
  }
}

function clearKick(state: SimState, c: Consist) {
  for (const v of c.vehicles) if (v.kickVented) delete v.kickVented;
  const id = c.activeRoute?.legs[0]?.stopEdgeId;
  if (id && state.skates && c.kick?.autoSkate) delete state.skates[id];
  c.kick = undefined;
}

export function releaseKick(state: SimState, id: string) {
  const c = state.consists.find((v) => v.id === id);
  const k = c?.kick, leg = c?.activeRoute?.legs[0];
  if (!c || !k || !leg || k.phase !== 'pushing' || c.derailed || c.holdSignal ||
      Math.abs(c.speed) < 0.05 || Math.abs(c.speed) > MAX_KICK_MPS + 1e-6) {
    return { ok: false, reason: '请在溜放进路上以 18 km/h 以内推进' };
  }
  const lock = state.lockedRoutes.find((r) => r.consistId === id);
  if (!lock?.signalOpened || !state.dispatch?.reservations.some((r) => r.agentId === id) || !c.pbs) {
    return { ok: false, reason: '溜放进路尚未锁闭' };
  }
  const preview = kickPreview(state, c);
  if (!preview) return { ok: false, reason: '溜放编组已改变' };
  const { forecast } = preview;
  const group = kickCars(c, k.count)!;
  if (!forecast.reached) return { ok: false, reason: '预测不能安全出清，请调整推进速度或提钩位置' };
  const index = group.forward ? k.count - 1 : c.vehicles.length - k.count - 1;
  const split = commandUncoupleInPlace(state, id, index, true);
  if (!split.ok) return { ok: false, reason: split.reason ?? '提钩失败' };
  const cut = state.consists.at(-1)!;
  if (!group.forward) flipConsistInPlace(cut, getCompiledEdges(state.map));
  transferKick(state, c, cut);
  addLog(state, 'info', cut.name + ' 已排风提钩 · ' + cut.speed.toFixed(2) + ' m/s');
  return { ok: true, reason: '提钩完成，调机制动中' };
}

function stepKick(state: SimState, c: Consist, dt: number, tracks: Record<string, CompiledEdge>,
  lookups: ReturnType<typeof buildMapLookups>) {
  const m = c.kick!, leg = c.activeRoute!.legs[0];
  const move = kickStep(state, c, tracks, leg.stopEdgeId, dt);
  const result = advanceConsistAlongTrack(state, c, move.distance, tracks, lookups);
  if (result.event || c.derailed) return;
  if (move.contact) {
    const target = state.consists.find((v) => v.id === m.contactId && !v.dispatched);
    if (!target || target.derailed || Math.abs(target.speed) > 0.001) {
      createIncident(state, 'collision', sampleEdge(tracks[leg.stopEdgeId], c.headS), [c.id],
        '溜放目标异常', '连挂车组离开指定位置', 6000);
      return;
    }
    const hit = contactEnds(state, c, target);
    if (!hit.aligned || hit.best.d > COUPLING_TOUCH_DIST_M || hit.deltaV > MAX_COUPLING_SPEED_MPS) {
      createIncident(state, 'collision', hit.actorEnd.pos, [c.id, target.id],
        '溜放冲撞脱轨', '相对闭合速度 ' + hit.deltaV.toFixed(2) + ' m/s', 20000);
      return;
    }
    const cost = chargeImpact(state, c, target, hit.deltaV);
    const mass = kickMass(state, target.vehicles);
    if (hit.best.kind[1] === 'A') flipConsistInPlace(target, tracks);
    c.speed = (m.massTons * c.speed + mass * target.speed) / (m.massTons + mass);
    m.massTons += mass;
    c.vehicles = [...target.vehicles, ...c.vehicles];
    c.chain = stitchChains(target.chain, c.chain);
    c.headS = target.headS;
    m.contactId = undefined;
    if (target.securementState !== 'unsecured') m.phase = 'braking';
    state.consists = state.consists.filter((v) => v.id !== target.id);
    addLog(state, cost ? 'warn' : 'info', '溜放连挂 · ' + hit.deltaV.toFixed(2) + ' m/s · 货损 ¥' + cost);
  }
  if (m.phase === 'braking' && state.skates && m.skateS != null) delete state.skates[leg.stopEdgeId];
  if (c.speed <= 1e-7) {
    c.speed = 0;
    c.waitReason = undefined;
    c.securementState = 'chocked';
    c.aiState = 'idle';
    c.tasks = [];
    clearKick(state, c);
    c.activeRoute = null;
    cancelRoutesForConsist(state, c.id);
    addLog(state, 'info', c.name + ' 溜放停稳，已防溜');
  }
}

function stepSub(state: SimState, dt: number, withinFrame: boolean): void {
  // The first substep always samples all signals after external commands.
  // With a fully parked yard and no authorities there are no new inputs
  // to the aspect scan between consecutive substeps of this synchronous call.
  let still = withinFrame && state.interlockingMode === 'stage2_interlocking' &&
    !state.lockedRoutes.length && !state.dispatch?.reservations.length &&
    state.consists.every((c) => !c.dispatched && !c.speed && !c.portalExit && !c.tasks.length &&
      !c.activeRoute && !c.pbs && !c.externalMission && !c.pendingCut && !c.charging && !c.kick &&
      (c.securementState === 'chocked' || consistHasLocomotive(c)));
  state.simTimeSec += dt;
  accrueRent(state, dt);
  const compiled = getCompiledEdges(state.map);
  const lookups = buildMapLookups(state.map);

  // 1. Advance manual switch throws using continuous bladePos (0.0 = straight .. 1.0 = diverging)
  for (const sw of Object.values(state.switches)) {
    if (!sw.moving) continue;
    still = false;
    const node = lookups.nodeMap.get(sw.nodeId)!;
    const count = nodeRoutes(node).length;
    const target = bladeTarget(sw, count);
    const step = dt / Math.max(0.1, sw.throwDurationSec);
    if (count > 2) {
      sw.progress = Math.min(1, sw.progress + step);
      const start = sw.startBladePos ?? sw.bladePos;
      sw.bladePos = start + (target - start) * sw.progress;
    } else {
      const diff = target - sw.bladePos;
      sw.bladePos += Math.sign(diff) * Math.min(step, Math.abs(diff));
      sw.progress = 1 - Math.abs(target - sw.bladePos);
    }
    if (sw.progress >= 1 - 1e-6) {
      sw.bladePos = target;
      sw.moving = false;
      sw.progress = 0;
      sw.position = sw.targetPosition;
      if (count > 2) sw.routeIndex = targetIndex(sw);
      sw.startBladePos = undefined;
      sw.startRouteWeights = undefined;
      addLog(state, 'info', `道岔 ${node.name ?? node.id} 到位 → ${routeBadge(node, sw)}`);
    }
  }

  // 2. Step each active locomotive consist
  const preGeos = computeAllGeometries(state);
  syncDerailers(state, preGeos);
  for (const consist of [...state.consists]) {
    if (consist.dispatched || consist.derailed) continue;
    if (consist.kick && consist.kick.phase !== 'pushing') {
      stepKick(state, consist, dt, compiled, lookups);
      continue;
    }
    if (!consistHasLocomotive(consist)) {
      if (!consist.securementState) hydrateBrakes(consist);
      const wasRolling = isRollingAway(consist);
      const ds = coastCut(state, consist, compiled, dt);
      if (ds) advanceConsistAlongTrack(state, consist, ds, compiled, lookups);
      if (!wasRolling && isRollingAway(consist)) addLog(state, 'warn', '溜逸告警 · ' + consist.name);
      continue;
    }

    if (consist.pendingCut) {
      stepCut(state, consist);
      continue;
    }
    stepCharge(state, consist);
    if (isPreparing(consist) && !consist.manualThrottle && Math.abs(consist.speed) < 0.01) {
      consist.speed = 0;
      consist.aiState = 'idle';
      consist.waitReason = consist.charging ? '接风管 · 充风试风' : '待撤铁鞋';
      continue;
    }

    // If consist nose has crossed its exit portal, keep cruising outward until the REAR BUMPER clears!
    if (consist.portalExit) {
      const pe = consist.portalExit;
      const cruise = getConsistTelemetry(state, consist, preGeos).limitMps;
      const stepSpeed = Math.max(Math.abs(consist.speed), cruise * 0.5, 4.0);
      const effectiveSpeed = Math.min(cruise, stepSpeed);
      consist.speed = (consist.speed >= 0 ? 1 : -1) * effectiveSpeed;
      pe.overshootM += effectiveSpeed * dt;
      advanceDivergingHold(consist, consist.speed * dt);
      consist.aiState = 'moving';
      const totalLen = computeConsistLength(consist.vehicles);
      if (pe.overshootM >= totalLen + 2.0) {
        const done = consist.tasks.shift();
        const label = done?.label ?? pe.portalNodeId;
        consist.portalExit = undefined;
        markConsistDispatched(state, consist, label);
      }
      continue;
    }

    if (!consist.activeRoute && consist.tasks.length > 0) {
      planNextTaskForConsist(state, consist);
    }

    const phys = computeConsistPhysics(consist.vehicles, state);
    consist.maxSpeedMps = phys.structuralMaxSpeedMps;
    consist.decelMps2 = phys.serviceDecelMps2;

    const route = consist.activeRoute;
    if (!route) {
      if (consist.waitReason === '提钩完成 · 常用制动' && Math.abs(consist.speed) <= 0.01) consist.waitReason = undefined;
      // Decelerate to stop if no active task
      if (!consist.divergingHold) setCabSignal(consist);
      if (Math.abs(consist.speed) > 0.01) {
        const sign = Math.sign(consist.speed);
        consist.speed = sign * Math.max(0, Math.abs(consist.speed) - phys.serviceDecelMps2 * dt);
        const result = advanceConsistAlongTrack(state, consist, consist.speed * dt, compiled, lookups);
        advanceDivergingHold(consist, result.moved);
      } else {
        consist.speed = 0;
        consist.aiState = 'idle';
      }
      continue;
    }

    const leg = route.legs[route.currentLegIndex];
    if (!leg) {
      consist.activeRoute = null;
      continue;
    }

    // Reversing pause between switchback legs
    if (consist.reversingTimerSec > 0) {
      consist.speed = 0;
      if (!consist.divergingHold) setCabSignal(consist);
      consist.aiState = 'reversing';
      consist.waitReason = '换向准备中';
      consist.reversingTimerSec -= dt;
      continue;
    }

    const geo = preGeos[consist.id] ?? evaluateConsistGeometry(consist, compiled);
    if (!consist.pbs && !consist.holdSignal && (consist.externalMission || canAutomate(state, consist))) {
      admitRailIntent(state, consist, geo);
    }
    if (consist.externalMission?.platformStop && consist.externalMission.phase === 'departing' &&
        canAutomate(state, consist) && Math.abs(consist.speed) < 0.01 &&
        state.externalTrains.some((n) => n.consistId === consist.id && n.actualDepartureSec == null) &&
        !state.lockedRoutes.some((r) => r.consistId === consist.id && r.signalOpened)) {
      consist.speed = 0;
      consist.aiState = 'waiting_signal';
      consist.waitReason = consist.arsBlockReason ?? '站台候发 · 等待出站进路';
      continue;
    }
    const kicking = consist.kick;
    if (kicking && !state.lockedRoutes.some((r) => r.consistId === consist.id && r.signalOpened)) {
      consist.speed = 0;
      consist.waitReason = '等待溜放进路锁闭';
      continue;
    }
    const look = lookaheadAlongLeg(
      state,
      consist,
      leg,
      geo,
      compiled,
      lookups,
      preGeos,
      phys.serviceDecelMps2
    );

    if (!consist.divergingHold && Math.abs(consist.speed) < 0.05) setCabSignal(consist);

    const isFinalLeg = route.currentLegIndex === route.legs.length - 1;
    const activeTask = consist.tasks[0];
    if (look.blockedEnd && look.distToStop <= 0.15 && Math.abs(consist.speed) <= 0.05) {
      waitForPickupBuffer(state, consist, look.blockedEnd, look.reason!);
      continue;
    }
    if (activeTask?.type === 'couple' && activeTask.waitingForBypass &&
        Math.abs(consist.speed) < 0.05 && state.simTimeSec - (consist.lastRerouteAtSec ?? -99) >= 2) {
      consist.lastRerouteAtSec = state.simTimeSec;
      if (planNextTaskForConsist(state, consist, false)) {
        cancelRoutesForConsist(state, consist.id);
        continue;
      }
    }
    const telemetry = getConsistTelemetry(state, consist, preGeos);
    let instantLimit = telemetry.limitMps;
    const curSpeedMag = Math.abs(consist.speed);

    if (activeTask?.type === 'couple' && isFinalLeg) {
      if (look.distToStop < 18) {
        instantLimit = Math.min(instantLimit, AUTOMATIC_APPROACH);
      } else if (look.distToStop < 40) {
        instantLimit = Math.min(instantLimit, 15 / 3.6); // 15 km/h shunting close approach
      }
    }

    let targetSpeedMag = Math.min(instantLimit, look.envelopeSpeedMps);
    let emergencyObstacleBrake = look.followingEmergency;
    if (look.blocker === 'obstacle' && look.blockingConsistId) {
      const blocker = state.consists.find(
        (c) => c.id === look.blockingConsistId && !c.dispatched
      );
      if (blocker && Math.abs(blocker.speed) > 0.2) {
        // Moving leaders are handled in the relative braking envelope.
        targetSpeedMag = 0;
        emergencyObstacleBrake = true;
      }
    }

    const dirSign = leg.directionMode === 'forward' ? 1 : -1;
    const handle = consist.manualThrottle;
    if (handle !== undefined) targetSpeedMag = Math.min(targetSpeedMag, handle * MAX_KICK_MPS / 100);
    const kickRemaining = kicking ? (kicking.releaseS -
      (dirSign > 0 ? consist.headS : geo.tailS)) * leg.steps[0].dir : Infinity;
    if (kicking) {
      targetSpeedMag = Math.min(targetSpeedMag, kicking.manual ? MAX_KICK_MPS : kicking.launchMps);
      if (kicking.manual) targetSpeedMag = Math.min(targetSpeedMag,
        Math.sqrt(2 * phys.serviceDecelMps2 * 0.8 * Math.max(0, kickRemaining)));
    }
    const drag = dragForce(consist, phys);
    if (isPreparing(consist)) {
      // The operator can force a short movement on the occupied track only.
      // Never let dragging obtain a throat reservation or foul its next switch.
      const forward = dirSign === 1;
      const seg = forward ? consist.chain[0] : { edgeId: geo.tailEdgeId, dir: geo.tailDir };
      const edge = compiled[seg.edgeId];
      const pos = forward ? consist.headS : geo.tailS;
      const dir = forward ? seg.dir : seg.dir === 1 ? -1 : 1;
      const limit = getNodeEntryFoulingDistance(getFoulingTopology(state.map, compiled),
        seg.edgeId, getExitNodeId(edge.edge, dir)) + 2;
      const remaining = (dir === 1 ? edge.length - pos : pos) - limit;
      targetSpeedMag = Math.min(targetSpeedMag, Math.sqrt(2 * phys.serviceDecelMps2 * Math.max(0, remaining)));
      const warning = consist.securementState === 'chocked' ? 'chocks' : 'air';
      if (drag && warning !== consist.dragWarning) {
        addLog(state, 'warn', consist.name + (warning === 'chocks' ?
          ' · 铁鞋未撤 · 强拖擦伤轮对' : ' · 列车管充风试风未完成 · 带闸强拖擦伤轮对'));
        consist.dragWarning = warning;
      }
    } else consist.dragWarning = undefined;
    const targetSpeed = dirSign * targetSpeedMag;

    // Power-limited tractive effort acceleration & mass-dependent braking
    const track = compiled[leg.directionMode === 'forward' ? consist.chain[0].edgeId : geo.tailEdgeId];
    const grade = consistGrade(state, consist, compiled) * dirSign;
    const radius = getEdgeMinCurveRadiusM(track);
    const adhesionKn = 0.9 * phys.totalMassTons - 0.32 * phys.payloadTons;
    const available = Math.min(adhesionKn, phys.maxTractiveEffortKn, 0.85 * phys.totalPowerKw / Math.max(2.5, curSpeedMag));
    const accelRate = Math.min(computeTractionAccelMps2(phys, curSpeedMag, grade, radius),
      handle !== undefined ? Math.max(0, (available * handle / 100 - drag -
        resistanceKn(phys, curSpeedMag, grade, radius)) / phys.totalMassTons) : Infinity);
    consist.accelMps2 = accelRate;

    const diff = targetSpeed - consist.speed;
    const isAccelerating =
      Math.sign(targetSpeed) === Math.sign(consist.speed) &&
      Math.abs(targetSpeed) > curSpeedMag;

    let rate = accelRate;
    if (!isAccelerating && (curSpeedMag >= 0.05 || (handle !== undefined && curSpeedMag > 0))) {
      rate = emergencyObstacleBrake
        ? phys.emergencyDecelMps2
        : phys.serviceDecelMps2;
      rate = Math.max(0.1, rate + grade * 0.00981);
      // Engage 1.35x emergency brake ONLY as lookout anti-collision safety net for hard stops
      if (
        !emergencyObstacleBrake &&
        (look.blocker === 'obstacle' ||
          look.blocker === 'signal' ||
          look.blocker === 'switch') &&
        Number.isFinite(look.distToStop)
      ) {
        const reqDecel =
          (curSpeedMag * curSpeedMag) / (2 * Math.max(0.25, look.distToStop));
        if (reqDecel > phys.serviceDecelMps2) {
          rate = phys.emergencyDecelMps2;
        }
      }
    }

    const maxStep = rate * dt;
    if (Math.abs(diff) <= maxStep) {
      consist.speed = targetSpeed;
    } else {
      consist.speed += Math.sign(diff) * maxStep;
    }

    // AI state reporting
    if (handle === 0 && Math.abs(consist.speed) < 0.01) {
      consist.aiState = 'idle';
      consist.waitReason = '手柄回零 · 制动停车';
    } else if (look.blocker === 'signal' && look.distToStop < 1.2 && Math.abs(consist.speed) < 0.25) {
      consist.aiState = 'waiting_signal';
      consist.waitReason = look.reason;
      consist.routeWaitSec = (consist.routeWaitSec ?? 0) + dt;
    } else if (look.blocker === 'switch' && look.distToStop < 1.2 && Math.abs(consist.speed) < 0.25) {
      consist.aiState = 'waiting_switch';
      consist.waitReason = look.reason;
      consist.routeWaitSec = (consist.routeWaitSec ?? 0) + dt;
    } else if (look.blocker === 'obstacle' && look.distToStop < 1.2 && Math.abs(consist.speed) < 0.25) {
      consist.aiState = 'waiting_obstacle';
      consist.waitReason = look.reason;
      consist.routeWaitSec = (consist.routeWaitSec ?? 0) + dt;
      const blockerObj = look.blockingConsistId
        ? state.consists.find((c) => c.id === look.blockingConsistId && !c.dispatched)
        : undefined;
      if (blockerObj && Math.abs(blockerObj.speed) < 0.15) {
        consist.obstacleWaitSec = (consist.obstacleWaitSec ?? 0) + dt;
        if (
          consist.obstacleWaitSec >= 1.5 &&
          state.simTimeSec - (consist.lastRerouteAtSec ?? -99) >= 3.0
        ) {
          consist.lastRerouteAtSec = state.simTimeSec;
          consist.obstacleWaitSec = 0;
          const rerouted = planNextTaskForConsist(state, consist, false);
          if (rerouted) {
            continue;
          }
        }
      } else {
        consist.obstacleWaitSec = 0;
      }
    } else if (look.blocker === 'couple_target' && look.distToStop < 18) {
      consist.aiState = 'coupling';
      consist.waitReason = '低速连挂接近中';
      consist.obstacleWaitSec = 0;
      consist.routeWaitSec = 0;
    } else {
      consist.aiState = 'moving';
      consist.waitReason = look.reason;
      consist.obstacleWaitSec = 0;
      consist.routeWaitSec = 0;
    }

    // Dynamic passing/receiving bypass reroute for stalled external trains (8s wait, 8s cooldown)
    if (
      consist.controlMode === 'external_ai' && !consist.pbs &&
      (consist.externalMission?.kind === 'through_pass' ||
        (consist.externalMission?.kind === 'inbound_dropoff' &&
          consist.externalMission.phase === 'entering_yard')) &&
      (consist.routeWaitSec ?? 0) >= 8.0 &&
      state.simTimeSec - (consist.lastDynamicRerouteAtSec ?? -99) >= 8.0
    ) {
      consist.lastDynamicRerouteAtSec = state.simTimeSec;
      const bypass = tryDynamicBypassReroute(state, consist, preGeos, {
        force: false,
        cancelLocks: cancelRoutesForConsist,
        logFn: (lvl, msg) => addLog(state, lvl, msg),
      });
      if (bypass.ok) {
        continue;
      }
    }

    accrueTraction(state, consist, phys, curSpeedMag, Math.abs(consist.speed),
      resistanceKn(phys, curSpeedMag, grade, radius) + drag, dt);
    // Move along track (capture approaching main signal so we latch its speed limit upon passing)
    const prevSigAhead = look.nearestMainSignalAhead;
    const stepDs = kicking
      ? dirSign * Math.min(Math.abs(consist.speed) * dt, Math.max(0, kickRemaining))
      : look.blockedEnd
      ? Math.sign(consist.speed) * Math.min(look.distToStop, Math.abs(consist.speed) * dt)
      : consist.speed * dt;
    const res = advanceConsistAlongTrack(
      state,
      consist,
      stepDs,
      compiled,
      lookups
    );
    bookDrag(state, consist, drag, res.moved);
    if (res.event) {
      continue;
    }

    advanceDivergingHold(consist, res.moved);
    if (prevSigAhead && res.moved * dirSign > 0) {
      const overshootM = res.moved * dirSign - prevSigAhead.dist;
      if (overshootM > SIGNAL_EPSILON_M) {
        passSignal(state, consist, leg, prevSigAhead, overshootM, compiled, lookups);
      }
    }

    if (kicking) {
      if (kickRemaining <= Math.abs(res.moved) + 1e-6) {
        if (kicking.manual) {
          consist.speed = 0;
          consist.manualThrottle = 0;
          consist.waitReason = '已到提钩界限，请取消并重新定位';
        } else if (Math.abs(consist.speed) + 0.002 >= kicking.launchMps) {
          const released = releaseKick(state, consist.id);
          if (!released.ok) {
            consist.speed = 0;
            consist.waitReason = released.reason;
          }
        } else {
          consist.speed = 0;
          consist.waitReason = '助跑距离不足，请重新定位';
        }
      }
      continue;
    }
    // Check leg arrival
    const postGeo = evaluateConsistGeometry(consist, compiled);
    const postLook = lookaheadAlongLeg(
      state,
      consist,
      leg,
      postGeo,
      compiled,
      lookups
    );

    if (activeTask?.type === 'couple' && isFinalLeg) {
      const target = state.consists.find(
        (c) => c.id === activeTask.targetConsistId && !c.dispatched
      );
      if (target) {
        const hit = contactEnds(state, consist, target);
        if (hit.aligned && hit.touched && hit.best.d <= COUPLING_TOUCH_DIST_M && hit.deltaV > MAX_COUPLING_SPEED_MPS) {
          createIncident(state, 'collision', hit.actorEnd.pos, [consist.id, target.id],
            '超速连挂碰撞事故', `${consist.name} 与 ${target.name} 闭合速度 ${hit.deltaV.toFixed(2)} m/s`, 20000);
          continue;
        }
        if (hit.aligned && hit.best.d <= COUPLING_TOUCH_DIST_M && hit.deltaV <= MAX_COUPLING_SPEED_MPS) {
          if (!performCouple(state, consist, target)) continue;
          consist.tasks.shift();
          consist.activeRoute = null;
          consist.aiState = 'idle';
          consist.waitReason = undefined;
          continue;
        }
      }
    }

    if (
      postLook.blocker === 'goal' &&
      postLook.distToStop <= 0.45 &&
      Math.abs(consist.speed) <= 0.25
    ) {
      consist.speed = 0;
      if (!consist.divergingHold) setCabSignal(consist);
      if (consist.manualThrottle !== undefined) consist.manualThrottle = 0;
      if (!isFinalLeg) {
        route.currentLegIndex += 1;
        consist.reversingTimerSec = REVERSING_PAUSE_SEC;
        consist.aiState = 'reversing';
        consist.waitReason = '牵出到位，准备换向';
        addLog(
          state,
          'info',
          `${consist.name} 已出清道岔，开始折返换向（${route.currentLegIndex + 1}/${route.legs.length}）。`
        );
      } else {
        // Final leg complete
        const done = consist.tasks.shift();
        consist.activeRoute = null;
        consist.waitReason = undefined;
        consist.aiState = 'idle';
        cancelRoutesForConsist(state, consist.id);

        if (done?.type === 'push_uncouple') {
          const index = done.splitAfterIndex ?? cutIndex(consist, done.uncoupleCount);
          if (!startCut(state, consist, index, false)) addLog(state, 'warn', consist.name + ' 摘钩作业条件不满足');
        } else if (done?.type === 'move') {
          addLog(state, 'info', `${consist.name} 已抵达目标：${done.label}`);
        } else if (done?.type === 'dispatch') {
          markConsistDispatched(state, consist, done.label);
        }
      }
    }
  }

  // 3. SAT OBB collision detection across all non-dispatched vehicles
  const active = state.consists.filter((c) => !c.dispatched);
  const geos = active.map((c) => still ? preGeos[c.id] : evaluateConsistGeometry(c, compiled));

  const coupledPairsToResolve: Array<{ actor: Consist; target: Consist }> = [];

  outer: for (let i = 0; i < active.length; i++) {
    const cA = active[i];
    const gA = geos[i];
    for (let j = i; j < active.length; j++) {
      const cB = active[j];
      const gB = geos[j];

      for (let va = 0; va < cA.vehicles.length; va++) {
        if ((gA.vehicleOutDistM[va] ?? 0) > 1.0) continue; // Outside portal virtual extension
        const startVb = i === j ? va + 2 : 0; // Exempt same consist adjacent cars
        for (let vb = startVb; vb < cB.vehicles.length; vb++) {
          if ((gB.vehicleOutDistM[vb] ?? 0) > 1.0) continue;
          const hit = testOBBOverlap(gA.vehicleOBBs[va], gB.vehicleOBBs[vb]);
          if (!hit.overlapped) continue;

          if (i !== j) {
            const validCouple = isValidCouplingPair(state, cA, va, cB, vb);
            if (validCouple) {
              coupledPairsToResolve.push(validCouple);
              continue;
            }
            if ((va === 0 || va === cA.vehicles.length - 1) &&
                (vb === 0 || vb === cB.vehicles.length - 1) &&
                nudgeFreeCut(state, cA, cB, hit.depth)) continue;
          }

          if (cA.derailed && cB.derailed) continue;

          const angleDiff = Math.abs(
            normalizeAngle(gA.vehiclePoses[va].angle - gB.vehiclePoses[vb].angle)
          );
          const isSideswipe =
            angleDiff > (12 * Math.PI) / 180 && angleDiff < (168 * Math.PI) / 180;
          const incType: IncidentType = isSideswipe ? 'sideswipe' : 'collision';
          const title = isSideswipe
            ? '侧面刮蹭侵限事故'
            : '列车正面/追尾撞车事故';
          const detail = isSideswipe
            ? `${cA.name} (${cA.vehicles[va].code}) 与 ${cB.name} (${cB.vehicles[vb].code}) 发生侧面侵限刮蹭！`
            : `${cA.name} (${cA.vehicles[va].code}) 与 ${cB.name} (${cB.vehicles[vb].code}) 发生碰撞！`;
          createIncident(
            state,
            incType,
            hit.contact,
            i === j ? [cA.id] : [cA.id, cB.id],
            title,
            detail,
            isSideswipe ? 15000 : 20000
          );
          break outer;
        }
      }
    }
  }

  for (const pair of coupledPairsToResolve) {
    if (
      state.consists.includes(pair.actor) &&
      state.consists.includes(pair.target)
    ) {
      if (!performCouple(state, pair.actor, pair.target)) continue;
      pair.actor.tasks.shift();
      pair.actor.activeRoute = null;
      pair.actor.aiState = 'idle';
      pair.actor.waitReason = undefined;
    }
  }

  // 4. Phase 2/2.3 lean delegations: interlocking, industry processing, contracts, timetable & deadlock detector
  const postGeos = still ? preGeos : computeAllGeometries(state);
  stepInterlocking(state, postGeos, (lvl, msg) => addLog(state, lvl, msg), still);
  stepIndustry(state, dt);
  stepContracts(state, dt, postGeos, (lvl, msg) => addLog(state, lvl, msg));
  stepTimetable(state, dt, timetableHelpers);
  stepDeadlockMonitor(state, postGeos);
}

const DEADLOCK_SCAN_INTERVAL_SEC = 1.5;
const DEADLOCK_ALERT_THRESHOLD_SEC = 5.0;
const DEADLOCK_AUTOBREAK_COOLDOWN_SEC = 10.0;

function stepDeadlockMonitor(
  state: SimState,
  geos: Record<string, ConsistGeometrySnapshot>
): void {
  const clock = state.deadlockClock ??= { scan: -999, since: {}, retry: {} };
  const lastScan = clock.scan;
  if (state.simTimeSec >= lastScan && state.simTimeSec - lastScan < DEADLOCK_SCAN_INTERVAL_SEC) {
    return;
  }
  clock.scan = state.simTimeSec;

  const rawCycles = detectDeadlockCycles(state, geos);
  const currentIds = new Set(rawCycles.map((c) => c.id));
  for (const oldId of Object.keys(clock.since)) {
    if (!currentIds.has(oldId)) {
      delete clock.since[oldId];
      delete clock.retry[oldId];
    }
  }

  const persistent: typeof rawCycles = [];
  for (const cyc of rawCycles) {
    const firstSeen = clock.since[cyc.id] ?? state.simTimeSec;
    clock.since[cyc.id] = firstSeen;
    const durationSec = Math.max(0, state.simTimeSec - firstSeen);
    cyc.detectedAtSec = firstSeen;
    cyc.durationSec = durationSec;

    if (durationSec >= DEADLOCK_ALERT_THRESHOLD_SEC) {
      // Attempt automatic cycle breaking via dynamic bypass reroute on external trains
      const lastTry = clock.retry[cyc.id] ?? -999;
      let broken = false;
      if (state.simTimeSec - lastTry >= DEADLOCK_AUTOBREAK_COOLDOWN_SEC) {
        clock.retry[cyc.id] = state.simTimeSec;
        for (const cid of cyc.consistIds) {
          const target = state.consists.find((x) => x.id === cid && !x.dispatched);
          if (!target || target.controlMode !== 'external_ai' || target.pbs) continue;
          const res = tryDynamicBypassReroute(state, target, geos, {
            force: true,
            cancelLocks: cancelRoutesForConsist,
            logFn: (lvl, msg) => addLog(state, lvl, msg),
          });
          if (res.ok) {
            broken = true;
            break;
          }
        }
      }
      if (!broken) {
        persistent.push(cyc);
      }
    }
  }
  state.activeDeadlocks = persistent;
}

export function commandForceRerouteExternalTrain(
  state: SimState,
  consistId: string
): { ok: boolean; reason: string } {
  const consist = state.consists.find(
    (c) => c.id === consistId && !c.dispatched && c.controlMode === 'external_ai'
  );
  if (!consist) return { ok: false, reason: '未找到该外部干线列车' };
  const geos = computeAllGeometries(state);
  const res = tryDynamicBypassReroute(state, consist, geos, {
    force: true,
    cancelLocks: cancelRoutesForConsist,
    logFn: (lvl, msg) => addLog(state, lvl, msg),
  });
  if (!res.ok) {
    addLog(state, 'warn', `${consist.name} 重算避让失败：${res.reason}`);
  }
  return res;
}

export function serializeSimState(state: SimState): string {
  return exportSaveJson(state);
}

export function deserializeSimState(json: string): SimState {
  return importSaveJson(json);
}

// --- Pure headless DevTools helpers (used only by F9 DevToolsDrawer) ---

export function devAddFunds(state: SimState, amount: number): void {
  state.funds = Math.max(0, state.funds + amount);
  addLog(state, 'info', `[DEV] 资金调整 ${amount >= 0 ? '+' : ''}¥${amount.toLocaleString()}`);
}

export function commandToggleHoldSignal(
  state: SimState,
  consistId: string
): boolean {
  const c = state.consists.find((x) => x.id === consistId && !x.dispatched);
  if (!c || c.kick) return false;
  c.holdSignal = !c.holdSignal;
  if (c.holdSignal) {
    cancelRoutesForConsist(state, c.id);
    addLog(state, 'warn', `⛔ 已对 ${c.name} 启用扣车，ARS 将暂停为其开放信号。`);
  } else {
    addLog(state, 'info', `✓ 已解除 ${c.name} 扣车，恢复信号/ARS 自动放行。`);
  }
  return true;
}

export function devUnlockAllTech(state: SimState): void {
  const allIds = [
    'track_circuit',
    'electric_switches',
    'interlocking',
    'ars_auto_routing',
    'p1_crane_1',
    'p1_crane_2',
    'p2_dock_1',
    'p2_dock_2',
    'p3_container',
    'p3_hazmat',
  ] as const;
  state.upgrades.unlocked = [...allIds];
  state.upgrades.electricSwitches = true;
  state.upgrades.arsAutoRouting = true;
  state.upgrades.p1Level = 2;
  state.upgrades.p2Level = 2;
  state.upgrades.p3ContainerUnlocked = true;
  state.upgrades.p3HazmatUnlocked = true;
  state.interlockingMode = 'stage2_interlocking';
  state.arsMainlineEnabled = true;
  state.arsShuntingEnabled = true;
  for (const sw of Object.values(state.switches)) {
    sw.throwDurationSec = 0.4;
  }
  addLog(state, 'info', '[DEV] 已一键解锁全部科技与 CTC/ARS 自动进路系统！');
}

export function devSetInterlockingStage(
  state: SimState,
  mode: SimState['interlockingMode']
): void {
  if (state.consists.some((c) => c.kick)) {
    addLog(state, 'warn', '溜放期间不能切换联锁阶段');
    return;
  }
  const prevMode = state.interlockingMode;
  state.interlockingMode = mode;
  const geos = computeAllGeometries(state);
  if (prevMode !== mode) {
    for (const c of state.consists) forgetPassage(state, c.id);
    state.dispatchTick = undefined;
  }

  if (prevMode === 'stage2_interlocking' && mode !== 'stage2_interlocking') {
    state.lockedRoutes = [];
    for (const sig of Object.values(state.signals)) {
      const def = buildMapLookups(state.map).signalMap.get(sig.id);
      sig.aspect = 'red';
      sig.commandedOpen = !!def && isAutomaticBlock(def);
    }
  } else if (mode === 'stage2_interlocking' && prevMode !== 'stage2_interlocking') {
    const governedSet = new Set<string>();
    for (const r of state.lockedRoutes) {
      for (const sid of routeSignalIds(r)) governedSet.add(sid);
    }
    for (const sigDef of state.map.signals) {
      if (isAutomaticBlock(sigDef)) continue;
      if (!governedSet.has(sigDef.id)) {
        const st = state.signals[sigDef.id];
        if (st) {
          st.aspect = 'red';
          st.commandedOpen = false;
        }
      }
    }
  }

  syncRailOccupancy(state, geos);
  syncDerailers(state, geos);
  syncAllSignalAspects(state, geos);
  addLog(state, 'info', `[DEV] 已切换联锁阶段 → ${mode}`);
}

export function devCompleteAllLoading(state: SimState): void {
  let count = 0;
  for (const c of state.consists) {
    if (c.dispatched) continue;
    for (const v of c.vehicles) {
      if (!v.isLocomotive && v.contractId && (v.loadingProgress ?? 0) < 1) {
        v.loadingProgress = 1;
        const ord = state.contracts.find((k) => k.id === v.contractId);
        if (ord && v.service !== 'transfer') setFreightLoad(v,
          v.service === 'load' || (!v.service && ord.kind === 'outbound'), state);
        count++;
      }
    }
  }
  for (const ord of state.contracts) {
    if (ord.status === 'in_progress') {
      ord.loadingProgress = 1;
      ord.status = 'ready_for_pickup';
    }
  }
  addLog(state, 'info', `[DEV] 已瞬间完成全站 ${count} 节货车装卸作业。`);
}

export function devRefreshContracts(state: SimState): void {
  state.contracts = state.contracts.filter((c) => c.status !== 'available');
  refillAvailableContracts(state);
  addLog(state, 'info', '[DEV] 已刷新可接取货单池。');
}

export function devSpawnConsistOnEdge(
  state: SimState,
  edgeId: string,
  kind: Consist['vehicles'][number]['kind'],
  count: number,
  atS?: number
): Consist | null {
  const compiled = getCompiledEdges(state.map);
  const comp = compiled[edgeId];
  if (!comp) return null;
  const clampedCount = Math.max(1, Math.min(12, Math.floor(count)));
  const isLoco = kind === 'shunter' || kind === 'mainline_loco';
  const spec = getVehiclePresetByKind(state, kind);
  const vehicles = Array.from({ length: clampedCount }, (_, idx) => createVehicle(
    spec, allocId(state, 'dv'), `${spec.codePrefix}-${900 + ((state.nextId + idx) % 99)}`,
    !isLoco && kind !== 'passenger_coach', isLoco && idx === 0
  ));
  const len = computeConsistLength(vehicles);
  const headS = Math.min(comp.length - 4, Math.max(len + 4, atS ?? comp.length * 0.65));
  const consist: Consist = {
    id: allocId(state, 'devc'),
    name: `测试-${vehicles[0].code}`,
    vehicles,
    chain: [{ edgeId, dir: 1 }],
    headS: Math.max(2, Math.min(comp.length - 2, headS)),
    speed: 0,
    maxSpeedMps: isLoco ? 8 : 6,
    accelMps2: 0.9,
    decelMps2: 1.4,
    tasks: [],
    activeRoute: null,
    aiState: 'idle',
    reversingTimerSec: 0,
    derailed: false,
  };
  for (const v of vehicles) setFreightLoad(v, v.cargoLoaded, state);
  hydrateBrakes(consist);
  state.consists.push(consist);
  syncRailOccupancy(state, computeAllGeometries(state));
  addLog(state, 'info', `[DEV] 已在 [${comp.edge.code}] 生成测试车组 ${consist.name}（${clampedCount} 节）。`);
  return consist;
}

export function devDeleteConsist(state: SimState, consistId: string): boolean {
  if (state.consists.some((c) => c.kick && (c.id === consistId || c.kick.contactId === consistId))) return false;
  const before = state.consists.length;
  cancelRoutesForConsist(state, consistId);
  state.consists = state.consists.filter((c) => c.id !== consistId);
  syncRailOccupancy(state, computeAllGeometries(state));
  if (state.consists.length < before) {
    addLog(state, 'warn', `[DEV] 已删除车组 ${consistId}`);
    return true;
  }
  return false;
}
