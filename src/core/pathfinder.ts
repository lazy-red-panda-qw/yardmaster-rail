import {
  CompiledEdge,
  Consist,
  EdgeSpan,
  PlannedRoute,
  RouteLeg,
  RouteStep,
  YardMapData,
} from './types';
import {
  computeConsistLength,
  evaluateConsistGeometry,
  sampleEdge,
} from './geometry';
import { buildMapLookups, getExitNodeId, getLegalNextEdges, getNodeEdgeDir, isPassengerPlatform } from './topology';
import { facilityIndex } from './facilities';
import { couplingClearance, pickupEnds } from './timetableBridge';
import { spottingStops } from './spotting';
import { getRailNetwork } from './railTopology';

export const CLEARANCE_MARGIN = 6.0; // meters beyond switch frog before reversing (> SWITCH_STANDOFF_M = 5.5)
export const BUFFER_MARGIN = 3.5; // meters kept clear of buffer stop
export const SWITCHBACK_PENALTY = 150; // cost penalty encouraging direct routes when possible
export const MAINLINE_SHUNTER_WEIGHT = 1.8; // soft cost multiplier steering shunters to yard/XO/R1 first
export const SIGNAL_CLEAR_BUFFER = 4.8; // SIGNAL_STANDOFF_M (4.0) + 0.8 m margin behind opposing signal

interface SearchNode {
  key: string;
  edgeId: string;
  dir: 1 | -1; // travel direction of leading end in this state
  directionMode: 'forward' | 'reverse'; // A-end or B-end leading
  g: number;
  f: number;
  parent: SearchNode | null;
  isSwitchbackTransition: boolean;
  switchbackStopEdgeId?: string; // edge where previous leg's leading end stops before reversing
  switchbackStopS?: number; // exact stop arc-length on switchbackStopEdgeId
  switchbackResumeS?: number; // where the reversed leg's NEW leading end (old tail) starts on edgeId
  isStart?: boolean;
}

interface GoalTarget {
  edgeId: string;
  stopS: number;
  requiredDir?: 1 | -1;
  requiredMode?: SearchNode['directionMode']; // optional required travel direction on goal edge
  allowAnyDir?: boolean;
  contactObstacles?: EdgeSpan[]; // only the last approach may touch a pickup target
}

function stateKey(
  edgeId: string,
  dir: 1 | -1,
  mode: 'forward' | 'reverse',
  resumeS?: number
): string {
  const rTag = resumeS !== undefined ? `|r${resumeS.toFixed(1)}` : '';
  return `${edgeId}|${dir}|${mode}${rTag}`;
}

/**
 * Checks whether `[min(sA, sB) - pad, max(sA, sB) + pad]` on `edgeId` is free of any obstacle span.
 */
export function isSpanClear(
  edgeId: string,
  sA: number,
  sB: number,
  obstacles?: EdgeSpan[],
  pad: number = 2.0
): boolean {
  if (!obstacles || obstacles.length === 0) return true;
  const lo = Math.min(sA, sB) - pad;
  const hi = Math.max(sA, sB) + pad;
  for (const ob of obstacles) {
    if (ob.edgeId !== edgeId) continue;
    if (ob.sMax > lo && ob.sMin < hi) {
      return false;
    }
  }
  return true;
}

/**
 * Directed clearance check from `fromS` to `toS` along travel direction `dir`.
 * Only pads ahead of `toS` (never behind `fromS`), so a consist adjacent to a just-uncoupled car
 * can always pull away cleanly without false self-blocking.
 */
function isDirectedSpanClear(
  edgeId: string,
  fromS: number,
  toS: number,
  dir: 1 | -1,
  obstacles?: EdgeSpan[],
  aheadPad: number = 2.0
): boolean {
  if (!obstacles || obstacles.length === 0) return true;
  const eps = 0.25;
  const lo = dir === 1 ? fromS + eps : Math.min(fromS, toS) - aheadPad;
  const hi = dir === 1 ? Math.max(fromS, toS) + aheadPad : fromS - eps;
  if (hi <= lo) return true;
  for (const ob of obstacles) {
    if (ob.edgeId !== edgeId) continue;
    if (ob.sMax > lo && ob.sMin < hi) {
      return false;
    }
  }
  return true;
}

