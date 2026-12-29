// Pure headless microcomputer interlocking & route locking (ZERO React / DOM / Canvas imports).
// Stage 0: manual throw, no protection.
// Stage 1: track circuit occupancy highlighting & occupied switch locking.
// Stage 2: origin-to-destination one-click route setting, hostile route exclusion,
//          switch locking, auto-signal open/drop, and auto-release after train clears.

import {
  Consist,
  RouteStep,
  ConsistGeometrySnapshot,
  LockedRoute,
  RouteConflictInfo,
  RouteSectionStatus,
  RouteSetResult,
  SignalAspect,
  SimState,
  SignalDef,
  RoutePosition,
  YardMapData,
} from './types';
import { YOKKAICHI_44 } from './yokkaichi';
import { isPreparing } from './brakes';
import { canAutomate, routeAtBoundary } from './simCoreBridge';
import { forgetPassage, syncRailOccupancy, syncSectionalRelease } from './railLedger';
import {
  activeIndex, driveSwitch, nodeRoutes, pairedEdge, positionIndex, transitionRoute, TURNOUT_STANDARDS,
} from './trackwork';
import {
  clearanceBlocked, coversDerailer, facilityIndex, lockDerailers, routeDerailers, syncDerailers,
} from './facilities';
import {
  buildMapLookups,
  getEdgeCode,
  getEntryNodeId,
  getExitNodeId,
  getFouledNodeMap,
  getLegalNextEdges,
  getNodeEdgeDir,
  getRouteLockedEdgeIds,
  requiredSwitchPositionForTransition,
  resolveCrossingNextEdge,
} from './topology';
import {
  compileMapEdges,
  computeConsistLength,
  evaluateConsistGeometry,
} from './geometry';

function computeLiveGeos(state: SimState): Record<string, ConsistGeometrySnapshot> {
  const compiled = compileMapEdges(state.map);
  const out: Record<string, ConsistGeometrySnapshot> = {};
  for (const c of state.consists) {
    if (c.dispatched) continue;
    out[c.id] = evaluateConsistGeometry(c, compiled);
  }
  return out;
}
import {
  checkCorridorAccessForSteps,
  getCorridorTopology,
  isSafeRefugeEdge,
} from './corridorControl';

export interface RoutePathResult {
  edgeIds: string[];
  switchPositions: Record<string, RoutePosition>;
  crossingNodeIds: string[];
  switchEdgePairs: Record<string, [string, string]>;
  crossingEdgePairs: Record<string, [string, string]>;
}

/**
 * Pure sectional-release helpers (backward-compatible with legacy saves missing `sectionStates`).
 */
export function getRouteSectionStatus(
  route: LockedRoute,
  edgeId: string
): RouteSectionStatus {
  return route.sectionStates?.[edgeId] ?? 'pending';
}

export { getRouteLockedEdgeIds };

export function isRouteSwitchActive(route: LockedRoute, switchId: string): boolean {
  if (!(switchId in route.switchPositions)) return false;
  const pair = route.switchEdgePairs?.[switchId];
  if (pair && route.sectionStates) {
    return route.sectionStates[pair[0]] !== 'cleared';
  }
  return true;
}

export function isRouteCrossingActive(route: LockedRoute, crossingId: string): boolean {
  if (!route.crossingNodeIds?.includes(crossingId)) return false;
  const pair = route.crossingEdgePairs?.[crossingId];
  if (pair && route.sectionStates) {
    return route.sectionStates[pair[0]] !== 'cleared';
  }
  return true;
}

/**
 * Forward-only BFS (no switchbacks) from an origin signal along its governed direction
 * to a destination edge.
 */
export function findRouteEdgesBetween(
  map: YardMapData,
  originSignalId: string,
  destEdgeId: string
): RoutePathResult | null {
  const sigDef = map.signals.find((s) => s.id === originSignalId);
  if (!sigDef) return null;
  if (sigDef.edgeId === destEdgeId) {
    return {
      edgeIds: [sigDef.edgeId],
      switchPositions: {},
      crossingNodeIds: [],
      switchEdgePairs: {},
      crossingEdgePairs: {},
    };
  }

  const lookups = buildMapLookups(map);
  interface QNode {
    edgeId: string;
    dir: 1 | -1;
    edgeIds: string[];
    switches: Record<string, RoutePosition>;
    crossings: string[];
    switchPairs: Record<string, [string, string]>;
    crossingPairs: Record<string, [string, string]>;
  }

  const visited = new Set<string>([`${sigDef.edgeId}|${sigDef.direction}`]);
  const queue: QNode[] = [
    {
      edgeId: sigDef.edgeId,
      dir: sigDef.direction,
      edgeIds: [sigDef.edgeId],
      switches: {},
      crossings: [],
      switchPairs: {},
      crossingPairs: {},
    },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const options = getLegalNextEdges(map, cur.edgeId, cur.dir, lookups);
    for (const opt of options) {
      const key = `${opt.edgeId}|${opt.dir}`;
      if (visited.has(key)) continue;
      const nextSwitches = { ...cur.switches };
      const nextCrossings = [...cur.crossings];
      const nextSwitchPairs = { ...cur.switchPairs };
      const nextCrossingPairs = { ...cur.crossingPairs };
      const viaNode = lookups.nodeMap.get(opt.viaNodeId);
      if (viaNode?.kind === 'switch') {
        const req = requiredSwitchPositionForTransition(
          viaNode,
          cur.edgeId,
          opt.edgeId
        );
        if (req && nextSwitches[viaNode.id] && nextSwitches[viaNode.id] !== req) continue;
        if (req) {
          nextSwitches[viaNode.id] = req;
          nextSwitchPairs[viaNode.id] = [cur.edgeId, opt.edgeId];
        }
      } else if (viaNode?.kind === 'crossing') {
        nextCrossings.push(viaNode.id);
        nextCrossingPairs[viaNode.id] = [cur.edgeId, opt.edgeId];
      }

      visited.add(key);
      const nextEdgeIds = [...cur.edgeIds, opt.edgeId];
      if (opt.edgeId === destEdgeId) {
        return {
          edgeIds: nextEdgeIds,
          switchPositions: nextSwitches,
          crossingNodeIds: nextCrossings,
          switchEdgePairs: nextSwitchPairs,
          crossingEdgePairs: nextCrossingPairs,
        };
      }
      queue.push({
        edgeId: opt.edgeId,
        dir: opt.dir,
        edgeIds: nextEdgeIds,
        switches: nextSwitches,
        crossings: nextCrossings,
        switchPairs: nextSwitchPairs,
        crossingPairs: nextCrossingPairs,
      });
    }
  }

  return null;
}

export function isSwitchLockedByRoute(state: SimState, nodeId: string): boolean {
  for (const r of state.lockedRoutes) {
    if (isRouteSwitchActive(r, nodeId)) return true;
  }
  return false;
}

// Manual routes on the 44-mast layout can span several controlled masts.
// The receiving track's exit belongs to the next route. Intermediate
// automatic blocks continue to follow track occupancy independently.
function manualMasts(map: YardMapData, path: string[], origin: SignalDef) {
  const { edgeMap, nodeMap, signalsByEdgeDir } = buildMapLookups(map);
  const ids = [origin.id];
  let dir = origin.direction;
  for (let i = 0; i < path.length; i++) {
    const edge = edgeMap.get(path[i])!;
    const exit = getExitNodeId(edge, dir);
    const terminal = i === path.length - 1;
    if (terminal && nodeMap.get(exit)?.kind !== 'portal') break;
    for (const f of signalsByEdgeDir.get(edge.id + '|' + dir) ?? []) {
      if (i === 0 && (f.s - origin.s) * dir <= 0) continue;
      if (f.kind === origin.kind && !isAutomaticBlock(f)) ids.push(f.id);
    }
    if (!terminal) dir = getNodeEdgeDir(edgeMap.get(path[i+1])!, exit);
  }
  return ids;
}

// Only an aligned continuation may start in another route's last section.
function continuesRoute(map: YardMapData, route: LockedRoute, origin: SignalDef) {
  const before = route.edgeIds.at(-2);
  if (!before || route.edgeIds.at(-1) !== origin.edgeId) return false;
  const { edgeMap } = buildMapLookups(map);
  const incoming = edgeMap.get(before)!;
  const shared = edgeMap.get(origin.edgeId)!;
  const entry = getEntryNodeId(shared, origin.direction);
  return incoming.fromNodeId === entry || incoming.toNodeId === entry;
}

