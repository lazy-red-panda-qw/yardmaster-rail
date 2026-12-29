import { blockSequence, evaluateBlockOrder, type BlockEvaluation } from './blockOrder';
// Pure headless external mainline AI train timetable & mission coordinator.
// ZERO React / DOM / Canvas imports.

import {
  Consist,
  ContractCarSpec,
  EdgeSpan,
  ExternalMissionKind,
  ExternalTrainNotice,
  PortalBlockStatus,
  ShuntTask,
  SimState,
  Vehicle,
} from './types';
import {
  compileMapEdges,
  computeConsistLength,
  evaluateConsistGeometry,
} from './geometry';
import {
  getEdgeCode,
  isDeadEndTrack,
  isYardDeliveryEdge,
  isPassengerPlatform,
  listPortalConnections,
  pickPortalPair,
  resolvePortalConnection,
} from './topology';
import { planMoveRoute } from './pathfinder';
import {
  computeConsistPhysics,
  setFreightLoad,
  computeTractionAccelMps2,
  getRollingStockPreset,
  configurePassengerUnit, createVehicle, passengerFormation,
} from './rollingStock';
import { cancelRoutesForConsist } from './interlocking';
import { canAdmitExternalTrainAtPortal, getCorridorTopology } from './corridorControl';
import { getRailNetwork, receivingPool } from './railTopology';
import { admitRailIntent, dispatchReason, powerExit } from './simCoreBridge';
import { railLedger, syncRailOccupancy } from './railLedger';
import { freightPressure, FREIGHT_RETRY_SEC } from './freightPressure';
import { CUT_SEC } from './brakes';
import { postLedger } from './economy';
import {
  createTrip, clockfaceTrip, delayGraceSec, nextFreightSlot, nextServiceTime, finishTrip, initServiceClock, platformLimits, updateTripDelay, type Trip,
} from './servicePlan';
import { YOKKAICHI_44 } from './yokkaichi';
import { priorityObstruction, servicePath } from './priority';
import { findPickupTarget, pickupEnds, pickupPrecheck, prepareFreightSpecs, validateHazmatFormation } from './timetableBridge';

const MAX_COMPLETED_TRAINS = 30;

export interface TimetableSimHelpers {
  enqueueTask: (
    state: SimState,
    consistId: string,
    taskInput:
      | Omit<Extract<ShuntTask, { type: 'move' }>, 'id'>
      | Omit<Extract<ShuntTask, { type: 'couple' }>, 'id'>
      | Omit<Extract<ShuntTask, { type: 'push_uncouple' }>, 'id'>
      | Omit<Extract<ShuntTask, { type: 'dispatch' }>, 'id'>
  ) => ShuntTask | null;
  startFreightCut: (state: SimState, c: Consist, count: number) => boolean;
  uncoupleFreightFromLoco: (
    state: SimState,
    consist: Consist,
    count: number
  ) => Consist | null;
  addLog: (state: SimState, level: 'info' | 'warn' | 'error', msg: string) => void;
  settleContract: (state: SimState, contractId: string, formation: BlockEvaluation) => void;
  refillContracts: (state: SimState) => void;
  planDispatchCheck?: (
    state: SimState,
    consist: Consist,
    portalNodeId: string
  ) => boolean;
  computeInitialEntrySpeed?: (state: SimState, consist: Consist) => number;
}

function updateTripPortals(notice: ExternalTrainNotice) {
  const trip = notice.trip;
  if (!trip) return;
  trip.stopTimes[0].stopId = trip.entryPortalNodeId = notice.entryPortalNodeId;
  trip.stopTimes[2].stopId = trip.exitPortalNodeId = notice.exitPortalNodeId;
}

export function alternativeExits(map: SimState['map'], preferredPortal: string, fixed: boolean) {
  return fixed ? [] : listPortalConnections(map).filter(
    p => p.role !== 'inbound' && p.nodeId !== preferredPortal
  );
}

function resolveClearExitPortal(
  state: SimState,
  consist: Consist,
  preferredPortal: string,
  helpers: TimetableSimHelpers
): string {
  if (!helpers.planDispatchCheck) return preferredPortal;
  const mission = consist.externalMission;
  // The interchange destination is part of the freight agreement. A busy
  // portal must be waited for rather than silently changing the delivery.
  const fixed = mission?.kind === 'outbound_pickup' && consist.vehicles.some(v => !v.isLocomotive) &&
    state.contracts.some(o => o.flow === 'transit_reblock' &&
      (o.id === mission.contractId || mission.pickupOrderIds?.includes(o.id)));
  if (fixed || (preferredPortal && helpers.planDispatchCheck(state, consist, preferredPortal))) {
    return preferredPortal;
  }
  const outboundPortals = alternativeExits(state.map, preferredPortal, fixed);
  for (const p of outboundPortals) {
    if (helpers.planDispatchCheck(state, consist, p.nodeId)) {
      const notice = state.externalTrains.find((n) => n.consistId === consist.id);
      if (notice) {
        notice.exitPortalNodeId = p.nodeId;
        updateTripPortals(notice);
      }
      if (consist.externalMission) consist.externalMission.exitPortalNodeId = p.nodeId;
      helpers.addLog(
        state,
        'info',
        `${consist.name} 默认出站口受阻，已自动改由 ${p.label} 离场。`
      );
      return p.nodeId;
    }
  }
  return preferredPortal;
}

function makeMainlineLoco(state: SimState, code: string): Vehicle {
  const spec = getRollingStockPreset(state).mainlineLoco;
  return createVehicle(spec, `v_ml_${state.nextId++}`, code, false, true);
}

function buildVehiclesFromSpecs(
  state: SimState,
  specs: ContractCarSpec[],
  contractId: string,
  loaded: boolean
): Vehicle[] {
  const out: Vehicle[] = [];
  for (const sp of specs) {
    for (let i = 0; i < sp.count; i++) {
      const idx = state.nextId++;
      out.push({
        id: `v_c_${idx}`,
        code: `${sp.codePrefix}-${String((idx % 900) + 100)}`,
        modelId: sp.modelId,
        service: sp.service,
        kind: sp.kind,
        length: sp.length,
        width: sp.width,
        color: sp.color,
        cargoType: sp.cargoType,
        cargoLoaded: sp.cargoType !== 'none' && (sp.service ? sp.service !== 'load' : loaded),
        destinationHint: sp.service === 'transfer' ? '中转' : getEdgeCode(state.map, sp.targetPlatformEdgeId),
        targetPlatformEdgeId: sp.targetPlatformEdgeId,
        isLocomotive: false,
        flipped: false,
        contractId,
        loadingProgress: sp.cargoType === 'none' || sp.service === 'transfer' ? 1 : 0,
      });
    }
  }
  return out;
}

export interface YardPickOptions {
  excludeNoticeId?: string;
  requiredLengthM?: number;
  excludeDeadEnds?: boolean;
}

/**
 * Ranks all `trackType === 'yard'` sidings by length fit, occupancy, and reservation status.
 * Strictly excludes dead-end tracks by default so inbound mainline trains never trap their locomotive.
 */
export function rankAvailableYardEdges(
  state: SimState,
  options?: YardPickOptions
): string[] {
  const compiled = compileMapEdges(state.map);
  const excludeDeadEnds = options?.excludeDeadEnds !== false;
  const network = getRailNetwork(state.map);
  const yardEdges = state.map.edges.filter(
    (e) =>
      e.trackType === 'yard' && !isPassengerPlatform(e) &&
      (!excludeDeadEnds || network.berths.get(e.id)?.poolId === receivingPool)
  );
  if (yardEdges.length === 0) {
    return excludeDeadEnds ? [] : state.map.edges[0]?.id ? [state.map.edges[0].id] : [];
  }

  const occupied = new Set<string>();
  for (const c of state.consists) {
    if (c.dispatched) continue;
    for (const seg of c.chain) {
      occupied.add(seg.edgeId);
    }
  }

  const reserved = new Set<string>();
  for (const n of state.externalTrains) {
    if (n.status === 'completed' || n.id === options?.excludeNoticeId) continue;
    if (n.targetYardEdgeId) reserved.add(n.targetYardEdgeId);
  }

  const reqLen = options?.requiredLengthM ?? 0;

  return yardEdges
    .map((e) => {
      const len = network.berths.get(e.id)?.usableLengthM ?? compiled[e.id]?.length ?? 0;
      const fits = len >= reqLen;
      const isFree = !occupied.has(e.id);
      const isUnreserved = !reserved.has(e.id);
      // Lower tier is better
      const tier =
        fits && isFree && isUnreserved
          ? 0
            : fits && isUnreserved
            ? 1
              : fits && isFree
              ? 2
              : isFree
                ? 3
                : fits
                  ? 4
                  : 5;
      return { id: e.id, len, tier };
    })
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      // Preserve Oakridge's preferred Y2_W -> Y1_W order inside same tier
      if (a.id === 'E_Y2_W') return -1;
      if (b.id === 'E_Y2_W') return 1;
      if (a.id === 'E_Y1_W') return -1;
      if (b.id === 'E_Y1_W') return 1;
      return b.len - a.len;
    })
    .map((x) => x.id);
}