/**
 * Computes base switch clearance and optional opposing-signal clearance required when
 * reversing direction back out of `compiled` after entering in direction `enterDir`.
 */
function computeSwitchbackClearance(
  map: YardMapData | undefined,
  compiled: CompiledEdge,
  enterDir: 1 | -1
): { baseClear: number; signalClear: number | null } {
  if (!map) return { baseClear: CLEARANCE_MARGIN, signalClear: null };
  const exitDir: 1 | -1 = enterDir === 1 ? -1 : 1;
  let maxSigClear: number | null = null;
  for (const sig of map.signals) {
    if (sig.edgeId !== compiled.edge.id || sig.direction !== exitDir) continue;
    const needed =
      enterDir === 1
        ? sig.s + SIGNAL_CLEAR_BUFFER
        : compiled.length - sig.s + SIGNAL_CLEAR_BUFFER;
    if (maxSigClear === null || needed > maxSigClear) {
      maxSigClear = needed;
    }
  }
  return {
    baseClear: CLEARANCE_MARGIN,
    signalClear:
      maxSigClear !== null && maxSigClear > CLEARANCE_MARGIN ? maxSigClear : null,
  };
}

/**
 * Computes whether a switchback can legally occur on `edge` after entering in direction `dir`,
 * ensuring the ENTIRE consist clears the entry switch behind it (and preferring to clear any
 * opposing signal guarding the exit direction when space and obstacles permit).
 */
export function computeSwitchbackStopS(
  compiled: CompiledEdge,
  dir: 1 | -1,
  consistLength: number,
  map?: YardMapData,
  obstacles?: EdgeSpan[]
): number | null {
  if (compiled.edge.allowSwitchback === false) return null;
  const { baseClear, signalClear } = computeSwitchbackClearance(map, compiled, dir);
  const candidates =
    signalClear !== null ? [signalClear, baseClear] : [baseClear];

  for (const reqClear of candidates) {
    const required = consistLength + reqClear + BUFFER_MARGIN;
    if (compiled.length < required) continue;
    const stopS =
      dir === 1
        ? Math.min(compiled.length - BUFFER_MARGIN, consistLength + reqClear)
        : Math.max(BUFFER_MARGIN, compiled.length - (consistLength + reqClear));
    if (
      obstacles &&
      !isSpanClear(compiled.edge.id, dir === 1 ? 0 : compiled.length, stopS, obstacles, 1.5)
    ) {
      continue;
    }
    return stopS;
  }
  return null;
}

/**
 * State-Space A* search over (edgeId, travelDir, directionMode).
 * Features:
 * - Span-level obstacle-aware clipping (does not blindly lock entire long edges)
 * - Soft mainline penalty for yard shunters (prefers yard / XO / R1 bypasses first)
 * - Opposing-signal-clearing switchback (e.g. pulling past T4 on HS1)
 * - Multi-edge minimal switchback (uses short consecutive throat edges without backing unnecessarily)
 */