export function setInterlockedRoute(
  state: SimState,
  originSignalId: string,
  destEdgeId: string,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void,
  geos?: Record<string, ConsistGeometrySnapshot>
): { ok: boolean; route?: LockedRoute; reason?: string } {
  if (state.interlockingMode !== 'stage2_interlocking') {
    const reason = '需先升级解锁「阶段 2 · 微机联锁」方可使用一键排进路';
    logFn?.('warn', reason);
    return { ok: false, reason };
  }

  const sigDef = state.map.signals.find((s) => s.id === originSignalId);
  if (!sigDef) return { ok: false, reason: '始端信号机不存在' };
  const destEdge = state.map.edges.find((e) => e.id === destEdgeId);
  if (!destEdge) return { ok: false, reason: '终端股道不存在' };

  const enhanced = state.map.id === YOKKAICHI_44;
  if (enhanced && (isAutomaticBlock(sigDef) || sigDef.edgeId === destEdgeId)) {
    const reason = isAutomaticBlock(sigDef) ? '自动闭塞信号不能作为手排始端' : '请选择始端信号前方的另一条股道';
    logFn?.('warn', reason);
    return { ok: false, reason };
  }
  const found = findRouteEdgesBetween(state.map, originSignalId, destEdgeId);
  if (!found) {
    const reason = `无法从 ${sigDef.name} 顺向排列进路至 [${destEdge.code}]`;
    logFn?.('warn', reason);
    return { ok: false, reason };
  }

  // Physical occupancy & fouling-point protection on candidate route before locking/throwing switches
  const liveGeos = geos ?? computeLiveGeos(state);
  const occupiedNodes = new Set<string>();
  for (const snap of Object.values(liveGeos)) {
    for (const nid of snap.occupiedNodeIds) occupiedNodes.add(nid);
  }
  const fouledMap = getFouledNodeMap(state, liveGeos);
  const occupancy = buildOccupancy(liveGeos);
  for (let i = 0; i < found.edgeIds.length; i++) {
    const eid = found.edgeIds[i];
    if (clearanceBlocked(state, eid, undefined, undefined, liveGeos)) {
      return { ok: false, reason: '套线共享限界已经占用或锁闭' };
    }
    const occupied =
      i === 0
        ? downstreamOccupied(occupancy, sigDef)
        : edgeOccupied(occupancy, eid);
    if (occupied) {
      const reason = `前方区段 [${getEdgeCode(state.map, eid)}] 有车占用，无法排列进路`;
      logFn?.('warn', reason);
      return { ok: false, reason };
    }
  }
  for (const swId of Object.keys(found.switchPositions)) {
    if (occupiedNodes.has(swId) || (fouledMap.get(swId)?.foulingConsistIds.length ?? 0) > 0) {
      const reason = `道岔 ${swId} 被压占或警冲标侵限，无法排列进路`;
      logFn?.('warn', reason);
      return { ok: false, reason };
    }
  }
  for (const cid of found.crossingNodeIds) {
    if (occupiedNodes.has(cid) || (fouledMap.get(cid)?.foulingConsistIds.length ?? 0) > 0) {
      const reason = `平面交叉 ${cid} 被压占或警冲标侵限，无法排列进路`;
      logFn?.('warn', reason);
      return { ok: false, reason };
    }
  }

  // Hostile / conflicting route check (only considers active, un-cleared sections/switches/crossings)
  const candidateEdges = new Set(found.edgeIds.slice(1));
  const candidateSwitches = new Set(Object.keys(found.switchPositions));
  for (const existing of state.lockedRoutes) {
    if (existing.originSignalId === originSignalId) {
      const reason = `始端信号 ${sigDef.name} 已有锁闭进路`;
      logFn?.('warn', reason);
      return { ok: false, reason };
    }
    const existingActiveEdges = new Set(getRouteLockedEdgeIds(existing));
    if (enhanced && existingActiveEdges.has(sigDef.edgeId) && !continuesRoute(state.map, existing, sigDef)) {
      const reason = '敌对进路冲突：始端股道已被另一进路锁闭';
      logFn?.('warn', reason);
      return { ok: false, reason };
    }
    for (const eid of candidateEdges) {
      if (existingActiveEdges.has(eid)) {
        const reason = `敌对进路冲突：与进路「${existing.label}」重叠区段 ${getEdgeCode(state.map, eid)}！`;
        logFn?.('warn', reason);
        return { ok: false, reason };
      }
    }
    for (const swId of candidateSwitches) {
      if (isRouteSwitchActive(existing, swId)) {
        const reason = `敌对进路冲突：道岔 ${swId} 已被进路「${existing.label}」锁闭！`;
        logFn?.('warn', reason);
        return { ok: false, reason };
      }
    }
    if (found.crossingNodeIds.length > 0 && existing.crossingNodeIds?.length) {
      for (const cid of found.crossingNodeIds) {
        if (isRouteCrossingActive(existing, cid)) {
          const reason = `敌对进路冲突：平面交叉 ${cid} 已被进路「${existing.label}」占用锁闭！`;
          logFn?.('warn', reason);
          return { ok: false, reason };
        }
      }
    }
  }

  const derailerIds = routeDerailers(state.map, found.edgeIds, sigDef.s, sigDef.direction);
  if (derailerIds.some((id) => state.derailers[id]?.lockedBy)) {
    return { ok: false, reason: '脱轨器已被其他进路锁闭' };
  }
  // Align switches along the route using continuous bladePos animation obeying throwDurationSec
  for (const [swId, reqPos] of Object.entries(found.switchPositions)) {
    const sw = state.switches[swId];
    if (!sw) continue;
    const node = buildMapLookups(state.map).nodeMap.get(swId)!;
    driveSwitch(sw, nodeRoutes(node).length, positionIndex(reqPos));
  }

  const sectionStates: Record<string, RouteSectionStatus> = {};
  for (const eid of found.edgeIds) {
    sectionStates[eid] = 'pending';
  }

  const route: LockedRoute = {
    id: `route_${state.nextId++}`,
    originSignalId,
    ...(enhanced && { governedSignalIds: manualMasts(state.map, found.edgeIds, sigDef) }),
    destEdgeId,
    edgeIds: found.edgeIds,
    derailerIds,
    switchPositions: found.switchPositions,
    crossingNodeIds: found.crossingNodeIds,
    sectionStates,
    switchEdgePairs: found.switchEdgePairs,
    crossingEdgePairs: found.crossingEdgePairs,
    createdAtSec: state.simTimeSec,
    trainEntered: false,
    signalOpened: false,
    label: `${sigDef.name} → [${destEdge.code}]`,
  };
  state.lockedRoutes.push(route);
  lockDerailers(state, route);
  syncRailOccupancy(state, geos ?? computeLiveGeos(state));
  logFn?.('info', `✓ 已锁闭微机联锁进路：${route.label}`);
  return { ok: true, route };
}

// ===========================================================================
// Phase 4.2a: 4-Aspect Linked Automatic Signaling (red / yellow_diverging /
// yellow / yellow_green / green / white)
// ===========================================================================

export interface SignalAspectInfo {
  signalId: string;
  aspect: SignalAspect;
  speedLimitMps: number;
  speedLimitKmh: number | null; // null = follow line/stock speed (green)
  reason: string;
  shortLabel: string;
}

export function getSignalSpeedLimitMs(aspect: SignalAspect, divergingKmh: number = TURNOUT_STANDARDS[8].maxSpeedKmh): number {
  switch (aspect) {
    case 'red':
      return 0;
    case 'yellow_diverging':
      return divergingKmh / 3.6;
    case 'yellow':
      return 35 / 3.6;
    case 'yellow_green':
      return 65 / 3.6;
    case 'white':
      return 35 / 3.6;
    case 'green':
      return Infinity;
  }
}

function makeAspectInfo(
  signalId: string,
  aspect: SignalAspect,
  reason: string,
  shortLabel: string,
  divergingKmh?: number
): SignalAspectInfo {
  const speedLimitMps = getSignalSpeedLimitMs(aspect, divergingKmh);
  const speedLimitKmh = Number.isFinite(speedLimitMps)
    ? Math.round(speedLimitMps * 3.6)
    : null;
  return {
    signalId,
    aspect,
    speedLimitMps,
    speedLimitKmh,
    reason,
    shortLabel,
  };
}

// The 3.2f converter marks intermediate signals "… 闭" on both main and lead
// tracks. The presentation classifier also labels some controlled masts as
// block signals based on their surroundings, so do not infer authority from it.
export function isAutomaticBlock(sig: SignalDef): boolean {
  return sig.role === 'mainline_block' || (sig.role === undefined && /\s闭$/.test(sig.name));
}

export function routeSignalIds(route: LockedRoute): string[] {
  const ids = route.governedSignalIds ?? [];
  return route.originSignalId && !ids.includes(route.originSignalId)
    ? [route.originSignalId, ...ids]
    : ids;
}

function liveSignals(state: SimState, route: LockedRoute) {
  const { signalMap } = buildMapLookups(state.map);
  return routeSignalIds(route).filter((id) => {
    const def = signalMap.get(id);
    return !def || route.sectionStates?.[def.edgeId] !== 'cleared';
  });
}

function closeControlledSignals(state: SimState, ids: string[]): void {
  const { signalMap } = buildMapLookups(state.map);
  for (const id of ids) {
    const def = signalMap.get(id);
    const signal = state.signals[id];
    if (!signal || (def && isAutomaticBlock(def))) continue;
    signal.aspect = 'red';
    signal.commandedOpen = false;
  }
}

export const SIGNAL_EPSILON_M = 0.01;

function buildOccupancy(geos: Record<string, ConsistGeometrySnapshot>) {
  const byEdge = new Map<string, Array<{ id: string; sMin: number; sMax: number }>>();
  for (const geo of Object.values(geos)) {
    for (const span of geo.occupiedEdgeSpans) {
      const list = byEdge.get(span.edgeId) ?? [];
      list.push({ id: geo.consistId, sMin: span.sMin, sMax: span.sMax });
      byEdge.set(span.edgeId, list);
    }
  }
  return byEdge;
}

function edgeOccupied(
  occupancy: ReturnType<typeof buildOccupancy>,
  edgeId: string,
  minS = -Infinity,
  maxS = Infinity,
  exemptId?: string
): boolean {
  return occupancy.get(edgeId)?.some((span) =>
    span.id !== exemptId &&
    span.sMax > minS + SIGNAL_EPSILON_M &&
    span.sMin < maxS - SIGNAL_EPSILON_M
  ) ?? false;
}

function downstreamOccupied(
  occupancy: ReturnType<typeof buildOccupancy>,
  sig: SignalDef,
  ownerId?: string
): boolean {
  return occupancy.get(sig.edgeId)?.some((span) =>
    (!ownerId || span.id === ownerId) &&
    (sig.direction === 1 ? span.sMax > sig.s + SIGNAL_EPSILON_M : span.sMin < sig.s - SIGNAL_EPSILON_M)
  ) ?? false;
}

function createSignalContext(
  state: SimState,
  geos = computeLiveGeos(state),
  occupancy = buildOccupancy(geos),
  fouledMap = state.interlockingMode === 'stage0_manual' ? null : getFouledNodeMap(state, geos)
) {
  const routes = new Map<string, LockedRoute>();
  const guards = new Set<string>();
  for (const c of state.consists) {
    if (c.pbs?.stage === 'waiting' && c.pbs.guardId) guards.add(c.pbs.guardId);
  }
  if (state.interlockingMode === 'stage2_interlocking') {
    for (const route of state.lockedRoutes) {
      if (route.guardSignalId) guards.add(route.guardSignalId);
      if (!route.signalOpened) continue;
      for (const id of liveSignals(state, route)) routes.set(id, route);
    }
  }
  return { state, geos, occupancy, fouledMap, routes, guards, lookups: buildMapLookups(state.map) };
}