/**
 * Reservation-, occupancy-, and length-aware yard siding picker.
 * Accepts either a legacy `excludeNoticeId` string or `YardPickOptions`.
 */
export function pickAvailableYardEdge(
  state: SimState,
  excludeOrOpts?: string | YardPickOptions
): string {
  const opts: YardPickOptions =
    typeof excludeOrOpts === 'string'
      ? { excludeNoticeId: excludeOrOpts }
      : excludeOrOpts ?? {};
  const ranked = rankAvailableYardEdges(state, opts);
  return ranked[0] ?? state.map.edges[0]?.id ?? '';
}

function collectOtherObstacleSpans(
  state: SimState,
  excludeConsistId: string,
  compiled: ReturnType<typeof compileMapEdges>
): EdgeSpan[] {
  const spans: EdgeSpan[] = [];
  for (const c of state.consists) {
    if (c.dispatched || c.id === excludeConsistId) continue;
    const snap = evaluateConsistGeometry(c, compiled);
    spans.push(...snap.occupiedEdgeSpans);
  }
  return spans;
}

/**
 * Finds a genuinely reachable `trackType === 'yard'` siding for an inbound consist using `planMoveRoute`.
 * Tries obstacle-aware routing first, then topology-only fallback.
 */
function findReachableYardEdgeForConsist(
  state: SimState,
  consist: Consist,
  preferredEdgeId: string | undefined,
  excludeNoticeId?: string
): string | null {
  const compiled = compileMapEdges(state.map);
  const reqLen = computeConsistLength(consist.vehicles);
  const ranked = rankAvailableYardEdges(state, {
    excludeNoticeId,
    requiredLengthM: reqLen,
  });
  const candidates: string[] = [];
  if (
    preferredEdgeId &&
    isYardDeliveryEdge(state.map, preferredEdgeId) &&
    !isDeadEndTrack(state.map, preferredEdgeId)
  ) {
    candidates.push(preferredEdgeId);
  }
  for (const id of ranked) {
    if (!candidates.includes(id)) candidates.push(id);
  }
  if (candidates.length === 0) return null;

  const obstacles = collectOtherObstacleSpans(state, consist.id, compiled);

  // Pass 1: obstacle-aware reachability
  for (const eid of candidates) {
    const b = getRailNetwork(state.map).berths.get(eid);
    if (b?.poolId !== receivingPool || b.usableLengthM < reqLen) continue;
    const r = planMoveRoute(state.map, compiled, consist, eid, undefined, 'move', obstacles);
    if (r && powerExit(state, consist, r.legs.at(-1)!)) return eid;
  }
  // Pass 2: topology-only reachability (allows routing into a temporarily busy siding while waiting safely)
  for (const eid of candidates) {
    const b = getRailNetwork(state.map).berths.get(eid);
    if (b?.poolId !== receivingPool || b.usableLengthM < reqLen) continue;
    const r = planMoveRoute(state.map, compiled, consist, eid, undefined, 'move');
    if (r && powerExit(state, consist, r.legs.at(-1)!)) return eid;
  }
  return null;
}

/**
 * Single-track block conflict guard for releasing an external train from ANY portal node.
 * Uses pure topology resolution (`resolvePortalConnection`).
 */
export function checkPortalBlockConflict(
  state: SimState,
  entryPortalNodeId: string,
  ignoreNoticeId?: string
): PortalBlockStatus {
  const conn = resolvePortalConnection(state.map, entryPortalNodeId);
  if (!conn) {
    return { blocked: true, reason: `未找到出入口节点 ${entryPortalNodeId}` };
  }
  const entryEdgeId = conn.edgeId;
  const portalLabel = conn.label;

  // (a) Active consist occupying the entry throat (including exiting train whose tail hasn't cleared!)
  const throatOccupier = state.consists.find((c) => {
    if (c.dispatched) return false;
    if (c.portalExit && c.portalExit.portalNodeId === entryPortalNodeId) {
      return true;
    }
    return c.chain.some((seg) => seg.edgeId === entryEdgeId);
  });
  if (throatOccupier) {
    return {
      blocked: true,
      reason: `单线区间占用（${portalLabel}咽喉被 ${throatOccupier.name} 占用），请待出清`,
      blockingConsistId: throatOccupier.id,
    };
  }

  // (b) Outbound consist dispatching or routing through this portal
  const opposing = state.consists.find((c) => {
    if (c.dispatched) return false;
    const t0 = c.tasks[0];
    if (t0?.type === 'dispatch' && t0.portalNodeId === entryPortalNodeId) {
      return true;
    }
    if (c.activeRoute) {
      const leg = c.activeRoute.legs[c.activeRoute.currentLegIndex];
      if (leg?.steps.some((st) => st.edgeId === entryEdgeId)) {
        return true;
      }
    }
    return false;
  });
  if (opposing) {
    return {
      blocked: true,
      reason: `单线区间冲突（${opposing.name} 正在向 ${portalLabel} 方向运行），请待出清`,
      blockingConsistId: opposing.id,
    };
  }

  // (c) Another scheduled notice already released on the same portal
  const requested = state.externalTrains.find((n) => n.id === ignoreNoticeId);
  const otherScheduled = state.externalTrains.find(
    (n) =>
      n.id !== ignoreNoticeId &&
      n.status === 'scheduled' &&
      (n.retryAtSec ?? n.spawnAtSec) <= Math.min(state.simTimeSec, requested?.spawnAtSec ?? state.simTimeSec) &&
      n.entryPortalNodeId === entryPortalNodeId
  );
  if (otherScheduled) {
    return {
      blocked: true,
      reason: `邻站闭塞已占（${otherScheduled.trainNumber} 正在 ${portalLabel} 进站中）`,
    };
  }

  // (d) Corridor funnel & yard capacity admission check using the actual notice kind when available
  const realNotice = requested;
  const dummyNotice: ExternalTrainNotice = realNotice ?? {
    id: ignoreNoticeId ?? '__check__',
    trainNumber: '',
    label: '',
    kind: 'through_pass',
    entryPortalNodeId,
    exitPortalNodeId: '',
    spawnAtSec: state.simTimeSec,
    status: 'scheduled',
  };
  const adm = checkAdmission(state, dummyNotice);
  if (!adm.allowed && adm.reason) {
    return {
      blocked: true,
      reason: adm.reason,
      blockingConsistId: adm.blockingConsistId,
    };
  }

  return { blocked: false };
}