function runStateSpaceAStar(
  map: YardMapData,
  compiledEdges: Record<string, CompiledEdge>,
  consist: Consist,
  goals: GoalTarget[],
  obstacles?: EdgeSpan[],
  requireBerth = false
): PlannedRoute | null {
  if (goals.length === 0) return null;
  const lookups = buildMapLookups(map);
  const consistLength = computeConsistLength(consist.vehicles);
  const geo = evaluateConsistGeometry(consist, compiledEdges);
  const isShunter = consist.controlMode !== 'external_ai';
  // Automatic legs have to reserve a stopping berth before departure.
  // Manual shunting can instead clear a switch across consecutive track segments.
  const net = !isShunter || requireBerth ? getRailNetwork(map) : undefined;

  const edgeWeight = (edgeId: string): number => {
    if (!isShunter) return 1.0;
    const e = compiledEdges[edgeId]?.edge;
    return e?.trackType === 'mainline' ? MAINLINE_SHUNTER_WEIGHT : 1.0;
  };

  const goalPoints = goals.map((gt) =>
    sampleEdge(compiledEdges[gt.edgeId], gt.stopS)
  );

  const goalMap = new Map<string, GoalTarget[]>();
  for (const gt of goals) {
    const arr = goalMap.get(gt.edgeId) ?? [];
    arr.push(gt);
    goalMap.set(gt.edgeId, arr);
  }

  // Strictly admissible heuristic from the train's ACTUAL leading-end coordinate on `edgeId`
  const heuristic = (edgeId: string, startS: number): number => {
    if (goalMap.has(edgeId)) return 0;
    const comp = compiledEdges[edgeId];
    if (!comp) return 0;
    const pt = sampleEdge(comp, startS);
    let best = Infinity;
    for (const gp of goalPoints) {
      const d = Math.hypot(gp.x - pt.x, gp.y - pt.y);
      if (d < best) best = d;
    }
    return best;
  };

  // Start states: BOTH forward (A-end leading) and reverse (B-end leading)
  const headSeg = consist.chain[0];
  const open: SearchNode[] = [];
  const bestG = new Map<string, number>();

  const pushStart = (
    edgeId: string,
    dir: 1 | -1,
    directionMode: 'forward' | 'reverse',
    startS: number
  ) => {
    const key = stateKey(edgeId, dir, directionMode);
    const node: SearchNode = {
      key,
      edgeId,
      dir,
      directionMode,
      g: 0,
      f: heuristic(edgeId, startS),
      parent: null,
      isSwitchbackTransition: false,
      isStart: true,
    };
    bestG.set(key, 0);
    open.push(node);
  };

  // Forward: A-end leads in headSeg.dir
  pushStart(headSeg.edgeId, headSeg.dir, 'forward', consist.headS);
  // Reverse: B-end leads in -tailDir
  const revDir: 1 | -1 = geo.tailDir === 1 ? -1 : 1;
  pushStart(geo.tailEdgeId, revDir, 'reverse', geo.tailS);

  let bestSolution: { totalG: number; node: SearchNode; gt: GoalTarget } | null = null;
  let iterations = 0;
  const MAX_ITERATIONS = 5000;

  while (open.length > 0 && iterations < MAX_ITERATIONS) {
    iterations++;
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) {
      if (open[i].f < open[bestIdx].f) bestIdx = i;
    }
    const cur = open.splice(bestIdx, 1)[0];

    // Admissible termination: once minimum remaining f meets or exceeds best complete solution
    if (bestSolution && cur.f >= bestSolution.totalG - 1e-6) {
      break;
    }

    const knownBest = bestG.get(cur.key);
    if (knownBest !== undefined && cur.g > knownBest + 1e-6) continue;

    const curComp = compiledEdges[cur.edgeId];
    const leadStartS = cur.isStart
      ? cur.directionMode === 'forward'
        ? consist.headS
        : geo.tailS
      : cur.switchbackResumeS !== undefined
        ? cur.switchbackResumeS
        : cur.dir === 1
          ? 0
          : curComp.length;

    const w = edgeWeight(cur.edgeId);

    // Check if current state satisfies a goal (record exact totalG instead of early return!)
    const edgeGoals = goalMap.get(cur.edgeId);
    if (edgeGoals) {
      for (const gt of edgeGoals) {
        const dirOk =
          gt.allowAnyDir || gt.requiredDir === undefined || gt.requiredDir === cur.dir;
        if (!dirOk || (gt.requiredMode && gt.requiredMode !== cur.directionMode)) continue;

        if (cur.isStart || cur.switchbackResumeS !== undefined) {
          const delta = (gt.stopS - leadStartS) * cur.dir;
          if (delta < -0.5) continue; // Goal is behind us in this travel direction
        }

        if (!isDirectedSpanClear(cur.edgeId, leadStartS, gt.stopS, cur.dir, gt.contactObstacles ?? obstacles, 1.0)) {
          continue;
        }

        const finalDist = Math.max(0, (gt.stopS - leadStartS) * cur.dir);
        const totalG = cur.g + finalDist * w;
        if (!bestSolution || totalG < bestSolution.totalG - 1e-6) {
          bestSolution = { totalG, node: cur, gt };
        }
      }
    }

    const exitEndS = cur.dir === 1 ? curComp.length : 0;
    const travelDist = Math.max(0, (exitEndS - leadStartS) * cur.dir);

    // 1. Standard forward transitions through exit node (only if our span to the exit is obstacle-free)
    const exitClear =
      cur.isStart || cur.switchbackResumeS !== undefined
        ? isDirectedSpanClear(cur.edgeId, leadStartS, exitEndS, cur.dir, obstacles, 1.8)
        : isSpanClear(cur.edgeId, 0, curComp.length, obstacles, 1.8);

    if (exitClear) {
      const nextEdges = getLegalNextEdges(map, cur.edgeId, cur.dir, lookups);
      for (const next of nextEdges) {
        const nextComp = compiledEdges[next.edgeId];
        const nextEntryS = next.dir === 1 ? 0 : nextComp.length;
        const nextG = cur.g + travelDist * w;
        const nKey = stateKey(next.edgeId, next.dir, cur.directionMode);
        if (nextG < (bestG.get(nKey) ?? Infinity) - 1e-6) {
          bestG.set(nKey, nextG);
          open.push({
            key: nKey,
            edgeId: next.edgeId,
            dir: next.dir,
            directionMode: cur.directionMode,
            g: nextG,
            f: nextG + heuristic(next.edgeId, nextEntryS),
            parent: cur,
            isSwitchbackTransition: false,
          });
        }
      }
    }

    // 2. Unified single-edge & multi-edge minimal switchback transitions
    // (!cur.isSwitchbackTransition prevents bouncing back-to-back on the same edge across obstacles!)
    if (!cur.isStart && !cur.isSwitchbackTransition && curComp.edge.allowSwitchback !== false &&
        !isPassengerPlatform(curComp.edge)) {
      const exitNodeId = getExitNodeId(curComp.edge, cur.dir);
      const exitNode = lookups.nodeMap.get(exitNodeId);
      if (exitNode?.kind !== 'portal' || curComp.edge.allowSwitchback) {
        // Walk ancestors within the current leg (stopping at isStart or a prior switchback)
        const legNodes: SearchNode[] = [cur];
        let ptr = cur.parent;
        while (ptr && !ptr.isStart && !ptr.isSwitchbackTransition) {
          legNodes.push(ptr);
          ptr = ptr.parent;
        }
        legNodes.reverse(); // [oldest_non_start_edge, ..., cur]

        const k = legNodes.length - 1;
        for (let m = k; m >= 0; m--) {
          const berth = net?.berths.get(cur.edgeId);
          if (net && (m !== k || (!berth && !net.boundary.get(cur.edgeId)?.edge.allowSwitchback) ||
              (berth && berth.usableLengthM < consistLength))) continue;
          const anchor = legNodes[m];
          const anchorComp = compiledEdges[anchor.edgeId];
          if (!anchorComp) continue;

          // Sum lengths of consecutive edges [m .. k - 1]
          let priorLen = 0;
          for (let idx = m; idx < k; idx++) {
            priorLen += compiledEdges[legNodes[idx].edgeId]?.length ?? 0;
          }

          const { baseClear, signalClear } = computeSwitchbackClearance(
            map,
            anchorComp,
            anchor.dir
          );
          const clearCandidates =
            signalClear !== null ? [signalClear, baseClear] : [baseClear];

          for (const reqClear of clearCandidates) {
            const clear = berth ? Math.max(reqClear, cur.dir === 1 ? berth.sMin : curComp.length - berth.sMax) : reqClear;
            const pullIntoCur = consistLength + clear - priorLen;
            if (pullIntoCur <= 0.5) continue;
            if (pullIntoCur > curComp.length - BUFFER_MARGIN) continue;

            const stopS =
              cur.dir === 1 ? pullIntoCur : curComp.length - pullIntoCur;
            if (berth && (stopS < berth.sMin || stopS > berth.sMax)) continue;

            // Verify obstacle clearance across anchor -> intermediate edges -> cur[entry..stopS]
            let allClear = true;
            for (let idx = m; idx < k; idx++) {
              const segNode = legNodes[idx];
              const segLen = compiledEdges[segNode.edgeId]?.length ?? 0;
              if (!isSpanClear(segNode.edgeId, 0, segLen, obstacles, 1.5)) {
                allClear = false;
                break;
              }
            }
            if (allClear) {
              const curEntryS = cur.dir === 1 ? 0 : curComp.length;
              if (!isSpanClear(cur.edgeId, curEntryS, stopS, obstacles, 1.5)) {
                allClear = false;
              }
            }
            if (!allClear) continue;

            const nextDir: 1 | -1 = anchor.dir === 1 ? -1 : 1;
            const nextMode: 'forward' | 'reverse' =
              cur.directionMode === 'forward' ? 'reverse' : 'forward';
            const resumeS =
              anchor.dir === 1 ? clear : anchorComp.length - clear;
            if (resumeS < 0.5 || resumeS > anchorComp.length - 0.5) continue;

            const nextG = cur.g + pullIntoCur * w + SWITCHBACK_PENALTY;
            const nKey = stateKey(anchor.edgeId, nextDir, nextMode, resumeS);
            if (nextG < (bestG.get(nKey) ?? Infinity) - 1e-6) {
              bestG.set(nKey, nextG);
              open.push({
                key: nKey,
                edgeId: anchor.edgeId,
                dir: nextDir,
                directionMode: nextMode,
                g: nextG,
                f: nextG + heuristic(anchor.edgeId, resumeS),
                parent: cur,
                isSwitchbackTransition: true,
                switchbackStopEdgeId: cur.edgeId,
                switchbackStopS: stopS,
                switchbackResumeS: resumeS,
              });
            }
            // Prefer largest clearance that fits (i.e. opposing signal clearance before base clearance)
            break;
          }
        }
      }
    }
  }

  if (!bestSolution) return null;
  return buildPlannedRoute(
    bestSolution.node,
    bestSolution.gt,
    compiledEdges,
    consist,
    geo
  );
}