type SignalContext = ReturnType<typeof createSignalContext>;

// A vehicle waiting before a mast can already be inside the geometric
// clearance zone of its own switch. Only its approach side is outside the block.
function approachingConsist(ctx: SignalContext, sig: SignalDef): Consist | undefined {
  const route = ctx.routes.get(sig.id);
  let nearestId: string | undefined;
  let nearest = Infinity;
  for (const span of ctx.occupancy.get(sig.edgeId) ?? []) {
    const gap = sig.direction === 1 ? sig.s - span.sMax : span.sMin - sig.s;
    if (gap >= -SIGNAL_EPSILON_M && gap < nearest) {
      nearestId = span.id;
      nearest = gap;
    }
  }
  if (!nearestId || (route?.consistId && nearestId !== route.consistId)) return;
  const c = ctx.state.consists.find((item) => item.id === nearestId);
  if (!c?.activeRoute || c.derailed) return;
  const leg = c.activeRoute.legs[c.activeRoute.currentLegIndex];
  if (!leg) return;
  const geo = ctx.geos[c.id];
  const forward = leg.directionMode === 'forward';
  const edgeId = forward ? c.chain[0].edgeId : geo.tailEdgeId;
  const dir = forward ? c.chain[0].dir : -geo.tailDir;
  if (edgeId === sig.edgeId && dir === sig.direction) return c;
}

function getScopedExemptCoupleTarget(
  ctx: SignalContext,
  sig: SignalDef,
  edgeId: string,
  owner: Consist | undefined
): string | undefined {
  if (!owner) return;
  const { state, routes, geos, lookups } = ctx;
  const route = routes.get(sig.id);
  // Only a locked, low-speed shunt move can approach its own pickup cut
  // past an intermediate lead signal. Automatic mainline blocks stay absolute.
  if (isAutomaticBlock(sig)) {
    if (sig.kind !== 'shunt' || !route) return;
    const job = owner.tasks[0];
    const reservation = state.dispatch?.reservations.find((r) => r.agentId === owner.id);
    const permit = reservation?.contact;
    if (owner.externalMission?.kind !== 'outbound_pickup' &&
        (!permit || job?.type !== 'couple' || permit.occupantId !== job.targetConsistId ||
         permit.berthId !== edgeId || permit.direction !== reservation?.sections.at(-1)?.direction)) return;
  }
  if (state.interlockingMode === 'stage2_interlocking' &&
      (route?.consistId !== owner.id || route.destEdgeId !== edgeId)) return;
  // A normal mainline block cannot be used for a permissive coupling move.
  if (sig.kind === 'main' && lookups.edgeMap.get(edgeId)?.trackType === 'mainline') return;
  const task = owner.tasks[0];
  const plan = owner.activeRoute;
  if (task?.type !== 'couple' || !plan || plan.currentLegIndex !== plan.legs.length - 1) return;
  const leg = plan.legs[plan.currentLegIndex];
  if (leg.stopEdgeId !== edgeId) return;
  const sigIdx = leg.steps.findIndex((s) => s.edgeId === sig.edgeId && s.dir === sig.direction);
  if (sigIdx < 0 || (sigIdx === leg.steps.length - 1 && (leg.stopS - sig.s) * sig.direction < 0)) return;
  const target = state.consists.find((c) => c.id === task.targetConsistId);
  if (!target || target.dispatched || target.derailed || Math.abs(target.speed) > 0.05) return;
  if (geos[target.id]?.occupiedEdgeSpans.some((sp) => sp.edgeId === edgeId)) return target.id;
}

function evaluateSignal(
  ctx: SignalContext,
  sigDef: SignalDef,
  depth = 0
): SignalAspectInfo {
  const { state, lookups, occupancy, fouledMap } = ctx;
  const stored = state.signals[sigDef.id];
  const enforceOccupancy = state.interlockingMode !== 'stage0_manual';
  const automatic = enforceOccupancy && isAutomaticBlock(sigDef);
  const govRoute = ctx.routes.get(sigDef.id);
  const permitted = enforceOccupancy
    ? stored?.commandedOpen ?? (automatic || stored?.aspect !== 'red')
    : stored?.aspect !== 'red';
  if (!stored || !permitted || ctx.guards.has(sigDef.id)) {
    return makeAspectInfo(sigDef.id, 'red', '停止 · 信号关闭 · 限速 0 km/h', '红灯停止 · 限速 0 km/h');
  }
  if (state.interlockingMode === 'stage2_interlocking' && sigDef.kind === 'main' && !automatic && !govRoute) {
    return makeAspectInfo(sigDef.id, 'red', '停止 · 微机联锁无锁闭进路 · 限速 0 km/h', '红灯停止 · 无锁闭进路');
  }
  const stopAtShunt = state.interlockingMode === 'stage1_track_circuit' || sigDef.kind === 'shunt';
  const approach = enforceOccupancy ? approachingConsist(ctx, sigDef) : undefined;
  const plan = !automatic && sigDef.kind === 'shunt' ? approach?.activeRoute : null;
  const shuntLeg = plan?.legs[plan.currentLegIndex];
  let guidedApproach = false;

  let curEdgeId = sigDef.edgeId;
  let curDir: 1 | -1 = sigDef.direction;
  const startS = sigDef.s;
  let routeStepIdx = govRoute ? govRoute.edgeIds.indexOf(sigDef.edgeId) : -1;

  let divergingKmh = Infinity;
  let nextMainSig: SignalDef | null = null;
  let endsAtPortal = false;
  let endsAtStop = false;
  let blockOccupied = false;
  let switchMisaligned = false;
  const maxHops = lookups.edgeMap.size + 1;

  for (let hop = 0; hop < maxHops; hop++) {
    const edge = lookups.edgeMap.get(curEdgeId);
    if (!edge) break;

    // Look for the first downstream same-direction signal on curEdgeId.
    // In Stage 1 (no LockedRoute), stop the track-circuit protection scan at ANY signal
    // (main or shunt) so an occupied yard throat past a closed shunt signal never blocks
    // opening the entry signal into a free receiving track.
    const edgeSigs = lookups.signalsByEdgeDir.get(`${curEdgeId}|${curDir}`) ?? [];

    let foundOnEdge: SignalDef | null = null;
    for (const cand of edgeSigs) {
      if (cand.id === sigDef.id) continue;
      if (cand.kind !== 'main' && !stopAtShunt) continue;
      if (hop === 0) {
        const ahead = (cand.s - startS) * curDir > SIGNAL_EPSILON_M;
        if (!ahead) continue;
      }
      foundOnEdge = cand;
      break;
    }

    const atShuntStop = shuntLeg?.stopEdgeId === curEdgeId &&
      shuntLeg.steps.at(-1)?.dir === curDir &&
      (hop !== 0 || (shuntLeg.stopS - sigDef.s) * curDir >= 0);
    if (enforceOccupancy) {
      const start = hop === 0 ? startS : curDir === 1 ? -Infinity : Infinity;
      let end = foundOnEdge?.s ?? (curDir === 1 ? Infinity : -Infinity);
      if (atShuntStop && (end - shuntLeg.stopS) * curDir > 0) end = shuntLeg.stopS;
      const minS = Math.min(start, end);
      const maxS = Math.max(start, end);
      const devices = facilityIndex(state.map).byEdge.get(curEdgeId);
      if (devices?.some((d) => d.s >= minS && d.s <= maxS && state.derailers[d.id]?.position === 'engaged')) {
        return makeAspectInfo(sigDef.id, 'red', '停止 · 脱轨器上轨防护', '脱轨器未撤除');
      }
      if (clearanceBlocked(state, curEdgeId, approach?.id ?? govRoute?.consistId, govRoute?.id, ctx.geos)) {
        return makeAspectInfo(sigDef.id, 'red', '停止 · 套线共享限界占用', '套线占用');
      }
      if (edgeOccupied(occupancy, curEdgeId, minS, maxS)) {
        const exempt = getScopedExemptCoupleTarget(ctx, sigDef, curEdgeId, approach);
        if (!exempt || edgeOccupied(occupancy, curEdgeId, minS, maxS, exempt)) {
          blockOccupied = true;
          break;
        }
        guidedApproach = true;
      }
    }

    if (atShuntStop) break;
    if (foundOnEdge) {
      if (foundOnEdge.kind === 'main') {
        nextMainSig = foundOnEdge;
      } else {
        // Stage 1 hit a shunt signal bounding the receiving track block
        endsAtStop = true;
      }
      break;
    }

    const exitNodeId = getExitNodeId(edge, curDir);
    const exitNode = lookups.nodeMap.get(exitNodeId);
    if (!exitNode) break;

    if (exitNode.kind === 'portal') {
      endsAtPortal = true;
      break;
    }
    if (exitNode.kind === 'buffer') {
      endsAtStop = true;
      break;
    }

    // Decide next edge along LockedRoute or live switch alignment
    let nextEdgeId: string | null = null;
    if (govRoute && routeStepIdx >= 0) {
      if (routeStepIdx + 1 >= govRoute.edgeIds.length) {
        const destEdge = lookups.edgeMap.get(curEdgeId);
        if (destEdge) {
          const destExit = lookups.nodeMap.get(getExitNodeId(destEdge, curDir));
          if (destExit?.kind === 'portal') endsAtPortal = true;
          else endsAtStop = true;
        }
        break;
      }
      nextEdgeId = govRoute.edgeIds[routeStepIdx + 1];
      routeStepIdx += 1;
    } else if (exitNode.kind === 'switch') {
      const sw = state.switches[exitNode.id];
      const active = sw && !sw.moving ? nodeRoutes(exitNode)[activeIndex(sw)] : undefined;
      nextEdgeId = active ? pairedEdge(active, curEdgeId) ?? null : null;
      if (!nextEdgeId) switchMisaligned = enforceOccupancy;
    } else if (exitNode.kind === 'crossing') {
      nextEdgeId = resolveCrossingNextEdge(exitNode, curEdgeId);
    } else {
      const inc = lookups.nodeEdges.get(exitNode.id) ?? [];
      nextEdgeId = inc.find((e) => e.id !== curEdgeId)?.id ?? null;
    }

    if (!nextEdgeId) {
      endsAtStop = true;
      break;
    }

    if (exitNode.kind === 'switch') {
      const sw = state.switches[exitNode.id];
      const route = transitionRoute(exitNode, curEdgeId, nextEdgeId);
      if (!route || !sw || sw.moving || activeIndex(sw) !== route.index) {
        switchMisaligned = true;
        break;
      }
      if (route.kind === 'diverging') divergingKmh = Math.min(divergingKmh, route.maxSpeedKmh!);
    }

    // Fail-safe fouling-point check on traversed switch/crossing (Stage 1 & Stage 2)
    if (
      enforceOccupancy &&
      fouledMap &&
      (exitNode.kind === 'switch' || exitNode.kind === 'crossing')
    ) {
      const fEntry = fouledMap.get(exitNode.id);
      if (fEntry && fEntry.foulingConsistIds.length > 0) {
        const exempt = getScopedExemptCoupleTarget(ctx, sigDef, nextEdgeId, approach);
        const hasBlockingFouler = fEntry.foulingConsistIds.some((id) => {
          const edges = fEntry.consistEdges[id] ?? [];
          if (hop === 0 && id === approach?.id && edges.length === 1 && edges[0] === sigDef.edgeId &&
              !ctx.geos[id].occupiedNodeIds.includes(exitNode.id)) return false;
          return id !== exempt || !edges.length || edges.some((edgeId) => edgeId !== nextEdgeId);
        });
        if (exempt && fEntry.foulingConsistIds.includes(exempt)) guidedApproach = true;
        if (hasBlockingFouler) {
          blockOccupied = true;
          break;
        }
      }
    }

    const nextEdge = lookups.edgeMap.get(nextEdgeId);
    if (!nextEdge) break;
    curEdgeId = nextEdge.id;
    curDir = getNodeEdgeDir(nextEdge, exitNode.id);
  }

  if (switchMisaligned) {
    return makeAspectInfo(
      sigDef.id,
      'red',
      '停止 · 前方道岔未对位或扳动中 · 限速 0 km/h',
      '红灯停止 · 道岔未对位'
    );
  }
  if (blockOccupied) {
    return makeAspectInfo(
      sigDef.id,
      'red',
      '停止 · 本闭塞分区被占用或侵限 · 限速 0 km/h',
      '红灯停止 · 区段占用'
    );
  }
  if (sigDef.kind === 'shunt') {
    return makeAspectInfo(sigDef.id, 'white', '调车进行 · 瞭望运行 · 限速 35 km/h', '准许调车 · 限速 35 km/h');
  }
  if (Number.isFinite(divergingKmh)) {
    return makeAspectInfo(
      sigDef.id,
      'yellow_diverging',
      `侧股注意 · 经由道岔侧股 · 限速 ${divergingKmh} km/h`,
      `侧股黄闪 · 限速 ${divergingKmh} km/h`,
      divergingKmh
    );
  }

  if (guidedApproach) {
    return makeAspectInfo(sigDef.id, 'yellow', '连挂引导 · 限速 35 km/h', '连挂引导 · 限速 35 km/h');
  }
  // Two downstream aspects fully determine the four-aspect approach sequence.
  if (nextMainSig && depth < 2) {
    const nextInfo = evaluateSignal(ctx, nextMainSig, depth + 1);
    if (nextInfo.aspect === 'red') {
      return makeAspectInfo(
        sigDef.id,
        'yellow',
        `注意 · 前方 ${nextMainSig.name} 为红灯 · 限速 35 km/h`,
        '注意黄灯 · 限速 35 km/h'
      );
    }
    if (nextInfo.aspect === 'yellow' || nextInfo.aspect === 'yellow_diverging') {
      const hint =
        nextInfo.aspect === 'yellow_diverging' ? '前方第 2 闭塞侧股' : '前方第 2 闭塞红灯';
      return makeAspectInfo(
        sigDef.id,
        'yellow_green',
        `减速 · ${hint} · 限速 65 km/h`,
        '绿黄减速 · 限速 65 km/h'
      );
    }
    return makeAspectInfo(
      sigDef.id,
      'green',
      '进行 · 前方闭塞畅通 · 按区间限速通行',
      '进行绿灯 · 按区间限速'
    );
  }

  if (endsAtPortal) {
    return makeAspectInfo(
      sigDef.id,
      'green',
      '进行 · 直出干线区间 · 按区间限速通行',
      '进行绿灯 · 按区间限速'
    );
  }
  if (endsAtStop) {
    return makeAspectInfo(
      sigDef.id,
      'yellow',
      '注意 · 前方接近停靠终点/尽头车挡 · 限速 35 km/h',
      '注意黄灯 · 限速 35 km/h'
    );
  }
  return makeAspectInfo(
    sigDef.id,
    'green',
    '进行 · 前方闭塞畅通 · 按区间限速通行',
    '进行绿灯 · 按区间限速'
  );
}