export function scheduleExternalTrain(
  state: SimState,
  spec: {
    trip?: Trip;
    automaticService?: boolean;
    kind: ExternalMissionKind;
    label: string;
    entryPortalNodeId?: string;
    exitPortalNodeId?: string;
    targetYardEdgeId?: string;
    contractId?: string;
    targetConsistId?: string;
    delaySec?: number;
    deadlineSec?: number;
    isPassenger?: boolean;
    carSpecs?: ContractCarSpec[];
    trainNumber?: string;
    requireManualClearance?: boolean;
  }
): ExternalTrainNotice {
  const id = `ext_${state.nextId++}`;
  const defaultPair = pickPortalPair(state.map, state.nextId);
  const entry = spec.trip?.entryPortalNodeId || spec.entryPortalNodeId || defaultPair.entryPortalNodeId;
  const exit =
    spec.trip?.exitPortalNodeId || spec.exitPortalNodeId ||
    pickPortalPair(state.map, state.nextId + 1).exitPortalNodeId ||
    defaultPair.exitPortalNodeId ||
    entry;
  const rsPreset = getRollingStockPreset(state);
  const num =
    spec.trip?.trainNumber ?? spec.trainNumber ??
    (spec.isPassenger
      ? `${rsPreset.passengerTrainPrefix}${300 + state.nextId}`
      : `${rsPreset.freightTrainPrefix}${4100 + state.nextId}`);

  const manual =
    spec.requireManualClearance !== undefined
      ? spec.requireManualClearance
      : spec.kind !== 'through_pass';

  const notice: ExternalTrainNotice = {
    id,
    trainNumber: num,
    label: spec.label,
    kind: spec.kind,
    entryPortalNodeId: entry,
    exitPortalNodeId: exit,
    targetYardEdgeId: spec.targetYardEdgeId,
    contractId: spec.contractId,
    targetConsistId: spec.targetConsistId,
    spawnAtSec: spec.trip?.scheduledEntrySec ?? state.simTimeSec + (spec.delaySec ?? 2.0),
    deadlineSec: spec.deadlineSec,
    status: manual ? 'awaiting_clearance' : 'scheduled',
    isPassenger: spec.trip ? spec.trip.route.serviceClass !== 'mainline_freight' : spec.isPassenger,
    automaticService: spec.automaticService,
    trip: spec.trip,
    carSpecs: spec.kind === 'inbound_dropoff' && spec.carSpecs
      ? prepareFreightSpecs(spec.carSpecs, state)
      : spec.carSpecs,
  };
  if (!notice.trip && spec.kind !== 'through_pass') {
    notice.trip = createTrip(state.map, { tripId: id, trainNumber: num, entryPortalNodeId: entry,
      exitPortalNodeId: exit, scheduledEntrySec: notice.spawnAtSec, serviceClass: 'mainline_freight', stopBehavior: 'yard_work' });
  }
  state.externalTrains.push(notice);
  return notice;
}

/**
 * Stationmaster manual block release: verifies the entry single-track throat has no opposing train,
 * then immediately spawns the external train onto the approach section.
 */
export function grantExternalTrainClearance(
  state: SimState,
  noticeId: string,
  helpers: TimetableSimHelpers
): { ok: boolean; reason?: string } {
  const notice = state.externalTrains.find((n) => n.id === noticeId);
  if (!notice) return { ok: false, reason: '未找到对应车次' };
  if (notice.status !== 'awaiting_clearance') {
    return { ok: false, reason: '该车次已放行或已完成' };
  }

  const check = pickupPrecheck(state, notice);
  if (check.reason) {
    notice.admissionHoldReason = check.reason;
    return { ok: false, reason: check.reason };
  }
  if (check.target) notice.targetConsistId = check.target.id;
  const block = checkPortalBlockConflict(state, notice.entryPortalNodeId, notice.id);
  if (block.blocked) {
    notice.admissionHoldReason = block.reason;
    return { ok: false, reason: block.reason };
  }

  notice.status = 'scheduled';
  notice.admissionHoldReason = undefined;
  notice.spawnAtSec = state.simTimeSec;
  if (!spawnExternalConsist(state, notice, helpers)) {
    notice.status = 'awaiting_clearance';
    return { ok: false, reason: notice.admissionHoldReason ?? '入口闭塞占用' };
  }
  return { ok: true };
}

/**
 * Allows the stationmaster to reassign target siding / exit portal (and entry portal while awaiting clearance)
 * and immediately recalculates `activeRoute` when the train is waiting on the approach line.
 */
export function rerouteExternalTrain(
  state: SimState,
  noticeId: string,
  updates: {
    targetYardEdgeId?: string;
    exitPortalNodeId?: string;
    entryPortalNodeId?: string;
    preferredCoupleEnd?: 'auto' | 'west' | 'east';
  },
  helpers: TimetableSimHelpers
): { ok: boolean; reason?: string } {
  const notice = state.externalTrains.find((n) => n.id === noticeId);
  if (!notice || notice.status === 'completed') {
    return { ok: false, reason: '车次不存在或已完成' };
  }
  if (updates.targetYardEdgeId && isPassengerPlatform(state.map.edges.find((e) => e.id === updates.targetYardEdgeId))) {
    return { ok: false, reason: '客运站台禁止甩车' };
  }
  if (notice.automaticService || notice.trip?.stopTimes[1].stopBehavior === 'platform_dwell') {
    return { ok: false, reason: '定班车按运行图进出站' };
  }
  if (notice.kind === 'outbound_pickup' && updates.exitPortalNodeId &&
      state.contracts.some((o) => o.flow === 'transit_reblock' && o.exitPortalNodeId !== updates.exitPortalNodeId &&
        (o.id === notice.contractId || notice.pickupOrderIds?.includes(o.id)))) {
    return { ok: false, reason: '中转改编车必须按运单约定的出口交付' };
  }

  const labelOf = (pid: string) =>
    resolvePortalConnection(state.map, pid)?.label ?? pid;
  if (updates.preferredCoupleEnd && updates.preferredCoupleEnd !== 'auto') {
    const check = pickupPrecheck(state, notice, updates.preferredCoupleEnd);
    if (check.reason) return { ok: false, reason: check.reason };
  }

  if (notice.status === 'awaiting_clearance') {
    if (updates.targetYardEdgeId && notice.kind === 'inbound_dropoff') {
      if (isDeadEndTrack(state.map, updates.targetYardEdgeId)) {
        return {
          ok: false,
          reason: '尽头线禁止作为到达甩车股道（会导致本务机被堵死）',
        };
      }
    }
    if (updates.entryPortalNodeId) {
      notice.entryPortalNodeId = updates.entryPortalNodeId;
    }
    if (updates.exitPortalNodeId) {
      notice.exitPortalNodeId = updates.exitPortalNodeId;
    }
    if (updates.targetYardEdgeId) {
      notice.targetYardEdgeId = updates.targetYardEdgeId;
    }
    if (updates.preferredCoupleEnd) {
      notice.preferredCoupleEnd = updates.preferredCoupleEnd;
    }
    updateTripPortals(notice);
    const endLabel =
      notice.preferredCoupleEnd === 'west'
        ? ' · 挂西端'
        : notice.preferredCoupleEnd === 'east'
          ? ' · 挂东端'
          : '';
    helpers.addLog(
      state,
      'info',
      `已调整 ${notice.trainNumber} 进路预设：${labelOf(notice.entryPortalNodeId)} → ${notice.targetYardEdgeId ? getEdgeCode(state.map, notice.targetYardEdgeId) : '正线'} → ${labelOf(notice.exitPortalNodeId)}${endLabel}`
    );
    return { ok: true };
  }

  const consist = notice.consistId
    ? state.consists.find((c) => c.id === notice.consistId && !c.dispatched)
    : undefined;
  if (!consist || !consist.externalMission) {
    return { ok: false, reason: '车次不在站内' };
  }

  const mission = consist.externalMission;
  if (updates.exitPortalNodeId) {
    notice.exitPortalNodeId = updates.exitPortalNodeId;
    mission.exitPortalNodeId = updates.exitPortalNodeId;
    updateTripPortals(notice);
  }
  if (updates.preferredCoupleEnd) {
    notice.preferredCoupleEnd = updates.preferredCoupleEnd;
    mission.preferredCoupleEnd = updates.preferredCoupleEnd;
  }

  if (
    mission.kind === 'outbound_pickup' &&
    mission.phase === 'entering_yard' &&
    mission.targetConsistId &&
    (updates.preferredCoupleEnd !== undefined || updates.exitPortalNodeId !== undefined)
  ) {
    if (mission.awaitingHazmatFix) {
      mission.blockedPickupEnd = mission.preferredCoupleEnd === 'auto' ? undefined : mission.preferredCoupleEnd;
      return { ok: true };
    }
    const pref = mission.preferredCoupleEnd ?? 'auto';
    const endSuffix = pref === 'west' ? '（西端）' : pref === 'east' ? '（东端）' : '';
    consist.tasks = [];
    consist.activeRoute = null;
    consist.waitReason = undefined;
    cancelRoutesForConsist(state, consist.id);
    helpers.enqueueTask(state, consist.id, {
      type: 'couple',
      targetConsistId: mission.targetConsistId,
      preferredEnd: pref,
      label: `进站连挂待发车组${endSuffix}`,
    });
    helpers.addLog(
      state,
      'info',
      `已重算提货车 ${notice.trainNumber} 连挂进路${endSuffix}。`
    );
    return { ok: true };
  }
  if (updates.targetYardEdgeId && mission.kind === 'inbound_dropoff' && mission.phase === 'entering_yard') {
    if (isDeadEndTrack(state.map, updates.targetYardEdgeId)) {
      return {
        ok: false,
        reason: '尽头线禁止作为到达甩车股道（会导致本务机被堵死）',
      };
    }
    notice.targetYardEdgeId = updates.targetYardEdgeId;
    mission.targetYardEdgeId = updates.targetYardEdgeId;
    consist.tasks = [];
    consist.activeRoute = null;
    consist.waitReason = undefined;
    cancelRoutesForConsist(state, consist.id);
    helpers.enqueueTask(state, consist.id, {
      type: 'move',
      targetEdgeId: updates.targetYardEdgeId,
      targetS: undefined,
      label: `改道进站甩车至 [${getEdgeCode(state.map, updates.targetYardEdgeId)}]`,
    });
    helpers.addLog(
      state,
      'info',
      `已改派 ${notice.trainNumber} 接车股道至 [${getEdgeCode(state.map, updates.targetYardEdgeId)}]，进路已刷新。`
    );
    return { ok: true };
  }

  if (updates.exitPortalNodeId && (mission.phase === 'departing' || mission.kind === 'through_pass')) {
    const exitLbl = labelOf(updates.exitPortalNodeId);
    consist.tasks = [];
    consist.activeRoute = null;
    consist.waitReason = undefined;
    cancelRoutesForConsist(state, consist.id);
    helpers.enqueueTask(state, consist.id, {
      type: 'dispatch',
      portalNodeId: updates.exitPortalNodeId,
      label: `${mission.kind === 'through_pass' ? '改道正线直通至' : '改道出站至'} ${exitLbl}`,
    });
    helpers.addLog(
      state,
      'info',
      `已改派 ${notice.trainNumber} 离场方向至 ${exitLbl}。`
    );
    return { ok: true };
  }

  return { ok: true };
}