function buildPlannedRoute(
  goalNode: SearchNode,
  gt: GoalTarget,
  compiledEdges: Record<string, CompiledEdge>,
  consist: Consist,
  geo: ReturnType<typeof evaluateConsistGeometry>
): PlannedRoute {
  const nodes: SearchNode[] = [];
  let cur: SearchNode | null = goalNode;
  while (cur) {
    nodes.push(cur);
    cur = cur.parent;
  }
  nodes.reverse();

  const legs: RouteLeg[] = [];
  let currentSteps: RouteStep[] = [];
  let currentMode: 'forward' | 'reverse' = nodes[0].directionMode;
  let isSwitchbackLeg = false;

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.isSwitchbackTransition && n.switchbackStopS !== undefined) {
      const prev = nodes[i - 1];
      legs.push({
        directionMode: currentMode,
        steps: [...currentSteps],
        stopEdgeId: n.switchbackStopEdgeId ?? prev.edgeId,
        stopS: n.switchbackStopS,
        isSwitchbackLeg,
      });
      currentMode = n.directionMode;
      currentSteps = [{ edgeId: n.edgeId, dir: n.dir }];
      isSwitchbackLeg = true;
    } else {
      currentSteps.push({ edgeId: n.edgeId, dir: n.dir });
    }
  }

  const lastNode = nodes[nodes.length - 1];
  const comp = compiledEdges[lastNode.edgeId];
  const clampedStopS = Math.max(0.5, Math.min(comp.length - 0.5, gt.stopS));

  legs.push({
    directionMode: currentMode,
    steps: currentSteps,
    stopEdgeId: lastNode.edgeId,
    stopS: clampedStopS,
    isSwitchbackLeg,
  });

  void consist;
  void geo;

  return {
    legs,
    currentLegIndex: 0,
    totalCost: goalNode.g,
    switchbackCount: legs.filter((l) => l.isSwitchbackLeg).length,
  };
}