export function getSignalAspect(
  state: SimState,
  signalId: string,
  geos?: Record<string, ConsistGeometrySnapshot>
): SignalAspectInfo {
  const sig = buildMapLookups(state.map).signalMap.get(signalId);
  if (!sig) return makeAspectInfo(signalId, 'red', '信号机不存在 · 限速 0 km/h', '红灯停止 · 限速 0 km/h');
  return evaluateSignal(createSignalContext(state, geos), sig);
}

export function computeAllSignalAspects(
  state: SimState,
  geos?: Record<string, ConsistGeometrySnapshot>,
  fouledMap?: ReturnType<typeof getFouledNodeMap>
): Record<string, SignalAspect> {
  const ctx = createSignalContext(state, geos, undefined, fouledMap);
  const result: Record<string, SignalAspect> = {};
  for (const sig of state.map.signals) result[sig.id] = evaluateSignal(ctx, sig).aspect;
  return result;
}

function syncSignalContext(ctx: SignalContext): void {
  const { state } = ctx;
  for (const def of state.map.signals) {
    const signal = state.signals[def.id];
    if (!signal) continue;
    if (state.interlockingMode !== 'stage0_manual') {
      signal.commandedOpen ??= isAutomaticBlock(def) || signal.aspect !== 'red';
    }
    const info = evaluateSignal(ctx, def);
    signal.aspect = info.aspect;
    signal.divergingSpeedKmh = info.aspect === 'yellow_diverging' ? info.speedLimitKmh! : undefined;
  }
}

export function syncAllSignalAspects(
  state: SimState,
  geos?: Record<string, ConsistGeometrySnapshot>
): void {
  syncSignalContext(createSignalContext(state, geos));
}

export function cancelInterlockedRoute(
  state: SimState,
  routeId: string,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): boolean {
  const idx = state.lockedRoutes.findIndex((r) => r.id === routeId);
  if (idx < 0) return false;
  if (state.consists.some((c) => c.id === state.lockedRoutes[idx].consistId && c.kick)) return false;
  if (state.map.id === YOKKAICHI_44 && state.lockedRoutes[idx].trainEntered) {
    logFn?.('warn', '列车已进入进路，等待车尾出清后自动解锁');
    return false;
  }
  const removed = state.lockedRoutes.splice(idx, 1)[0];
  if (removed.consistId) forgetPassage(state, removed.consistId);
  syncRailOccupancy(state, computeLiveGeos(state));
  closeControlledSignals(state, liveSignals(state, removed));
  syncDerailers(state);
  syncAllSignalAspects(state);
  logFn?.('info', `已人工解锁并取消进路：${removed.label}`);
  return true;
}

export function cancelRoutesForConsist(
  state: SimState,
  consistId: string
): void {
  if (state.consists.some((c) => c.id === consistId && c.kick)) return;
  forgetPassage(state, consistId);
  let removed = false;
  for (let i = state.lockedRoutes.length - 1; i >= 0; i--) {
    const r = state.lockedRoutes[i];
    if (r.consistId !== consistId) continue;
    state.lockedRoutes.splice(i, 1);
    removed = true;
    closeControlledSignals(state, liveSignals(state, r));
    if (r.derailerIds?.length) syncDerailers(state);
  }
  if (removed) syncRailOccupancy(state, computeLiveGeos(state));
}