export function spawnTestThroughTrain(
  state: SimState,
  isPassenger = false,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): ExternalTrainNotice {
  const pair = pickPortalPair(state.map, state.nextId);
  const entryLbl = resolvePortalConnection(state.map, pair.entryPortalNodeId)?.label ?? pair.entryPortalNodeId;
  const notice = scheduleExternalTrain(state, {
    kind: 'through_pass',
    label: isPassenger ? '直通旅客快车（过路正线）' : '直通干线货列（过路正线）',
    entryPortalNodeId: pair.entryPortalNodeId,
    exitPortalNodeId: pair.exitPortalNodeId,
    delaySec: 6.0,
    deadlineSec: state.simTimeSec + 220,
    isPassenger,
  });
  logFn?.(
    'info',
    `预告：过路车 ${notice.trainNumber} 约 6 秒后从 ${entryLbl} 接近，可提前开放正线信号放行！`
  );
  return notice;
}

function isPortalEntryClear(
  state: SimState,
  entryEdgeId: string
): boolean {
  for (const c of state.consists) {
    if (c.dispatched) continue;
    if (c.chain.some((seg) => seg.edgeId === entryEdgeId)) {
      return false;
    }
  }
  return true;
}

// An unassigned hand-set route is an obstacle to everyone except a
// matching passenger service. Require the entire path, including direction
// and destination. Never consume a route while merely testing admission.
function matchingManualRoute(state: SimState, notice: ExternalTrainNotice, departure: boolean) {
  if (state.map.id !== YOKKAICHI_44 || state.arsMainlineEnabled ||
      state.interlockingMode !== 'stage2_interlocking' || !notice.trip ||
      notice.trip.stopTimes[1].stopBehavior !== 'platform_dwell') return;
  const path = servicePath(state.map, notice.trip);
  if (!path?.platform) return;
  const steps = departure
    ? [{ edgeId: path.platform, dir: path.direction }, ...path.outbound]
    : path.inbound;
  return state.lockedRoutes.find(r => {
    if (r.consistId || r.trainEntered || steps.length !== r.edgeIds.length) return false;
    for (const [i, step] of steps.entries()) {
      if (r.edgeIds[i] !== step.edgeId) return false;
      const section = r.sectionStates?.[step.edgeId];
      // The departing train occupies the approach before it passes the mast.
      if (departure && i === 0 && section === 'occupied' &&
          state.consists.some(t => t.id === notice.consistId && t.chain[0]?.edgeId === step.edgeId)) continue;
      if (section !== 'pending') return false;
    }
    const mast = state.map.signals.find(f => f.id === r.originSignalId);
    return mast?.edgeId === steps[0].edgeId && mast.direction === steps[0].dir;
  });
}

function checkAdmission(state: SimState, notice: ExternalTrainNotice) {
  const route = matchingManualRoute(state, notice, false);
  const view = route ? { ...state, lockedRoutes: state.lockedRoutes.filter(r => r !== route) } : state;
  return canAdmitExternalTrainAtPortal(view, notice);
}

function planAdmission(
  live: SimState,
  original: ExternalTrainNotice,
  helpers: TimetableSimHelpers
) {
  // Plan on isolated lists so a denied admission consumes no IDs, vehicles,
  // contract updates or interlocking resources.
  const notice = { ...original };
  const contract = live.contracts.find((o) => o.id === notice.contractId);
  const s = railLedger(live);
  const state: SimState = {
    ...live, consists: [...live.consists], logs: [...live.logs],
    contracts: live.contracts.map((o) => o === contract ? { ...o } : o),
    externalTrains: live.externalTrains.map((n) => n === original ? notice : n),
    dispatch: { ...s, intents: [...s.intents] },
  };
  const c = prepareExternalConsist(state, notice, helpers);
  if (!c) return { reason: '无可用进路或合规泊位' };
  const manual = matchingManualRoute(state, notice, false);
  if (manual) state.lockedRoutes = state.lockedRoutes.map(r => r === manual ? { ...r, consistId: c.id } : r);
  const compiled = compileMapEdges(state.map);
  const geos = Object.fromEntries(live.consists.filter((v) => !v.dispatched)
    .map((v) => [v.id, evaluateConsistGeometry(v, compiled)]));
  syncRailOccupancy(state, geos);
  const higher = priorityObstruction(state, c, true);
  if (higher) return { reason: dispatchReason('yield_for_priority') + ' · ' + higher.trainNumber };
  const reason = admitRailIntent(state, c);
  if (reason) return { reason: dispatchReason(reason) };
  return { state, notice, c, contract };
}

function rank(n: ExternalTrainNotice) {
  return n.trip?.route.priorityRank ?? 1;
}

// Retry times throttle polling. An actual grant is also a wake-up event
// for older peers that share the same throat and outbound destination.
function earlierPeers(live: SimState, due: ExternalTrainNotice) {
  const topo = getCorridorTopology(live.map);
  const funnels = topo.portalFunnelCorridorIds;
  const shared = (funnels[due.entryPortalNodeId] ?? []).filter((id) =>
    topo.corridorById[id]?.kind === 'single_track_bottleneck');
  const peers: ExternalTrainNotice[] = [];
  let before = true;
  for (const n of live.externalTrains) {
    if (n === due) { before = false; continue; }
    if (n.kind !== 'through_pass' || n.status !== 'scheduled' || rank(n) !== rank(due) ||
        n.exitPortalNodeId !== due.exitPortalNodeId || n.spawnAtSec > due.spawnAtSec ||
        (!before && n.spawnAtSec === due.spawnAtSec)) continue;
    if (n.entryPortalNodeId === due.entryPortalNodeId ||
        shared.some((id) => funnels[n.entryPortalNodeId]?.includes(id))) peers.push(n);
  }
  return peers.sort((a, b) => a.spawnAtSec - b.spawnAtSec);
}