/**
 * Computes a smart stopping arc-length `s` for a consist on `targetEdgeId`:
 * - Dead-end / buffer sidings (P1/P2/P3/HS1): pull all the way to a safe margin before the buffer stop
 *   so long consists fully clear the throat switch and exit signal in a single maneuver.
 * - Double-ended through sidings (Y1/Y2): center the consist for the entry direction while respecting
 *   both switches and exit-facing signals when space allows.
 */
export function computeSmartTargetS(
  map: YardMapData,
  compiledEdges: Record<string, CompiledEdge>,
  consist: Consist,
  targetEdgeId: string,
  _mode: 'move' | 'push_uncouple' = 'move',
  approachDir?: 1 | -1
): number {
  const comp = compiledEdges[targetEdgeId];
  if (!comp) return 0;
  const lookups = buildMapLookups(map);
  const L = comp.length;
  const C = computeConsistLength(consist.vehicles);
  const fromNode = lookups.nodeMap.get(comp.edge.fromNodeId);
  const toNode = lookups.nodeMap.get(comp.edge.toNodeId);

  // Dead-end buffer siding
  if (toNode?.kind === 'buffer') {
    const margin = Math.min(8.5, Math.max(3.5, L * 0.12));
    const stop = facilityIndex(map).stops.get(toNode.id);
    return Math.max(2, L - Math.max(margin, (stop?.setbackM ?? 0) + 1));
  }
  if (fromNode?.kind === 'buffer') {
    const margin = Math.min(8.5, Math.max(3.5, L * 0.12));
    const stop = facilityIndex(map).stops.get(fromNode.id);
    return Math.min(L - 2, Math.max(margin, (stop?.setbackM ?? 0) + 1));
  }

  // Double-ended through siding: determine entry direction
  let enterDir: 1 | -1;
  if (approachDir !== undefined) {
    enterDir = approachDir;
  } else {
    const geo = evaluateConsistGeometry(consist, compiledEdges);
    const midPose =
      geo.vehiclePoses[Math.floor(geo.vehiclePoses.length / 2)] ??
      sampleEdge(compiledEdges[consist.chain[0].edgeId], consist.headS);
    const dFrom = fromNode
      ? Math.hypot(midPose.x - fromNode.pos.x, midPose.y - fromNode.pos.y)
      : Infinity;
    const dTo = toNode
      ? Math.hypot(midPose.x - toNode.pos.x, midPose.y - toNode.pos.y)
      : Infinity;
    enterDir = dFrom <= dTo ? 1 : -1;
  }

  const exitMargin =
    L > C + 7 ? Math.min(7.0, Math.max(3.5, (L - C) * 0.5)) : 3.5;
  const ideal = enterDir === 1 ? L * 0.5 + C * 0.5 : L * 0.5 - C * 0.5;

  if (enterDir === 1) {
    let limit = L - exitMargin;
    for (const sig of map.signals) {
      if (sig.edgeId === targetEdgeId && sig.direction === 1) {
        if (sig.s - 4.5 >= C + 4.5) {
          limit = Math.min(limit, sig.s - 4.5);
        }
      }
    }
    return Math.max(2, Math.min(limit, Math.max(ideal, Math.min(limit, C + 5.0))));
  }

  let limit = exitMargin;
  for (const sig of map.signals) {
    if (sig.edgeId === targetEdgeId && sig.direction === -1) {
      if (L - (sig.s + 4.5) >= C + 4.5) {
        limit = Math.max(limit, sig.s + 4.5);
      }
    }
  }
  return Math.min(L - 2, Math.max(limit, Math.min(ideal, Math.max(limit, L - C - 5.0))));
}