export interface ConsistRouteOptions {
  pbsSteps?: RouteStep[];
  geos?: Record<string, ConsistGeometrySnapshot>;
  isARS?: boolean;
  silentOnConflict?: boolean;
  ensurePlanned?: () => boolean;
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

function collectSignalsForSteps(
  state: SimState,
  steps: Array<{ edgeId: string; dir: 1 | -1 }>,
  leadingS: number,
  stopEdgeId: string,
  stopS: number
): SignalDef[] {
  const result: SignalDef[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const isFirst = i === 0;
    const isLast = i === steps.length - 1;
    const matching = state.map.signals
      .filter((sig) => sig.edgeId === st.edgeId && sig.direction === st.dir)
      .sort((a, b) => (st.dir === 1 ? a.s - b.s : b.s - a.s));
    for (const sig of matching) {
      if (isFirst) {
        const ahead = st.dir === 1 ? sig.s >= leadingS - 6.0 : sig.s <= leadingS + 6.0;
        if (!ahead) continue;
      }
      if (isLast && st.edgeId === stopEdgeId) {
        const beforeStop = st.dir === 1 ? sig.s <= stopS + 1.0 : sig.s >= stopS - 1.0;
        if (!beforeStop) continue;
      }
      if (!seen.has(sig.id)) {
        seen.add(sig.id);
        result.push(sig);
      }
    }
  }
  return result;
}

/**
 * Safely releases all currently locked routes whose switches & crossings have ZERO physical occupancy.
 */
export function releaseIdleLockedRoutes(
  state: SimState,
  geos: Record<string, ConsistGeometrySnapshot>,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): { releasedCount: number; keptCount: number; reason: string } {
  const occupiedNodes = new Set<string>();
  for (const snap of Object.values(geos)) {
    for (const nid of snap.occupiedNodeIds) occupiedNodes.add(nid);
  }
  const fouledMap = getFouledNodeMap(state, geos);

  let releasedCount = 0;
  let keptCount = 0;
  for (let i = state.lockedRoutes.length - 1; i >= 0; i--) {
    const r = state.lockedRoutes[i];
    const hasOccupiedSw = Object.keys(r.switchPositions).some(
      (nid) => isRouteSwitchActive(r, nid) && (occupiedNodes.has(nid) || fouledMap.has(nid))
    );
    const hasOccupiedCross = (r.crossingNodeIds ?? []).some(
      (nid) => isRouteCrossingActive(r, nid) && (occupiedNodes.has(nid) || fouledMap.has(nid))
    );
    if ((state.map.id === YOKKAICHI_44 && r.trainEntered) ||
        hasOccupiedSw || hasOccupiedCross || state.consists.some((c) => c.id === r.consistId && c.kick)) {
      keptCount++;
      continue;
    }
    closeControlledSignals(state, liveSignals(state, r));
    state.lockedRoutes.splice(i, 1);
    if (r.consistId) forgetPassage(state, r.consistId);
    releasedCount++;
  }

  if (releasedCount > 0) {
    syncDerailers(state, geos);
    syncRailOccupancy(state, geos);
  }
  const reason =
    releasedCount > 0
      ? `已安全解锁 ${releasedCount} 条空闲进路${keptCount > 0 ? `（保留 ${keptCount} 条压占中进路）` : ''}`
      : keptCount > 0
        ? `无空闲进路可解（${keptCount} 条进路正被车辆压占保护中）`
        : '当前无锁闭进路';
  logFn?.(releasedCount > 0 ? 'info' : 'warn', reason);
  return { releasedCount, keptCount, reason };
}

/**
 * Anti-head-on guard for Progressive Fallback:
 * Prevents truncating a route inside a single-track throat (or onto an edge the opposing
 * train strictly needs) when the conflicting train wants to traverse our candidate edges
 * in the opposite direction.
 */
function wouldCauseHeadOnDeadlock(
  state: SimState,
  consist: Consist,
  candidateSteps: Array<{ edgeId: string; dir: 1 | -1 }>,
  firstConflictInfo: RouteConflictInfo | undefined,
  lookups: ReturnType<typeof buildMapLookups>
): { deadlock: boolean; blockerName?: string } {
  if (!firstConflictInfo || candidateSteps.length === 0) return { deadlock: false };
  const blockerId =
    firstConflictInfo.blockingConsistId ??
    state.lockedRoutes.find((r) => r.id === firstConflictInfo.blockingRouteId)?.consistId;
  if (!blockerId || blockerId === consist.id) return { deadlock: false };

  const blocker = state.consists.find((c) => c.id === blockerId && !c.dispatched);
  if (!blocker || !blocker.activeRoute) return { deadlock: false };

  const blockerDirs = new Map<string, Set<1 | -1>>();
  for (let li = blocker.activeRoute.currentLegIndex; li < blocker.activeRoute.legs.length; li++) {
    const bLeg = blocker.activeRoute.legs[li];
    for (const st of bLeg.steps) {
      let set = blockerDirs.get(st.edgeId);
      if (!set) {
        set = new Set();
        blockerDirs.set(st.edgeId, set);
      }
      set.add(st.dir);
    }
  }

  const stopEdgeId = candidateSteps[candidateSteps.length - 1].edgeId;
  const stopEdge = lookups.edgeMap.get(stopEdgeId);
  const stopIsThroat =
    !stopEdge || (stopEdge.trackType !== 'yard' && stopEdge.trackType !== 'platform');
  const blockerNeedsStopEdge = blockerDirs.has(stopEdgeId);

  const hasOpposingOverlap = candidateSteps.some((st) =>
    blockerDirs.get(st.edgeId)?.has((st.dir === 1 ? -1 : 1) as 1 | -1)
  );

  if (hasOpposingOverlap && (stopIsThroat || blockerNeedsStopEdge)) {
    return { deadlock: true, blockerName: blocker.name };
  }
  return { deadlock: false };
}

/**
 * Sets and interlock-locks a consist's active route Leg with:
 * - Structured `RouteSetResult` + `RouteConflictInfo` on every branch (never silent!)
 * - Manual `holdSignal` auto-release (while ARS strictly obeys `holdSignal`)
 * - Self-lock exemption (ignores own previous route & own consist occupancy)
 * - Progressive block-by-block fallback up to the nearest protective signal before a remote conflict
 */
export function setInterlockedRouteForConsist(
  state: SimState,
  consistId: string,
  options?: ConsistRouteOptions
): RouteSetResult {
  const { geos = computeLiveGeos(state), isARS, silentOnConflict, ensurePlanned, logFn } = options ?? {};
  const straightService = isARS && options?.pbsSteps && isScheduledStraightRun(state, consistId);

  const kick = state.consists.find((c) => c.id === consistId)?.kick;
  if (kick && (!options?.pbsSteps || kick.phase !== 'pushing')) return { ok: false, reason: '溜放进路不可改排' };
  if (state.interlockingMode !== 'stage2_interlocking' && !straightService && !kick) {
    const reason = '需处于「阶段 2 · 微机联锁」方可使用一键排路';
    if (!silentOnConflict) logFn?.('warn', reason);
    return { ok: false, reason, conflict: { kind: 'wrong_mode' } };
  }

  const consist = state.consists.find((c) => c.id === consistId && !c.dispatched);
  if (!consist) {
    return { ok: false, reason: '车组不存在或已离场', conflict: { kind: 'no_route' } };
  }
  if (consist.derailed) {
    return { ok: false, reason: `${consist.name} 已脱轨，禁止排进路`, conflict: { kind: 'no_route' } };
  }

  if (isPreparing(consist)) return { ok: false, reason: '摘钩、试风或撤鞋未完成，暂缓排列进路' };

  let releasedHold = false;
  if (consist.holdSignal) {
    if (isARS) {
      return {
        ok: false,
        reason: `${consist.name} 已设扣车，ARS 暂停排路`,
        conflict: { kind: 'no_route', blockingConsistId: consist.id },
      };
    }
    consist.holdSignal = false;
    releasedHold = true;
  }

  if (!consist.activeRoute && consist.tasks.length > 0 && ensurePlanned) {
    ensurePlanned();
  }

  const route = consist.activeRoute;
  if (!route) {
    const reason = `${consist.name} 当前无规划路径`;
    if (!silentOnConflict) logFn?.('warn', reason);
    return { ok: false, reason, conflict: { kind: 'no_route' } };
  }
  const leg = route.legs[route.currentLegIndex];
  if (!leg || leg.steps.length === 0) {
    return { ok: false, reason: `${consist.name} 当前运行段为空`, conflict: { kind: 'no_route' } };
  }

  const geo = geos?.[consist.id];
  const leadingEdgeId =
    leg.directionMode === 'forward'
      ? consist.chain[0]?.edgeId
      : geo?.tailEdgeId ?? consist.chain[consist.chain.length - 1]?.edgeId;
  const leadingS =
    leg.directionMode === 'forward'
      ? consist.headS
      : geo?.tailS ?? consist.headS;

  let startStepIdx = leg.steps.findIndex((st) => st.edgeId === leadingEdgeId);
  if (startStepIdx < 0) startStepIdx = 0;

  const remainingSteps = options?.pbsSteps ?? leg.steps.slice(startStepIdx);
  const lookups = buildMapLookups(state.map);
  const corridorTopo = getCorridorTopology(state.map);
  const consistLen = computeConsistLength(consist.vehicles);
  const fouledMap = geos ? getFouledNodeMap(state, geos) : null;
  const coupleTargetId =
    consist.tasks[0]?.type === 'couple' ? consist.tasks[0].targetConsistId : null;
  const finalDestEdgeId = remainingSteps[remainingSteps.length - 1].edgeId;

  // Step-by-step conflict scanner along remainingSteps[0 .. N-1]
  let firstConflictStepIdx = -1;
  let firstConflictReason = '';
  let firstConflictInfo: RouteConflictInfo | undefined;

  const setFirstConflict = (stepIdx: number, reason: string, info: RouteConflictInfo) => {
    if (firstConflictStepIdx >= 0 && stepIdx >= firstConflictStepIdx) return;
    firstConflictStepIdx = stepIdx;
    firstConflictReason = reason;
    firstConflictInfo = info;
  };

  // Check corridor direction lock & same-direction following capacity FIRST so the stationmaster
  // gets the true corridor root-cause diagnostic rather than a generic throat switch-lock message.
  if (geos && !options?.pbsSteps) {
    const corCheck = checkCorridorAccessForSteps(
      state,
      consist,
      remainingSteps,
      geos,
      corridorTopo,
      { isPartial: false, fullLegDestEdgeId: finalDestEdgeId }
    );
    if (!corCheck.ok && corCheck.conflictStepIdx !== undefined && corCheck.reason && corCheck.conflict) {
      setFirstConflict(corCheck.conflictStepIdx, corCheck.reason, corCheck.conflict);
    }
  }

  // Still scan steps strictly BEFORE any farther corridor conflict so progressive fallback
  // can NEVER lock over an earlier occupied/locked edge or switch.
  const stepScanLimit = firstConflictStepIdx >= 0 ? firstConflictStepIdx : remainingSteps.length;
  for (let i = 1; i < stepScanLimit; i++) {
    const hasEarlierConflict = () => firstConflictStepIdx >= 0 && firstConflictStepIdx <= i;
    if (hasEarlierConflict()) break;
    const prev = remainingSteps[i - 1];
    const cur = remainingSteps[i];
    const prevEdge = lookups.edgeMap.get(prev.edgeId);
    const curCode = getEdgeCode(state.map, cur.edgeId);

    // 1. Check transition node (switch / crossing) entering `cur`
    if (prevEdge) {
      const viaNodeId = prev.dir === 1 ? prevEdge.toNodeId : prevEdge.fromNodeId;
      const viaNode = lookups.nodeMap.get(viaNodeId);
      if (viaNode?.kind === 'switch') {
        for (const ex of state.lockedRoutes) {
          if (ex.consistId === consist.id) continue;
          if (isRouteSwitchActive(ex, viaNode.id)) {
            setFirstConflict(
              i,
              `道岔 ${viaNode.name ?? viaNode.id} 已被「${ex.label}」锁闭`,
              {
                kind: 'switch_locked',
                nodeId: viaNode.id,
                edgeId: cur.edgeId,
                blockingRouteId: ex.id,
                blockingConsistId: ex.consistId,
              }
            );
            break;
          }
        }
        if (!hasEarlierConflict() && geos) {
          for (const other of state.consists) {
            if (other.dispatched || other.id === consist.id) continue;
            if (geos[other.id]?.occupiedNodeIds.includes(viaNode.id)) {
              setFirstConflict(
                i,
                `道岔 ${viaNode.name ?? viaNode.id} 正被 ${other.name} 压占`,
                {
                  kind: 'switch_occupied',
                  nodeId: viaNode.id,
                  edgeId: cur.edgeId,
                  blockingConsistId: other.id,
                }
              );
              break;
            }
          }
          // Passive fouling-point check on switch
          if (!hasEarlierConflict() && fouledMap) {
            const fInfo = fouledMap.get(viaNode.id);
            if (fInfo) {
              for (const otherId of fInfo.foulingConsistIds) {
                if (otherId === consist.id) continue;
                const otherEdges = fInfo.consistEdges[otherId] ?? [];
                if (
                  coupleTargetId &&
                  otherId === coupleTargetId &&
                  cur.edgeId === finalDestEdgeId &&
                  otherEdges.length > 0 &&
                  otherEdges.every((eid) => eid === cur.edgeId)
                ) {
                  continue;
                }
                const otherName =
                  state.consists.find((c) => c.id === otherId)?.name ?? otherId;
                setFirstConflict(
                  i,
                  `道岔 ${viaNode.name ?? viaNode.id} 警冲标内被 [${otherName}] 侵限占用`,
                  {
                    kind: 'switch_occupied',
                    nodeId: viaNode.id,
                    edgeId: cur.edgeId,
                    blockingConsistId: otherId,
                  }
                );
                break;
              }
            }
          }
        }
      } else if (viaNode?.kind === 'crossing') {
        for (const ex of state.lockedRoutes) {
          if (ex.consistId === consist.id) continue;
          if (isRouteCrossingActive(ex, viaNode.id)) {
            setFirstConflict(
              i,
              `平面交叉 ${viaNode.name ?? viaNode.id} 已被「${ex.label}」锁闭`,
              {
                kind: 'crossing_locked',
                nodeId: viaNode.id,
                edgeId: cur.edgeId,
                blockingRouteId: ex.id,
                blockingConsistId: ex.consistId,
              }
            );
            break;
          }
        }
        if (!hasEarlierConflict() && geos) {
          for (const other of state.consists) {
            if (other.dispatched || other.id === consist.id) continue;
            if (geos[other.id]?.occupiedNodeIds.includes(viaNode.id)) {
              setFirstConflict(
                i,
                `平面交叉 ${viaNode.name ?? viaNode.id} 正被 ${other.name} 压占`,
                {
                  kind: 'switch_occupied',
                  nodeId: viaNode.id,
                  edgeId: cur.edgeId,
                  blockingConsistId: other.id,
                }
              );
              break;
            }
          }
          // Passive fouling-point check on 4-way diamond crossing
          if (!hasEarlierConflict() && fouledMap) {
            const fInfo = fouledMap.get(viaNode.id);
            if (fInfo) {
              for (const otherId of fInfo.foulingConsistIds) {
                if (otherId === consist.id) continue;
                const otherName =
                  state.consists.find((c) => c.id === otherId)?.name ?? otherId;
                setFirstConflict(
                  i,
                  `平面交叉 ${viaNode.name ?? viaNode.id} 警冲标内被 [${otherName}] 侵限占用`,
                  {
                    kind: 'switch_occupied',
                    nodeId: viaNode.id,
                    edgeId: cur.edgeId,
                    blockingConsistId: otherId,
                  }
                );
                break;
              }
            }
          }
        }
      }
    }
    if (hasEarlierConflict()) break;

    // 2. Check downstream edge actively locked by another route (cleared sections are already released!)
    for (const ex of state.lockedRoutes) {
      if (ex.consistId === consist.id) continue;
      if (getRouteLockedEdgeIds(ex).includes(cur.edgeId)) {
        setFirstConflict(
          i,
          `区段 [${curCode}] 已被「${ex.label}」锁闭`,
          {
            kind: 'edge_locked',
            edgeId: cur.edgeId,
            blockingRouteId: ex.id,
            blockingConsistId: ex.consistId,
          }
        );
        break;
      }
    }
    if (hasEarlierConflict()) break;

    // 3. Check physical occupancy on downstream edge (exempt couple target on destination edge)
    if (geos) {
      for (const other of state.consists) {
        if (other.dispatched || other.id === consist.id) continue;
        const otherGeo = geos[other.id];
        if (!otherGeo) continue;
        const occupies = otherGeo.occupiedEdgeSpans.some(
          (sp) => sp.edgeId === cur.edgeId && sp.sMax - sp.sMin > 0.1
        );
        if (!occupies) continue;
        if (coupleTargetId && other.id === coupleTargetId && cur.edgeId === finalDestEdgeId) {
          continue;
        }
        setFirstConflict(
          i,
          `前方 [${curCode}] 有 ${other.name} 占用`,
          {
            kind: 'edge_occupied',
            edgeId: cur.edgeId,
            blockingConsistId: other.id,
          }
        );
        break;
      }
    }
    if (hasEarlierConflict()) break;
  }

  // Decide full route vs safe-refuge progressive fallback truncation
  let chosenSteps = remainingSteps;
  let isPartial = false;
  let guardSignalToKeepRed: SignalDef | null = null;
  if (options?.pbsSteps && firstConflictStepIdx >= 0) {
    return { ok: false, reason: firstConflictReason, conflict: firstConflictInfo };
  }

  if (firstConflictStepIdx >= 0) {
    // Search backward from just before the conflict for the farthest protective signal
    // whose stop edge is a SAFE refuge (never truncating inside a no-stop throat or single-track corridor).
    const preConflictSteps = remainingSteps.slice(0, firstConflictStepIdx);
    const preSigs = collectSignalsForSteps(
      state,
      preConflictSteps,
      leadingS,
      leg.stopEdgeId,
      leg.stopS
    );
    let headOnBlockerName: string | undefined;
    for (let sIdx = preSigs.length - 1; sIdx >= 0; sIdx--) {
      const guardSig = preSigs[sIdx];
      const guardStepIdx = preConflictSteps.findIndex((st) => st.edgeId === guardSig.edgeId);
      const hasEarlierSignal = sIdx >= 1;
      if (!(guardStepIdx >= 1 || hasEarlierSignal)) continue;

      const candidateSteps = remainingSteps.slice(0, guardStepIdx + 1);
      const stopStep = candidateSteps[candidateSteps.length - 1];

      // Safe refuge check (skip dead-end spurs to preserve non-corridor buffer-to-buffer braking)
      const stopCorId = corridorTopo.edgeToCorridorId[stopStep.edgeId];
      const stopCor = stopCorId ? corridorTopo.corridorById[stopCorId] : null;
      const exemptSpur = stopCor?.kind === 'dead_end_spur';
      if (
        !exemptSpur &&
        !isSafeRefugeEdge(corridorTopo, stopStep.edgeId, consistLen, {
          travelDir: stopStep.dir,
          allowPortalExit: false,
          map: state.map,
        })
      ) {
        continue;
      }

      if (geos) {
        const corPart = checkCorridorAccessForSteps(
          state,
          consist,
          candidateSteps,
          geos,
          corridorTopo,
          { isPartial: true, fullLegDestEdgeId: finalDestEdgeId }
        );
        if (!corPart.ok) continue;
      }

      const headOn = wouldCauseHeadOnDeadlock(
        state,
        consist,
        candidateSteps,
        firstConflictInfo,
        lookups
      );
      if (headOn.deadlock) {
        headOnBlockerName = headOn.blockerName ?? '对向列车';
        continue;
      }

      chosenSteps = candidateSteps;
      guardSignalToKeepRed = guardSig;
      isPartial = true;
      break;
    }

    if (!isPartial && headOnBlockerName) {
      const reason = `等待对向 ${headOnBlockerName} 出清咽喉`;
      if (!silentOnConflict) logFn?.('warn', reason);
      return {
        ok: false,
        reason,
        conflict: firstConflictInfo,
      };
    }

    if (!isPartial) {
      if (!silentOnConflict) logFn?.('warn', firstConflictReason);
      return {
        ok: false,
        reason: firstConflictReason,
        conflict: firstConflictInfo,
      };
    }
  }

  // Build final switch/crossing/signal sets for chosenSteps
  const edgeIds = chosenSteps.map((st) => st.edgeId);
  const destEdgeId = edgeIds[edgeIds.length - 1];
  const blockedEdge = edgeIds.find((id) => clearanceBlocked(state, id, consist.id, undefined, geos));
  if (blockedEdge) {
    return { ok: false, reason: '套线共享限界已经占用或锁闭', conflict: { kind: 'edge_locked', edgeId: blockedEdge } };
  }
  const derailerIds = routeDerailers(state.map, edgeIds, leadingS, chosenSteps[0].dir,
    guardSignalToKeepRed?.s ?? leg.stopS, chosenSteps[chosenSteps.length - 1].dir);
  for (const device of facilityIndex(state.map).derailers) {
    if (!derailerIds.includes(device.id)) continue;
    const runtime = state.derailers[device.id];
    if ((runtime.lockedBy && runtime.trainId !== consist.id) ||
        Object.values(geos).some((g) => g.consistId !== consist.id && coversDerailer(g, device))) {
      return { ok: false, reason: '脱轨器被占压或锁闭', conflict: { kind: 'edge_locked', edgeId: device.edgeId } };
    }
  }
  const switchPositions: Record<string, RoutePosition> = {};
  const crossingNodeIds: string[] = [];
  const switchEdgePairs: Record<string, [string, string]> = {};
  const crossingEdgePairs: Record<string, [string, string]> = {};

  for (let i = 0; i < chosenSteps.length - 1; i++) {
    const cur = chosenSteps[i];
    const nxt = chosenSteps[i + 1];
    const curEdge = lookups.edgeMap.get(cur.edgeId);
    if (!curEdge) continue;
    const viaNodeId = cur.dir === 1 ? curEdge.toNodeId : curEdge.fromNodeId;
    const viaNode = lookups.nodeMap.get(viaNodeId);
    if (viaNode?.kind === 'switch') {
      const req = requiredSwitchPositionForTransition(viaNode, cur.edgeId, nxt.edgeId);
      if (!req || (switchPositions[viaNode.id] && switchPositions[viaNode.id] !== req)) {
        return { ok: false, reason: '进路经过未连通或冲突的道岔端口', conflict: { kind: 'no_route' } };
      }
      switchPositions[viaNode.id] = req;
      switchEdgePairs[viaNode.id] = [cur.edgeId, nxt.edgeId];
    } else if (viaNode?.kind === 'crossing') {
      if (!crossingNodeIds.includes(viaNode.id)) crossingNodeIds.push(viaNode.id);
      crossingEdgePairs[viaNode.id] = [cur.edgeId, nxt.edgeId];
    }
  }

  const allChosenSigs = collectSignalsForSteps(
    state,
    chosenSteps,
    leadingS,
    leg.stopEdgeId,
    leg.stopS
  );
  const governedSignalIds = allChosenSigs
    .filter((s) => !(options?.pbsSteps && consist.externalMission?.kind === 'through_pass' &&
      destEdgeId !== leg.stopEdgeId && s.edgeId === destEdgeId))
    .filter((s) => !guardSignalToKeepRed || s.id !== guardSignalToKeepRed.id)
    .map((s) => s.id);

  // Check if governed signal(s) are owned by an ACTIVE (un-cleared) section of another route
  for (const existing of state.lockedRoutes) {
    if (existing.consistId === consist.id) continue;
    const exSigs = routeSignalIds(existing);
    for (const sid of governedSignalIds) {
      if (!exSigs.includes(sid)) continue;
      const sigDef = state.map.signals.find((s) => s.id === sid);
      if (sigDef && existing.sectionStates && getRouteSectionStatus(existing, sigDef.edgeId) === 'cleared') {
        continue; // Section hosting this signal has already been released!
      }
      const sigName = sigDef?.name ?? sid;
      const reason = `信号 ${sigName} 已被「${existing.label}」锁闭`;
      if (!silentOnConflict) logFn?.('warn', reason);
      return {
        ok: false,
        reason,
        conflict: {
          kind: 'edge_locked',
          edgeId: sigDef?.edgeId,
          blockingRouteId: existing.id,
          blockingConsistId: existing.consistId,
        },
      };
    }
  }

  // Idempotency check
  const sameExisting = state.lockedRoutes.find(
    (r) =>
      r.consistId === consist.id &&
      r.guardSignalId === guardSignalToKeepRed?.id &&
      r.destEdgeId === destEdgeId &&
      r.edgeIds.length === edgeIds.length &&
      r.edgeIds.every((id, idx) => id === edgeIds[idx])
  );
  if (sameExisting) {
    if (guardSignalToKeepRed && state.signals[guardSignalToKeepRed.id]) {
      state.signals[guardSignalToKeepRed.id].aspect = 'red';
    }
    const msg = isPartial && guardSignalToKeepRed
      ? `${firstConflictReason}，已分段排通至信号机 ${guardSignalToKeepRed.name} 前等待`
      : `${consist.name} 进路已锁闭，无需重复排列`;
    return {
      ok: true,
      partial: isPartial,
      alreadyLocked: true,
      route: sameExisting,
      reason: msg,
      conflict: isPartial ? firstConflictInfo : { kind: 'already_locked', blockingRouteId: sameExisting.id },
    };
  }

  if (straightService) {
    const aligned = Object.entries(switchPositions).every(([id, pos]) =>
      !state.switches[id].moving && activeIndex(state.switches[id]) === positionIndex(pos));
    if (!aligned || chosenSteps.some((s) => buildMapLookups(state.map).edgeMap.get(s.edgeId)?.trackType !== 'mainline')) {
      return { ok: false, reason: '正线未排直，等待调度员恢复直股' };
    }
  }

  // Safety checks passed! Replace any stale lock held by this consist
  if (!options?.pbsSteps) cancelRoutesForConsist(state, consist.id);

  // Throw switches smoothly using continuous bladePos animation obeying throwDurationSec
  for (const [swId, reqPos] of Object.entries(switchPositions)) {
    const sw = state.switches[swId];
    if (!sw) continue;
    const node = buildMapLookups(state.map).nodeMap.get(swId)!;
    driveSwitch(sw, nodeRoutes(node).length, positionIndex(reqPos));
  }

  // Strictly keep the protective signal ahead of the conflict RED
  if (guardSignalToKeepRed && state.signals[guardSignalToKeepRed.id]) {
    state.signals[guardSignalToKeepRed.id].aspect = 'red';
    if (!isAutomaticBlock(guardSignalToKeepRed)) {
      state.signals[guardSignalToKeepRed.id].commandedOpen = false;
    }
  }

  const sectionStates: Record<string, RouteSectionStatus> = {};
  for (let k = 0; k < edgeIds.length; k++) {
    const eid = edgeIds[k];
    if (
      k === 0 &&
      geo?.occupiedEdgeSpans.some((sp) => sp.edgeId === eid && sp.sMax - sp.sMin > 0.05)
    ) {
      sectionStates[eid] = 'occupied';
    } else {
      sectionStates[eid] = 'pending';
    }
  }

  const destCode = getEdgeCode(state.map, destEdgeId);
  const newRoute: LockedRoute = {
    id: `route_${state.nextId++}`,
    originSignalId: governedSignalIds[0] ?? '',
    derailerIds,
    destEdgeId,
    edgeIds,
    switchPositions,
    crossingNodeIds,
    sectionStates,
    switchEdgePairs,
    crossingEdgePairs,
    consistId: consist.id,
    governedSignalIds,
    guardSignalId: guardSignalToKeepRed?.id,
    createdAtSec: state.simTimeSec,
    trainEntered: false,
    signalOpened: governedSignalIds.length === 0,
    label: `${consist.name} → [${destCode}]${isPartial ? '(分段)' : ''}`,
  };
  state.lockedRoutes.push(newRoute);
  lockDerailers(state, newRoute);
  if (!options?.pbsSteps) syncRailOccupancy(state, geos);

  const prefix = releasedHold ? '已解除扣车；' : isARS ? '[ARS] ' : '';
  const msg =
    isPartial && guardSignalToKeepRed
      ? `${prefix}${firstConflictReason}，已分段排通至信号机 ${guardSignalToKeepRed.name} 前等待`
      : `${prefix}已锁闭进路：${newRoute.label}${governedSignalIds.length > 0 ? `（开放 ${governedSignalIds.length} 架信号）` : ''}`;

  if (!isPartial) {
    consist.arsBlockReason = undefined;
    consist.arsConflict = undefined;
  } else {
    consist.arsBlockReason = msg;
    consist.arsConflict = firstConflictInfo;
  }

  logFn?.(isPartial ? 'warn' : 'info', msg);
  return {
    ok: true,
    partial: isPartial,
    route: newRoute,
    reason: msg,
    ...(isPartial ? { conflict: firstConflictInfo } : {}),
  };
}

const ARS_INTERVAL_SEC = 0.6;

// In manual territory the timetable can request a straight mainline
// passage only. Never throw a player's switch to set up that passage.
function isScheduledStraightRun(state: SimState, id: string) {
  return state.interlockingMode !== 'stage2_interlocking' && state.map.trafficProfile?.clockface === 'oakridge' &&
    state.externalTrains.some((n) => n.consistId === id && n.automaticService && n.isPassenger);
}

// Check new commitments at most once per dispatch interval.
function stepARS(
  state: SimState,
  geos: Record<string, ConsistGeometrySnapshot>,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): void {
  if (state.dispatchTick !== undefined && state.simTimeSec >= state.dispatchTick &&
      state.simTimeSec - state.dispatchTick < ARS_INTERVAL_SEC) return;
  state.dispatchTick = state.simTimeSec;
  for (const c of state.consists) {
    if (c.kick) continue;
    if (c.dispatched || c.derailed || c.holdSignal || isPreparing(c) || !c.activeRoute || (!canAutomate(state, c) && !c.externalMission)) {
      if (c.pbs) forgetPassage(state, c.id);
      c.arsBlockReason = undefined;
      c.arsConflict = undefined;
    }
  }

  const ordered = state.consists
    .filter((c) => !c.kick && !c.dispatched && !c.derailed && !c.holdSignal && !isPreparing(c) && c.activeRoute)
    .sort((a, b) => {
      const priority = (b.externalMission?.priorityRank ?? 1) - (a.externalMission?.priorityRank ?? 1);
      if (priority) return priority;
      const aMain =
        a.controlMode === 'external_ai' &&
        (a.externalMission?.kind === 'through_pass' || a.externalMission?.phase === 'departing');
      const bMain =
        b.controlMode === 'external_ai' &&
        (b.externalMission?.kind === 'through_pass' || b.externalMission?.phase === 'departing');
      if (aMain !== bMain) return aMain ? -1 : 1;
      return 0;
    });

  for (const c of ordered) {
    const automatic = canAutomate(state, c) || isScheduledStraightRun(state, c.id);
    if (!automatic && !c.externalMission) continue;
    routeAtBoundary(state, c, geos, automatic ? (pbsSteps) =>
      setInterlockedRouteForConsist(state, c.id, { geos, isARS: true, silentOnConflict: true, logFn, pbsSteps })
      : undefined);
  }
}

export function stepInterlocking(
  state: SimState,
  geos: Record<string, ConsistGeometrySnapshot>,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void,
  parkedSubstep = false
): void {
  const occupiedEdges = new Set<string>();
  const occupiedNodes = new Set<string>();
  for (const snap of Object.values(geos)) {
    for (const sp of snap.occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin > 0.05) occupiedEdges.add(sp.edgeId);
    }
    for (const nid of snap.occupiedNodeIds) occupiedNodes.add(nid);
  }
  const fouledMap = getFouledNodeMap(state, geos);
  const occupancy = buildOccupancy(geos);
  const { signalMap } = buildMapLookups(state.map);
  // A mast actually under a train has been passed. A distant blockage merely
  // suspends permission and must not consume an upstream departure command.
  if (state.interlockingMode !== 'stage0_manual') {
    for (const sig of state.map.signals) {
      if (isAutomaticBlock(sig)) continue;
      const crossed = occupancy.get(sig.edgeId)?.some(({ sMin, sMax }) =>
        sig.direction === 1
          ? sMin <= sig.s && sMax > sig.s + SIGNAL_EPSILON_M
          : sMax >= sig.s && sMin < sig.s - SIGNAL_EPSILON_M
      );
      if (crossed) closeControlledSignals(state, [sig.id]);
    }
  }