function spawnExternalConsist(
  live: SimState, due: ExternalTrainNotice, helpers: TimetableSimHelpers, automatic = false
): Consist | null {
  let plan = planAdmission(live, due, helpers);
  if (!plan.c) {
    due.admissionHoldReason = plan.reason;
    return null;
  }
  let original = due;
  if (automatic && due.kind === 'through_pass' && rank(due) === 1) {
    for (const peer of earlierPeers(live, due)) {
      if (!checkAdmission(live, peer).allowed) continue;
      const prior = planAdmission(live, peer, helpers);
      if (!prior.c) continue;
      plan = prior;
      original = peer;
      due.retryAtSec = live.simTimeSec + 2;
      due.admissionHoldReason = '同级放行排序';
      break;
    }
  }
  const { state, notice, c, contract } = plan;
  if (!c) throw new Error('准入计划缺少列车');
  notice.admissionHoldReason = undefined;
  delete notice.retryAtSec;
  delete original.retryAtSec;
  live.nextId = state.nextId;
  live.dispatch = state.dispatch;
  live.lockedRoutes = state.lockedRoutes;
  live.logs = state.logs;
  live.consists.push(c);
  if (notice.trip) notice.actualEntrySec = state.simTimeSec;
  Object.assign(original, notice);
  if (contract) Object.assign(contract, state.contracts.find((o) => o.id === contract.id));
  return c;
}

function prepareExternalConsist(
  state: SimState,
  notice: ExternalTrainNotice,
  helpers: TimetableSimHelpers
): Consist | null {
  const compiled = compileMapEdges(state.map);
  const conn = resolvePortalConnection(state.map, notice.entryPortalNodeId);
  if (!conn) return null;
  const entryEdgeId = conn.edgeId;
  if (!isPortalEntryClear(state, entryEdgeId)) {
    return null;
  }

  const entryComp = compiled[entryEdgeId];
  const dir: 1 | -1 = conn.inwardDir;

  const rsPreset = getRollingStockPreset(state);
  const locoCode =
    state.map.signalSystem === 'JP'
      ? `${rsPreset.mainlineLoco.codePrefix}-${200 + (state.nextId % 99)}`
      : `${rsPreset.mainlineLoco.codePrefix}-${10 + (state.nextId % 89)}`;
  const loco = makeMainlineLoco(state, locoCode);
  let vehicles: Vehicle[] = [loco];

  if (notice.kind === 'inbound_dropoff' && notice.carSpecs && notice.contractId) {
    const contract = state.contracts.find((c) => c.id === notice.contractId);
    const loaded = contract?.kind === 'inbound';
    const specs = prepareFreightSpecs(notice.carSpecs, state);
    const cars = buildVehiclesFromSpecs(state, specs, notice.contractId, loaded);
    if (contract) {
      cars.forEach((v, i) => Object.assign(v, blockSequence(state.map, contract, i)));
      contract.handshakeSec = state.simTimeSec;
      contract.carSpecs = specs;
      contract.carCount = cars.length;
      contract.vehicleIds = cars.map((v) => v.id);
    }
    vehicles = [loco, ...cars];
  } else if (notice.kind === 'through_pass') {
    if (notice.isPassenger) {
      // Keep the 5A ID sequence: even a DMU consumes the reserved engine ID.
      const formation = passengerFormation(state, notice.trip?.route.serviceClass);
      const setNumber = state.nextId;
      let coachNumber = 201;
      vehicles = formation.map((spec, i) => spec.kind === 'mainline_loco' ? loco :
        createVehicle(spec, `v_ps_${state.nextId++}`, `${spec.codePrefix}-${coachNumber++}`, true, i === 0));
      // The KuMoHa faces Kameyama, including when the set runs north in reverse.
      const motorLeads = state.map.trafficProfile?.clockface !== 'kansai' || entryComp.edge.code !== 'M8';
      vehicles.forEach((v, i) => configurePassengerUnit(v, i, vehicles.length, setNumber, motorLeads));
    } else {
      const fSpec = rsPreset.freightByCargo.general;
      const altSpec = rsPreset.freightByCargo.coal;
      for (let i = 0; i < 3; i++) {
        const chosen = i % 2 === 0 ? fSpec : altSpec;
        vehicles.push({
          id: `v_th_${state.nextId++}`,
          code: `${chosen.codePrefix}-${601 + i}`,
          modelId: chosen.modelId,
          kind: chosen.kind,
          length: chosen.length,
          width: chosen.width,
          color: chosen.color,
          cargoType: chosen.cargoType,
          cargoLoaded: true,
          isLocomotive: false,
          flipped: false,
        });
      }
    }
  }

  // Spawn nose cleanly 8m inside the portal edge; trailing cars extend virtually beyond the portal
  const headS = Math.max(
    2,
    Math.min(entryComp.length - 2, dir === 1 ? 8 : entryComp.length - 8)
  );
  for (const v of vehicles) setFreightLoad(v, v.cargoLoaded, state);
  const phys = computeConsistPhysics(vehicles, state);
  const maxSpeedMps = phys.structuralMaxSpeedMps;

  const consistId = `ext_c_${state.nextId++}`;
  const consist: Consist = {
    brakePrepState: 'ready', pipePressureKpa: 500,
    id: consistId,
    name: `${notice.trainNumber} ${notice.kind === 'through_pass' ? '过路' : notice.kind === 'inbound_dropoff' ? '到达' : '提货'}`,
    vehicles,
    chain: [{ edgeId: entryEdgeId, dir }],
    headS,
    speed: 0,
    maxSpeedMps,
    accelMps2: computeTractionAccelMps2(phys, 0),
    decelMps2: phys.serviceDecelMps2,
    tasks: [],
    activeRoute: null,
    aiState: 'idle',
    reversingTimerSec: 0,
    derailed: false,
    controlMode: 'external_ai',
    externalMission: {
      kind: notice.kind,
      tripId: notice.trip?.tripId,
      priorityRank: notice.trip?.route.priorityRank,
      platformStop: notice.trip?.stopTimes[1].stopBehavior === 'platform_dwell',
      pickupOrderIds: notice.pickupOrderIds,
      contractId: notice.contractId,
      targetYardEdgeId: notice.targetYardEdgeId,
      exitPortalNodeId: notice.exitPortalNodeId,
      targetConsistId: notice.targetConsistId,
      preferredCoupleEnd: notice.preferredCoupleEnd ?? 'auto',
      phase: 'entering_yard',
      trainNumber: notice.trainNumber,
      deadlineSec: notice.deadlineSec,
      scheduledAtSec: notice.spawnAtSec,
    },
  };

  state.consists.push(consist);
  notice.status = 'active';
  notice.consistId = consistId;

  // Assign initial autonomous mission task (strictly verify yard reachability, non-dead-end & fit!)
  if (consist.externalMission!.platformStop && notice.trip) {
    const path = servicePath(state.map, notice.trip);
    const id = path?.platform;
    const limits = id && platformLimits(state.map, id);
    const length = computeConsistLength(vehicles);
    if (!path || !id || !limits || limits.hi - limits.lo < length + 1) return null;
    notice.platformEdgeId = id;
    const stopS = (limits.lo + limits.hi + path.direction * length) / 2;
    helpers.enqueueTask(state, consistId, {
      type: 'move', targetEdgeId: id, targetS: stopS, label: '停靠 ' + getEdgeCode(state.map, id),
    });
    helpers.addLog(state, 'info', notice.trainNumber + ' 进站，停靠 ' + getEdgeCode(state.map, id));
  } else if (notice.kind === 'inbound_dropoff') {
    const preferred =
      notice.targetYardEdgeId &&
      isYardDeliveryEdge(state.map, notice.targetYardEdgeId) &&
      !isDeadEndTrack(state.map, notice.targetYardEdgeId)
        ? notice.targetYardEdgeId
        : undefined;
    const chosen = findReachableYardEdgeForConsist(state, consist, preferred, notice.id);
    if (chosen) {
      notice.targetYardEdgeId = chosen;
      consist.externalMission!.targetYardEdgeId = chosen;
      const yardCode = getEdgeCode(state.map, chosen);
      helpers.enqueueTask(state, consistId, {
        type: 'move',
        targetEdgeId: chosen,
        targetS: undefined,
        label: `进站甩车至 [${yardCode}]`,
      });
      helpers.addLog(
        state,
        'info',
        `干线列车 ${notice.trainNumber} 正在进站接近（拟入 ${yardCode}），请扳道岔并开放进站信号。`
      );
    } else {
      consist.waitReason = '目标股道不可达，请改派其他股道';
      helpers.addLog(
        state,
        'warn',
        `⚠ ${notice.trainNumber} 进站找不到可达的到发线，已停在进站区间等待站长改道。`
      );
    }
  } else if (notice.kind === 'outbound_pickup' && notice.targetConsistId) {
    const pref = notice.preferredCoupleEnd ?? 'auto';
    const endSuffix = pref === 'west' ? '（西端）' : pref === 'east' ? '（东端）' : '';
    helpers.enqueueTask(state, consistId, {
      type: 'couple',
      targetConsistId: notice.targetConsistId,
      preferredEnd: pref,
      label: `进站连挂待发车组${endSuffix}`,
    });
    helpers.addLog(
      state,
      'info',
      `干线提货机车 ${notice.trainNumber} 正在进站接近${endSuffix}，请排好进路并开放进站信号。`
    );
  } else if (notice.kind === 'through_pass') {
    const exitLbl =
      resolvePortalConnection(state.map, notice.exitPortalNodeId)?.label ??
      notice.exitPortalNodeId;
    helpers.enqueueTask(state, consistId, {
      type: 'dispatch',
      portalNodeId: notice.exitPortalNodeId,
      label: `正线直通至 ${exitLbl}`,
    });
    helpers.addLog(
      state,
      'info',
      `过路车 ${notice.trainNumber} 已进入进站区间，请开放正线信号放行。`
    );
  }

  // Assign realistic dynamic entry speed based on live signal/switch/obstacle braking clearance
  if (helpers.computeInitialEntrySpeed) {
    consist.speed = helpers.computeInitialEntrySpeed(state, consist);
  }

  return consist;
}