export function planMoveRoute(
  map: YardMapData,
  compiledEdges: Record<string, CompiledEdge>,
  consist: Consist,
  targetEdgeId: string,
  targetS?: number,
  mode: 'move' | 'push_uncouple' = 'move',
  obstacles?: EdgeSpan[],
  requireBerth = false
): PlannedRoute | null {
  const comp = compiledEdges[targetEdgeId];
  if (!comp) return null;
  if (isPassengerPlatform(comp.edge) && !consist.externalMission?.platformStop) return null;

  if (targetS !== undefined) {
    const { stops } = facilityIndex(map);
    const min = Math.max(2, (stops.get(comp.edge.fromNodeId)?.setbackM ?? 0) + 1);
    const max = comp.length - Math.max(2, (stops.get(comp.edge.toNodeId)?.setbackM ?? 0) + 1);
    const clamped = Math.max(min, Math.min(max, targetS));
    return runStateSpaceAStar(
      map,
      compiledEdges,
      consist,
      [{ edgeId: targetEdgeId, stopS: clamped, allowAnyDir: true }],
      obstacles,
      requireBerth
    );
  }

  const stops = spottingStops(map, consist, targetEdgeId);
  if (stops) return runStateSpaceAStar(map, compiledEdges, consist, stops, obstacles, requireBerth);

  const lookups = buildMapLookups(map);
  const fromNode = lookups.nodeMap.get(comp.edge.fromNodeId);
  const toNode = lookups.nodeMap.get(comp.edge.toNodeId);
  if (fromNode?.kind === 'buffer' || toNode?.kind === 'buffer') {
    const smartS = computeSmartTargetS(
      map,
      compiledEdges,
      consist,
      targetEdgeId,
      mode
    );
    return runStateSpaceAStar(
      map,
      compiledEdges,
      consist,
      [{ edgeId: targetEdgeId, stopS: smartS, allowAnyDir: true }],
      obstacles,
      requireBerth
    );
  }

  // Double-ended edge: evaluate both entry directions with their respective smart stop points
  const sDir1 = computeSmartTargetS(
    map,
    compiledEdges,
    consist,
    targetEdgeId,
    mode,
    1
  );
  const sDirNeg1 = computeSmartTargetS(
    map,
    compiledEdges,
    consist,
    targetEdgeId,
    mode,
    -1
  );
  return runStateSpaceAStar(
    map,
    compiledEdges,
    consist,
    [
      { edgeId: targetEdgeId, stopS: sDir1, requiredDir: 1 },
      { edgeId: targetEdgeId, stopS: sDirNeg1, requiredDir: -1 },
    ],
    obstacles,
    requireBerth
  );
}