  for (let i = state.lockedRoutes.length - 1; i >= 0; i--) {
    const r = state.lockedRoutes[i];
    const sigIds = liveSignals(state, r);

    // Lazy backfill sectionStates for legacy saves
    if (!r.sectionStates) {
      r.sectionStates = {};
      for (const eid of r.edgeIds) {
        r.sectionStates[eid] = 'pending';
      }
    }
    const sectionStates = r.sectionStates;

    // Ghost-lock, arrival & phase-change GC for consist-bound routes
    if (r.consistId) {
      const owner = state.consists.find((c) => c.id === r.consistId);
      const anyActiveNodeOccupied =
        Object.keys(r.switchPositions).some(
          (nid) => isRouteSwitchActive(r, nid) && occupiedNodes.has(nid)
        ) ||
        (r.crossingNodeIds ?? []).some(
          (nid) => isRouteCrossingActive(r, nid) && occupiedNodes.has(nid)
        );
      const ownerInvalid =
        !owner ||
        owner.dispatched ||
        owner.derailed ||
        owner.holdSignal ||
        !owner.activeRoute ||
        owner.externalMission?.phase === 'servicing' ||
        (owner.tasks.length === 0 && Math.abs(owner.speed) < 0.05);

      let pathDiverged = false;
      if (owner && owner.activeRoute && !anyActiveNodeOccupied) {
        const curLeg = owner.activeRoute.legs[owner.activeRoute.currentLegIndex];
        if (
          !curLeg ||
          !curLeg.steps.some((st) => st.edgeId === r.destEdgeId) ||
            (!owner.pbs && curLeg.steps.length > 1 &&
            curLeg.steps[0].edgeId === r.destEdgeId &&
            r.edgeIds.length > 1)
        ) {
          pathDiverged = true;
        }
      }

      if (ownerInvalid || pathDiverged) {
        closeControlledSignals(state, sigIds);
        state.lockedRoutes.splice(i, 1);
        continue;
      }
    }

    // Legacy single-signal validation
    if (!r.consistId && r.originSignalId) {
      const sigDef = state.map.signals.find((s) => s.id === r.originSignalId);
      const sigState = state.signals[r.originSignalId];
      if (!sigDef || !sigState) {
        closeControlledSignals(state, sigIds);
        state.lockedRoutes.splice(i, 1);
        continue;
      }
    }

    // Route-specific occupancy: consist-bound routes track strictly their own owner consist
    // so an uncoupled cut left on another siding can never freeze sectional release!
    let routeOccEdges = occupiedEdges;
    let routeOccNodes = occupiedNodes;
    if (r.consistId) {
      const ownerGeo = geos[r.consistId];
      const ownE = new Set<string>();
      const ownN = new Set<string>();
      if (ownerGeo) {
        for (const sp of ownerGeo.occupiedEdgeSpans) {
          if (sp.sMax - sp.sMin > 0.05) ownE.add(sp.edgeId);
        }
        for (const nid of ownerGeo.occupiedNodeIds) ownN.add(nid);
      }
      routeOccEdges = ownE;
      routeOccNodes = ownN;
    }

    // 1. Auto-open governed signal(s) once all active switches finish throwing
    // A short first section may already be under the owner while a remote
    // switch is moving. Still arm the remaining signals once aligned.
    // Pass A below restores every crossed mast to red in this same tick.
    if (!r.signalOpened) {
      const allAligned = Object.entries(r.switchPositions).every(([swId, reqPos]) => {
        if (!isRouteSwitchActive(r, swId)) return true;
        const sw = state.switches[swId];
        return sw && !sw.moving && activeIndex(sw) === positionIndex(reqPos);
      });
      if (allAligned) {
        for (const sid of sigIds) {
          const sd = signalMap.get(sid);
          const ss = state.signals[sid];
          if (sd && ss && !isAutomaticBlock(sd)) {
            ss.commandedOpen = true;
            if (state.interlockingMode === 'stage0_manual') ss.aspect = 'green';
          }
        }
        r.signalOpened = true;
      }
    }

    // 2. Pass A: pending -> occupied as the train physically enters each section
    for (let k = 0; k < r.edgeIds.length; k++) {
      const eid = r.edgeIds[k];
      if (sectionStates[eid] === 'pending' && routeOccEdges.has(eid)) {
        sectionStates[eid] = 'occupied';
        if (k >= 1) {
          r.trainEntered = true;
        }
      }
    }

    if (r.signalOpened) {
      for (const sid of sigIds) {
        const def = signalMap.get(sid);
        if (!def || isAutomaticBlock(def)) continue;
        const idx = r.edgeIds.indexOf(def.edgeId);
        const beyond = idx >= 0 && r.edgeIds.slice(idx + 1).some((id) => sectionStates[id] !== 'pending');
        const crossed = downstreamOccupied(occupancy, def, r.consistId);
        if (crossed || beyond) {
          closeControlledSignals(state, [sid]);
          if (sid === r.originSignalId) r.trainEntered = true;
        }
      }
    }

    // 3. Pass B: Sectional Route Release (occupied -> cleared strictly in order after tail exits)
    for (let k = 0; k < r.edgeIds.length - 1; k++) {
      const eid = r.edgeIds[k];
      if (sectionStates[eid] !== 'occupied') continue;
      if (routeOccEdges.has(eid)) continue; // Rear bumper still on this edge!

      // Ensure at least one downstream section has been occupied/cleared (forward progression)
      let progressedPast = false;
      for (let j = k + 1; j < r.edgeIds.length; j++) {
        if (sectionStates[r.edgeIds[j]] !== 'pending') {
          progressedPast = true;
          break;
        }
      }
      if (!progressedPast) continue;

      // Ensure sequential release order
      if (k > 1 && sectionStates[r.edgeIds[k - 1]] === 'pending') continue;

      // Ensure any switch/crossing leaving this section is physically unoccupied AND outside fouling zone
      const nextEid = r.edgeIds[k + 1];
      let boundaryOccupied = false;
      if (r.switchEdgePairs) {
        for (const [swId, pair] of Object.entries(r.switchEdgePairs)) {
          if (pair[0] === eid && pair[1] === nextEid) {
            if (routeOccNodes.has(swId) || occupiedNodes.has(swId) || fouledMap.has(swId)) {
              boundaryOccupied = true;
              break;
            }
          }
        }
      }
      if (!boundaryOccupied && r.crossingEdgePairs) {
        for (const [crId, pair] of Object.entries(r.crossingEdgePairs)) {
          if (pair[0] === eid && pair[1] === nextEid) {
            if (routeOccNodes.has(crId) || occupiedNodes.has(crId) || fouledMap.has(crId)) {
              boundaryOccupied = true;
              break;
            }
          }
        }
      }
      if (boundaryOccupied) continue;

      sectionStates[eid] = 'cleared';
      // Ensure any signal mounted on this cleared section drops back to red
      for (const sid of sigIds) {
        if (signalMap.get(sid)?.edgeId === eid) closeControlledSignals(state, [sid]);
      }
    }

    // 4. Complete route release once all pre-destination sections are cleared and tail is in destination
    let shouldRelease = false;
    if (r.edgeIds.length === 1) {
      shouldRelease = r.trainEntered && !routeOccEdges.has(r.edgeIds[0]);
    } else if (r.trainEntered) {
      const preDestCleared = r.edgeIds
        .slice(0, -1)
        .every((eid) => sectionStates[eid] === 'cleared');
      const destEntered = sectionStates[r.edgeIds[r.edgeIds.length - 1]] !== 'pending';
      if (preDestCleared && destEntered) {
        shouldRelease = true;
      } else if (!r.consistId && r.edgeIds.length > 2) {
        // Legacy manual route compatibility: release once all intermediate edges are cleared
        const intermediateCleared = r.edgeIds
          .slice(1, -1)
          .every((eid) => sectionStates[eid] === 'cleared');
        if (intermediateCleared && !r.edgeIds.slice(1, -1).some((eid) => routeOccEdges.has(eid))) {
          shouldRelease = true;
        }
      }
    }

    // A boundary signal can be hundreds of metres inside the final
    // section. The tail clearing the previous switch does not close it.
    if (shouldRelease && state.map.id === YOKKAICHI_44 && routeOccEdges.has(r.destEdgeId) &&
        sigIds.some(id => signalMap.get(id)?.edgeId === r.destEdgeId)) {
      shouldRelease = false;
    }
    if (shouldRelease && r.consistId) {
      const owner = state.consists.find((c) => c.id === r.consistId);
      if (owner?.kick) shouldRelease = false;
      if (owner?.pbs?.exiting && owner.activeRoute?.legs[owner.activeRoute.currentLegIndex]?.stopEdgeId === r.destEdgeId) {
        shouldRelease = false;
      }
    }
    if (shouldRelease) {
      closeControlledSignals(state, sigIds);
      state.lockedRoutes.splice(i, 1);
      logFn?.('info', `进路「${r.label}」列车已出清，自动解锁。`);
    }
  }

  // Reuse this substep's geometry and fouling scan even if ARS changes routes.
  syncSectionalRelease(state, geos);
  syncRailOccupancy(state, geos, fouledMap);
  stepARS(state, geos, logFn);
  syncDerailers(state, geos);
  if (!parkedSubstep) syncSignalContext(createSignalContext(state, geos, occupancy, fouledMap));
}