function stepPassenger(state: SimState, c: Consist, n: ExternalTrainNotice, trip: Trip, helpers: TimetableSimHelpers) {
  const stop = trip.stopTimes[1];
  const m = c.externalMission!;
  const lead = c.chain[0];
  const now = state.simTimeSec;
  if (!m.platformStop) {
    if (n.actualArrivalSec === undefined) {
      const edge = compileMapEdges(state.map)[lead.edgeId];
      const inStation = edge.edge.trackType === 'mainline' &&
        !getRailNetwork(state.map).boundary.has(lead.edgeId) && (edge.edge.passengerPlatform ||
          state.map.trafficProfile?.clockface !== 'kansai');
      if (inStation && (c.headS - edge.length / 2) * lead.dir >= 0) {
        n.actualArrivalSec = n.actualDepartureSec = now;
      }
    }
    return;
  }
  if (m.phase === 'entering_yard' && !c.tasks.length && !c.activeRoute && Math.abs(c.speed) < 0.05 &&
      n.platformEdgeId === lead.edgeId) {
    const limits = platformLimits(state.map, lead.edgeId);
    const tail = c.headS - lead.dir * computeConsistLength(c.vehicles);
    if (!limits || Math.min(c.headS, tail) < limits.lo || Math.max(c.headS, tail) > limits.hi) return;
    m.phase = 'servicing';
    n.actualArrivalSec = now;
    helpers.addLog(state, 'info', n.trainNumber + ' 停靠 ' + getEdgeCode(state.map, lead.edgeId) + '，开始上下客');
  }
  if (m.phase === 'servicing' && n.actualArrivalSec !== undefined) {
    const readyAt = Math.max(stop.scheduledDepartureSec, n.actualArrivalSec + stop.minDwellSec);
    m.serviceTimerSec = Math.max(0, readyAt - now);
    c.waitReason = now < n.actualArrivalSec + stop.minDwellSec ? '站台上下客' : '候发 · 等待计划时刻';
    if (now < readyAt) return;
    m.phase = 'departing';
    c.waitReason = undefined;
    const manual = matchingManualRoute(state, n, true);
    if (manual) manual.consistId = c.id;
    helpers.enqueueTask(state, c.id, { type: 'dispatch', portalNodeId: n.exitPortalNodeId, label: n.trainNumber + ' 客运出站' });
    state.dispatchTick = undefined;
  }
  if (m.phase === 'departing' && !c.dispatched && n.actualDepartureSec === undefined && Math.abs(c.speed) > 0.01) {
    n.actualDepartureSec = now;
  }
}