export function planCoupleRoute(
  map: YardMapData,
  compiledEdges: Record<string, CompiledEdge>,
  consist: Consist,
  targetConsist: Consist,
  preferredEnd: 'auto' | 'east' | 'west' = 'auto',
  obstacles?: EdgeSpan[],
  requireBerth = false
): PlannedRoute | null {
  const mission = consist.externalMission;
  const pickup = consist.controlMode === 'external_ai' && mission?.kind === 'outbound_pickup';
  const ends = pickupEnds(targetConsist, compiledEdges, map.signalSystem, consist.vehicles);
  const goals: GoalTarget[] = [];
  for (const side of ['east', 'west'] as const) {
    const { endpoint, valid } = ends[side];
    if (preferredEnd !== 'auto' && side !== preferredEnd) continue;
    if (pickup && !valid) continue;
    if (!couplingClearance(map, endpoint, computeConsistLength(consist.vehicles)).valid) continue;
    goals.push({
      edgeId: endpoint.edgeId,
      stopS: endpoint.s,
      requiredDir: endpoint.dir === 1 ? -1 : 1,
      contactObstacles: pickup || requireBerth ? obstacles ?? [] : undefined,
    });
  }
  if (!pickup && !requireBerth) return runStateSpaceAStar(map, compiledEdges, consist, goals, obstacles);

  // Only the final contact may enter the cut. An earlier reversing leg
  // through it would strand the shunter at the previous signal.
  const spans = evaluateConsistGeometry(targetConsist, compiledEdges).occupiedEdgeSpans;
  const blocked = [...(obstacles ?? []), ...spans];
  if (!pickup) return runStateSpaceAStar(map, compiledEdges, consist, goals, blocked, requireBerth);
  // The exit route's leading end is authoritative on rotated and curved maps.
  if (goals.length === 2) {
    const exit = planDispatchRoute(map, compiledEdges, targetConsist, mission.exitPortalNodeId);
    const departure = exit?.legs.at(-1);
    if (departure) {
      const eastLeads = ends.east.atA === (departure.directionMode === 'forward');
      const preferred = goals[eastLeads ? 0 : 1];
      const route = runStateSpaceAStar(map, compiledEdges, consist, [preferred], blocked);
      if (route) return route;
    }
  }
  return runStateSpaceAStar(map, compiledEdges, consist, goals, blocked);
}

export function planDispatchRoute(
  map: YardMapData,
  compiledEdges: Record<string, CompiledEdge>,
  consist: Consist,
  portalNodeId: string,
  obstacles?: EdgeSpan[],
  requireBerth = false
): PlannedRoute | null {
  const lookups = buildMapLookups(map);
  const portal = lookups.nodeMap.get(portalNodeId);
  if (!portal || portal.kind !== 'portal') return null;
  const connected = lookups.nodeEdges.get(portalNodeId);
  if (!connected || connected.length === 0) return null;
  const edge = connected[0];
  const comp = compiledEdges[edge.id];
  // Travel direction into the portal
  const intoDir: 1 | -1 = getNodeEdgeDir(edge, portalNodeId) === 1 ? -1 : 1;
  const stopS = intoDir === 1 ? comp.length - 0.5 : 0.5;

  return runStateSpaceAStar(
    map,
    compiledEdges,
    consist,
    [{ edgeId: edge.id, stopS, requiredDir: intoDir }],
    obstacles,
    requireBerth
  );
}