export function stepTimetable(
  state: SimState,
  dt: number,
  helpers: TimetableSimHelpers
): void {
  const profile = state.map.trafficProfile;
  const interval = profile?.throughTrainIntervalSec ?? 0;
  const clock = initServiceClock(state);
  const deferred = clock.deferredFreight;
  if (deferred && profile?.clockface && state.simTimeSec >= deferred.retryAt) {
    const reason = freightPressure(state);
    if (reason) {
      deferred.retryAt = state.simTimeSec + FREIGHT_RETRY_SEC;
      deferred.reason = reason;
    } else {
      const trip = clockfaceTrip(state, deferred.slot, state.simTimeSec);
      scheduleExternalTrain(state, { kind: 'through_pass', label: trip.route.shortName,
        trip, automaticService: true, requireManualClearance: false });
      if (--deferred.count === 0) clock.deferredFreight = undefined;
      else {
        deferred.slot = nextFreightSlot(deferred.slot);
        deferred.retryAt = state.simTimeSec + FREIGHT_RETRY_SEC;
        deferred.reason = '分批接入顺延货车';
      }
    }
  }
  if (interval > 0 && state.simTimeSec >= state.nextThroughTrainSec) {
    if (profile?.clockface) {
      const slot = clock.sequence++;
      const trip = clockfaceTrip(state, slot, state.nextThroughTrainSec);
      state.nextThroughTrainSec = nextServiceTime(state.nextThroughTrainSec, interval);
      const freight = trip.route.serviceClass === 'mainline_freight';
      const reason = freight && freightPressure(state);
      const old = state.externalTrains.find((n) => n.automaticService && n.status === 'scheduled' &&
        n.trip?.route.routeId === trip.route.routeId && n.entryPortalNodeId === trip.entryPortalNodeId);
      if (freight && (reason || old || clock.deferredFreight)) {
        // A cursor and count preserve every postponed slot in bounded space.
        // Keep the passenger clock independent of the freight retry time.
        if (clock.deferredFreight) clock.deferredFreight.count++;
        else {
          clock.deferredFreight = { slot, count: 1, retryAt: state.simTimeSec + FREIGHT_RETRY_SEC,
            reason: reason || '同向货车尚未接入' };
          helpers.addLog(state, 'info', clock.deferredFreight.reason + '，常规货运顺延');
        }
      } else {
        if (old) {
          finishTrip(state, old, true);
          old.status = 'completed';
          old.admissionHoldReason = '站外未接入 · 后续班次接替';
          helpers.addLog(state, 'warn', old.trainNumber + ' 站外未接入，已记录缺班');
          trimCompletedTrains(state);
        }
        scheduleExternalTrain(state, { kind: 'through_pass', label: trip.route.shortName,
          trip, automaticService: true, requireManualClearance: false });
      }
    } else {
      const passenger = Boolean(profile?.allowPassengerThrough) && state.nextId % 3 === 0;
      if (!passenger && freightPressure(state)) state.nextThroughTrainSec = state.simTimeSec + FREIGHT_RETRY_SEC;
      else {
        state.nextThroughTrainSec = state.simTimeSec + interval;
        spawnTestThroughTrain(state, passenger, (level, msg) => helpers.addLog(state, level, msg));
      }
    }
  }

  const wakeAt = (n: ExternalTrainNotice) => n.retryAtSec ?? n.spawnAtSec;
  const due = state.externalTrains.filter((n) => n.status === 'scheduled' && wakeAt(n) <= state.simTimeSec);
  due.sort((a, b) => rank(b) - rank(a) || wakeAt(a) - wakeAt(b));
  for (const notice of due) {
    if (notice.status !== 'scheduled') continue; // already admitted by a peer's wake-up
    const check = pickupPrecheck(state, notice);
    if (check.reason) {
      notice.status = 'awaiting_clearance';
      notice.admissionHoldReason = check.reason;
      continue;
    }
    if (check.target) notice.targetConsistId = check.target.id;
    const adm = checkAdmission(state, notice);
    if (!adm.allowed) {
      notice.admissionHoldReason = adm.reason ?? '入口走廊占用，站外待进';
      notice.retryAtSec = state.simTimeSec + 2;
      continue;
    }
    notice.admissionHoldReason = undefined;
    if (!spawnExternalConsist(state, notice, helpers, true)) {
      notice.retryAtSec = state.simTimeSec + 2;
    }
  }

  for (const notice of state.externalTrains) {
    if (notice.status === 'completed' || !notice.trip || !notice.isPassenger) continue;
    const previous = notice.delayPenalty;
    updateTripDelay(state, notice);
    if (!previous && notice.delayPenalty) helpers.addLog(state, 'warn', notice.trainNumber + ' 超过准点宽限，开始计扣客运延误');
  }

  // 3. Advance external AI train mission state machines
  const portalThroatEdges = getRailNetwork(state.map).boundary;
  for (const consist of [...state.consists]) {
    if (consist.dispatched || consist.derailed) continue;
    if (consist.controlMode !== 'external_ai' || !consist.externalMission) continue;
    const mission = consist.externalMission;

    if (mission.tripId && mission.kind === 'through_pass') {
      const notice = state.externalTrains.find((n) => n.consistId === consist.id);
      if (notice?.trip && notice.isPassenger) stepPassenger(state, consist, notice, notice.trip, helpers);
      continue;
    }
    if (mission.kind === 'inbound_dropoff') {
      if (mission.phase === 'entering_yard' && consist.tasks.length === 0 && Math.abs(consist.speed) < 0.1) {
        // STRICT ARRIVAL GUARD: NEVER uncouple on a portal throat edge or before physically entering a yard track!
        const onPortalThroat = consist.chain.some((seg) => portalThroatEdges.has(seg.edgeId));
        const reachedTarget = Boolean(
          mission.targetYardEdgeId &&
            consist.chain.some((seg) => seg.edgeId === mission.targetYardEdgeId)
        );
        const allOnYard = consist.chain.every((seg) =>
          isYardDeliveryEdge(state.map, seg.edgeId)
        );

        if (!onPortalThroat && (reachedTarget || allOnYard)) {
          cancelRoutesForConsist(state, consist.id);
          mission.phase = 'servicing';
          mission.serviceTimerSec = CUT_SEC;
          const count = consist.vehicles.filter((v) => !v.isLocomotive).length;
          if (count) helpers.startFreightCut(state, consist, count);
        } else {
          // Throttle automatic fallback re-routing every 2.0s simulation time
          const lastRetry = consist.lastInboundRetrySec ?? -999;
          if (state.simTimeSec < lastRetry || state.simTimeSec - lastRetry >= 2.0) {
            consist.lastInboundRetrySec = state.simTimeSec;
            const notice = state.externalTrains.find((n) => n.consistId === consist.id);
            const fallbackEdge = findReachableYardEdgeForConsist(
              state,
              consist,
              mission.targetYardEdgeId,
              notice?.id
            );
            if (fallbackEdge && !onPortalThroat) {
              // Avoid looping endlessly if consist is already stuck off-yard and can't move
              mission.targetYardEdgeId = fallbackEdge;
              if (notice) notice.targetYardEdgeId = fallbackEdge;
              consist.waitReason = undefined;
              const code = getEdgeCode(state.map, fallbackEdge);
              helpers.enqueueTask(state, consist.id, {
                type: 'move',
                targetEdgeId: fallbackEdge,
                targetS: undefined,
                label: `改派进站甩车至 [${code}]`,
              });
              helpers.addLog(
                state,
                'info',
                `${consist.name} 自动改派至可达股道 [${code}] 甩车。`
              );
            } else if (fallbackEdge && fallbackEdge !== mission.targetYardEdgeId) {
              mission.targetYardEdgeId = fallbackEdge;
              if (notice) notice.targetYardEdgeId = fallbackEdge;
              consist.waitReason = undefined;
              const code = getEdgeCode(state.map, fallbackEdge);
              helpers.enqueueTask(state, consist.id, {
                type: 'move',
                targetEdgeId: fallbackEdge,
                targetS: undefined,
                label: `改派进站甩车至 [${code}]`,
              });
              helpers.addLog(
                state,
                'info',
                `${consist.name} 原股道不可达，已自动改派至 [${code}]。`
              );
            } else {
              consist.waitReason = '目标股道不可达，请改派其他股道';
            }
          }
        }
      } else if (mission.phase === 'servicing') {
        const count = consist.vehicles.filter((v) => !v.isLocomotive).length;
        if (count && !consist.pendingCut) helpers.startFreightCut(state, consist, count);
        mission.serviceTimerSec = consist.pendingCut
          ? Math.max(0, consist.pendingCut.finish - state.simTimeSec)
          : Math.max(0, (mission.serviceTimerSec ?? 0) - dt);
        if (!count && mission.serviceTimerSec < 1e-8) {
          cancelRoutesForConsist(state, consist.id);
          mission.phase = 'departing';
          const fallbackPortal = pickPortalPair(state.map, state.nextId).exitPortalNodeId;
          const exitPortal = resolveClearExitPortal(
            state,
            consist,
            mission.exitPortalNodeId || fallbackPortal,
            helpers
          );
          const exitLbl =
            resolvePortalConnection(state.map, exitPortal)?.label ?? exitPortal;
          helpers.enqueueTask(state, consist.id, {
            type: 'dispatch',
            portalNodeId: exitPortal,
            label: `单机出站至 ${exitLbl}`,
          });
          helpers.addLog(
            state,
            'info',
            `${consist.name} 已完成甩车，请求开放出站信号离场。`
          );
        }
      }
    } else if (mission.kind === 'outbound_pickup') {
      if (mission.phase === 'entering_yard') {
        const freightCount = consist.vehicles.filter((v) => !v.isLocomotive).length;
        if (freightCount > 0 && consist.tasks.length === 0 && Math.abs(consist.speed) < 0.1) {
          cancelRoutesForConsist(state, consist.id);
          mission.phase = 'servicing';
          mission.serviceTimerSec = consist.charging?.seconds ?? 1;
        } else if (freightCount === 0) {
          const target = findPickupTarget(state, mission);
          const contract = state.contracts.find((c) => c.id === mission.contractId);
          const reassembling = target
            ? target.vehicles.some((v) => v.isLocomotive) || Math.abs(target.speed) > 0.05
            : contract && state.consists.some((c) => !c.dispatched &&
                c.vehicles.some((v) => contract.vehicleIds.includes(v.id)));
          if (reassembling) {
            if (consist.activeRoute) cancelRoutesForConsist(state, consist.id);
            consist.tasks = [];
            consist.activeRoute = null;
            consist.waitReason = '待提车列正在重编';
            continue;
          }
          if (mission.awaitingHazmatFix && target) {
            const ends = pickupEnds(target, compileMapEdges(state.map), state.map.signalSystem, consist.vehicles);
            const side = mission.blockedPickupEnd ?? mission.preferredCoupleEnd ?? 'auto';
            if (side === 'auto' ? !ends.east.valid && !ends.west.valid : !ends[side].valid) {
              consist.aiState = 'waiting_obstacle';
              consist.waitReason = '待垫隔离车';
              continue;
            }
            mission.awaitingHazmatFix = false;
            mission.blockedPickupEnd = undefined;
            mission.hazmatBlockedReason = undefined;
            if (contract) contract.hazmatWarning = undefined;
          }
          if (!target || target.id !== mission.targetConsistId ||
              (consist.tasks.length === 0 && Math.abs(consist.speed) < 0.1)) {
            if (target) {
              if (consist.waitReason === '无可行路径' &&
                  state.simTimeSec - (consist.lastRerouteAtSec ?? -99) < 2) continue;
              consist.lastRerouteAtSec = state.simTimeSec;
              mission.targetConsistId = target.id;
              const notice = state.externalTrains.find((n) => n.consistId === consist.id);
              if (notice) notice.targetConsistId = target.id;
              cancelRoutesForConsist(state, consist.id);
              consist.tasks = [];
              consist.activeRoute = null;
              consist.waitReason = undefined;
              const pref = mission.preferredCoupleEnd ?? 'auto';
              const endSuffix = pref === 'west' ? '（西端）' : pref === 'east' ? '（东端）' : '';
              helpers.enqueueTask(state, consist.id, {
                type: 'couple',
                targetConsistId: target.id,
                preferredEnd: pref,
                label: `改挂待发车组${endSuffix}`,
              });
              helpers.addLog(
                state,
                'info',
                `${consist.name} 原连挂目标已变动，自动改挂 ${target.name}。`
              );
            } else {
              cancelRoutesForConsist(state, consist.id);
              consist.tasks = [];
              consist.activeRoute = null;
              consist.waitReason = undefined;
              for (const o of state.contracts) {
                if (o !== contract && !mission.pickupOrderIds?.includes(o.id)) continue;
                o.pickupCalled = false;
                o.hazmatWarning = undefined;
              }
              mission.awaitingHazmatFix = false;
              mission.hazmatBlockedReason = undefined;
              mission.blockedPickupEnd = undefined;
              mission.phase = 'departing';
              const fallbackPortal = pickPortalPair(state.map, state.nextId).exitPortalNodeId;
              const exitPortal = resolveClearExitPortal(
                state,
                consist,
                mission.exitPortalNodeId || fallbackPortal,
                helpers
              );
              const exitLbl =
                resolvePortalConnection(state.map, exitPortal)?.label ?? exitPortal;
              helpers.enqueueTask(state, consist.id, {
                type: 'dispatch',
                portalNodeId: exitPortal,
                label: `目标车组消失，单机离场至 ${exitLbl}`,
              });
              helpers.addLog(
                state,
                'warn',
                `⚠ ${consist.name} 待挂目标车组已消失，自动转为单机离场。`
              );
            }
          }
        }
      } else if (mission.phase === 'servicing') {
        if (consist.charging) {
          mission.serviceTimerSec = Math.max(0, consist.charging.start + consist.charging.seconds - state.simTimeSec);
          continue;
        }
        mission.serviceTimerSec = (mission.serviceTimerSec ?? 0) - dt;
        if (mission.serviceTimerSec <= 0) {
          const hazmat = validateHazmatFormation(consist.vehicles, state.map.signalSystem);
          if (!hazmat.valid) {
            mission.serviceTimerSec = 0;
            if (mission.awaitingHazmatFix) continue;
            mission.hazmatBlockedReason = hazmat.reason;
            mission.awaitingHazmatFix = true;
            consist.waitReason = hazmat.reason;
            if (mission.contractId) {
              const contract = state.contracts.find((c) => c.id === mission.contractId);
              if (contract) contract.hazmatWarning = hazmat.reason;
            }
            helpers.addLog(state, 'warn', `⚠ ${consist.name} 拒绝发车：${hazmat.reason}`);
          } else {
            mission.hazmatBlockedReason = undefined;
            mission.awaitingHazmatFix = false;
            if (mission.contractId) {
              const contract = state.contracts.find((c) => c.id === mission.contractId);
              if (contract) contract.hazmatWarning = undefined;
            }
            cancelRoutesForConsist(state, consist.id);
            mission.phase = 'departing';
            const fallbackPortal = pickPortalPair(state.map, state.nextId).exitPortalNodeId;
            const exitPortal = resolveClearExitPortal(
              state,
              consist,
              mission.exitPortalNodeId || fallbackPortal,
              helpers
            );
            const exitLbl =
              resolvePortalConnection(state.map, exitPortal)?.label ?? exitPortal;
            helpers.enqueueTask(state, consist.id, {
              type: 'dispatch',
              portalNodeId: exitPortal,
              label: `牵引外发至 ${exitLbl}`,
            });
            helpers.addLog(
              state,
              'info',
              `${consist.name} 已挂车并校验通过，请求开放出站信号发车！`
            );
          }
        }
      }
    }
  }
}

export function recallBlockedExternalLoco(
  state: SimState,
  consistId: string,
  helpers: TimetableSimHelpers
): boolean {
  const consist = state.consists.find(
    (c) => c.id === consistId && c.controlMode === 'external_ai'
  );
  if (!consist || !consist.externalMission) return false;
  const freightCount = consist.vehicles.filter((v) => !v.isLocomotive).length;
  if (freightCount > 0) {
    helpers.uncoupleFreightFromLoco(state, consist, freightCount);
  }
  const contractId = consist.externalMission.contractId;
  for (const id of consist.externalMission.pickupOrderIds ?? (contractId ? [contractId] : [])) {
    const contract = state.contracts.find((c) => c.id === id);
    if (contract) {
      contract.pickupCalled = false;
      contract.hazmatWarning = undefined;
    }
  }
  consist.externalMission.hazmatBlockedReason = undefined;
  consist.externalMission.blockedPickupEnd = undefined;
  consist.externalMission.awaitingHazmatFix = false;
  cancelRoutesForConsist(state, consist.id);
  consist.externalMission.phase = 'departing';
  consist.waitReason = undefined;
  helpers.enqueueTask(state, consist.id, {
    type: 'dispatch',
    portalNodeId: consist.externalMission.exitPortalNodeId,
    label: '单机退回干线',
  });
  helpers.addLog(state, 'info', `${consist.name} 已摘挂货车并准备单机离场，请重新编组隔离车后再呼叫提货。`);
  return true;
}

export function handleExternalConsistDispatched(
  state: SimState,
  consist: Consist,
  helpers: TimetableSimHelpers
): void {
  const mission = consist.externalMission;
  const notice = state.externalTrains.find((n) => n.consistId === consist.id);
  if (notice) {
    finishTrip(state, notice);
    notice.actualExitSec = state.simTimeSec;
    notice.status = 'completed';
  }

  if (mission?.kind === 'outbound_pickup' && mission.contractId) {
    const formation = evaluateBlockOrder(consist.vehicles, state.map.signalSystem);
    for (const id of mission.pickupOrderIds ?? [mission.contractId]) {
      const contract = state.contracts.find((c) => c.id === id);
      if (contract?.vehicleIds.length && contract.vehicleIds.every((vid) =>
        consist.vehicles.some((v) => v.id === vid))) {
        helpers.settleContract(state, id, formation);
      } else if (contract) contract.pickupCalled = false;
    }
  } else if (mission?.kind === 'through_pass') {
    const passenger = !!notice?.trip && notice.isPassenger;
    const onTime = passenger ? (notice.delaySec ?? 0) <= delayGraceSec :
      mission.deadlineSec === undefined || state.simTimeSec <= mission.deadlineSec;
    const fee = passenger || onTime ? 2500 : -500;
    postLedger(state, fee > 0 ? 'transitFee' : 'lateCost', fee, mission.trainNumber ?? consist.name);
    const result = onTime ? '准点通过 +¥2,500' : passenger ?
      '通过 +¥2,500 · 延误已计扣 ¥' + notice.delayPenalty : '晚点扣费 -¥500';
    helpers.addLog(state, onTime ? 'info' : 'warn', '过路车 ' + mission.trainNumber + ' ' + result);
  }

  // Retire the physical body only after the tail has cleared.
  state.consists = state.consists.filter((c) => c.id !== consist.id);
  trimCompletedTrains(state);
}

function trimCompletedTrains(state: SimState) {
  const activeNotices = state.externalTrains.filter((n) => n.status !== 'completed');
  const doneNotices = state.externalTrains.filter((n) => n.status === 'completed');
  if (doneNotices.length > MAX_COMPLETED_TRAINS) {
    // An early request can leave much later than newer requests.
    doneNotices.sort((a, b) => (a.actualExitSec ?? 0) - (b.actualExitSec ?? 0));
    state.externalTrains = [
      ...activeNotices,
      ...doneNotices.slice(doneNotices.length - MAX_COMPLETED_TRAINS),
    ];
  }
}
