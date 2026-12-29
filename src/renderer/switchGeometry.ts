// Precomputed static turnout cache + lightweight per-frame dynamic blade evaluator.
// Built cleanly on top of the 4 composable primitives in turnoutPrimitives.ts.
// ZERO DOM / Canvas imports so Vitest can verify directly on all map topologies.

import { placePointMachine } from './pointMachine';
import {
  CompiledEdge,
  MapBounds,
  SignalDef,
  SignalSide,
  SignalSystemId,
  SwitchRuntimeState,
  TrackNode,
  Vec2,
  YardMapData,
  getMaxVehicleWidthForMap,
  resolveSignalSide,
  sampleEdge,
} from '../core';
import { STANDARD_GAUGE_M } from './palette';
import { createMapCache } from '../core/mapCache';
export { getTrackDetail, bladeThrow } from './trackworkGeometry';
export type { TrackworkCluster, TrackDetail } from './trackworkGeometry';
import {
  DynamicBladeAssembly,
  FrogAssembly,
  Interval,
  OutwardSample,
  RailCutoutRegistry,
  SleeperExclusionRegistry,
  SleeperLine,
  StaticBladeAssembly,
  TimberingLayout,
  buildBladeAssemblyStatic,
  buildFrogAssembly,
  buildTimberingLayout,
  evaluateBladeAssembly,
  sampleAtDist,
  sampleBranchOutward,
} from './turnoutPrimitives';

export type { SleeperLine, OutwardSample };

export interface StaticTurnoutGeometry {
  nodeId: string;
  toePos: Vec2;
  divSide: 1 | -1;
  bbox: MapBounds;
  frog: FrogAssembly;
  bladesStatic: StaticBladeAssembly;
  timbering: TimberingLayout;
  /** Precomputed overview centerline guides (one per alignment state). */
  guideLineStraight: Vec2[];
  guideLineDiverging: Vec2[];
}

export interface StaticCrossingGeometry {
  nodeId: string;
  pos: Vec2;
  bbox: MapBounds;
  guardLines: Vec2[][];
  flangeTicks: Vec2[][];
}

export interface YardTrackStaticCache {
  turnouts: Record<string, StaticTurnoutGeometry>;
  crossings: Record<string, StaticCrossingGeometry>;
  railCutouts: RailCutoutRegistry;
  sleeperExclusions: SleeperExclusionRegistry;
  /** Precomputed visible continuous rail spans per edge and canonical railSide (+1 right, -1 left). */
  visibleRailSpans: Record<string, { right: Interval[]; left: Interval[] }>;
}

export interface DynamicTurnoutFrame {
  staticGeo: StaticTurnoutGeometry;
  throwT: number;
  blades: DynamicBladeAssembly;
  activeGuideLine: Vec2[];
}

/** Backward-compatible summary returned by `computeTurnoutGeometry` (used by tests & signal checks). */
export interface TurnoutGeometry {
  nodeId: string;
  toePos: Vec2;
  divSide: 1 | -1;
  throwT: number;
  frogPoint: Vec2;
  frogDistStraight: number;
  frogDistDiverging: number;
  frogAngle: number;
  frogValid: boolean;
  extendedSleepers: SleeperLine[];
  divergingBlade: Vec2[];
  straightBlade: Vec2[];
  stretcherBar: SleeperLine;
  throwRod: SleeperLine;
  standPos: Vec2;
  standAngle: number;
  frogVLeft: Vec2[];
  frogVRight: Vec2[];
  wingRailStraight: Vec2[];
  wingRailDiverging: Vec2[];
  guardRailStraight: Vec2[];
  guardRailDiverging: Vec2[];
  activeGuideLine: Vec2[];
  frog: FrogAssembly;
  bladesStatic: StaticBladeAssembly;
  bladesDynamic: DynamicBladeAssembly;
  timbering: TimberingLayout;
}

/** Computes continuous blade throw interpolation: 0 = straight, 1 = diverging. */
export function computeSwitchThrowT(sw: SwitchRuntimeState): number {
  if (typeof sw.bladePos === 'number' && Number.isFinite(sw.bladePos)) {
    return Math.max(0, Math.min(1, sw.bladePos));
  }
  return sw.position === 'straight' ? 0 : 1;
}

function buildGuideLine(samples: OutwardSample[]): Vec2[] {
  const maxD = Math.min(8.5, samples[samples.length - 1]?.d ?? 8.5);
  const pts: Vec2[] = [];
  for (let d = 0.3; d <= maxD + 1e-4; d += 0.6) {
    const s = sampleAtDist(samples, Math.min(maxD, d));
    pts.push({ x: s.x, y: s.y });
  }
  return pts;
}

function buildSingleStaticTurnout(
  node: TrackNode,
  map: YardMapData,
  compiled: Record<string, CompiledEdge>,
  railCutouts: RailCutoutRegistry,
  sleeperExclusions: SleeperExclusionRegistry,
  obstacles: Vec2[] = [],
  halfWidth = getMaxVehicleWidthForMap(map)/2,
): StaticTurnoutGeometry | null {
  const cfg = node.switchConfig;
  if (!cfg) return null;
  const straightComp = compiled[cfg.straightEdgeId];
  const divergingComp = compiled[cfg.divergingEdgeId];
  const facingComp = compiled[cfg.facingEdgeId];
  if (!straightComp || !divergingComp) return null;

  const halfGauge = STANDARD_GAUGE_M * 0.5;
  const scanDist = 36;
  const strSamples = sampleBranchOutward(straightComp, node.id, scanDist, 0.35);
  const divSamples = sampleBranchOutward(divergingComp, node.id, scanDist, 0.35);
  if (strSamples.length < 3 || divSamples.length < 3) return null;

  // Determine which side diverging branch departs relative to straight outward tangent
  const probeDist = Math.min(10, straightComp.length * 0.5, divergingComp.length * 0.5);
  const strProbe = sampleAtDist(strSamples, probeDist);
  const divProbe = sampleAtDist(divSamples, probeDist);
  const nSx = -Math.sin(strProbe.angle);
  const nSy = Math.cos(strProbe.angle);
  const sideDot = (divProbe.x - strProbe.x) * nSx + (divProbe.y - strProbe.y) * nSy;
  const divSide: 1 | -1 = sideDot >= 0 ? 1 : -1;

  // Compose Primitive 2: Frog & Guard Rail Assembly
  const frog = buildFrogAssembly({
    kind: 'acute',
    nodeId: node.id,
    compA: straightComp,
    compB: divergingComp,
    samplesA: strSamples,
    samplesB: divSamples,
    innerSideA: divSide,
    innerSideB: (divSide === 1 ? -1 : 1) as 1 | -1,
    halfGauge,
    minThroatStart: 3.6,
    cutouts: railCutouts,
  });

  // Compose Primitive 3 (static half): Switch Blade Slide Plates & Lead Cutouts
  const bladesStatic = buildBladeAssemblyStatic(
    node.id,
    straightComp,
    divergingComp,
    strSamples,
    divSamples,
    divSide,
    frog.frogDistA,
    railCutouts,
    placePointMachine(strSamples, divSamples, divSide, compiled, halfWidth, halfGauge, obstacles),
    halfGauge,
    frog.throatDistA
  );

  // Compose Primitive 4: Mutual-Exclusion Unified Turnout Timbering
  const timbering = buildTimberingLayout(
    node,
    map,
    compiled,
    straightComp,
    divergingComp,
    facingComp,
    strSamples,
    divSamples,
    divSide,
    frog.frogDistA,
    sleeperExclusions
  );

  let minX = Math.min(node.pos.x, bladesStatic.standPos.x, frog.theoreticalTip.x);
  let maxX = Math.max(node.pos.x, bladesStatic.standPos.x, frog.theoreticalTip.x);
  let minY = Math.min(node.pos.y, bladesStatic.standPos.y, frog.theoreticalTip.y);
  let maxY = Math.max(node.pos.y, bladesStatic.standPos.y, frog.theoreticalTip.y);
  for (const sl of timbering.timbers) {
    minX = Math.min(minX, sl.a.x, sl.b.x);
    maxX = Math.max(maxX, sl.a.x, sl.b.x);
    minY = Math.min(minY, sl.a.y, sl.b.y);
    maxY = Math.max(maxY, sl.a.y, sl.b.y);
  }
  const bboxPad = 12;

  return {
    nodeId: node.id,
    toePos: { x: node.pos.x, y: node.pos.y },
    divSide,
    bbox: {
      minX: minX - bboxPad,
      maxX: maxX + bboxPad,
      minY: minY - bboxPad,
      maxY: maxY + bboxPad,
    },
    frog,
    bladesStatic,
    timbering,
    guideLineStraight: buildGuideLine(strSamples),
    guideLineDiverging: buildGuideLine(divSamples),
  };
}

function buildSingleStaticCrossing(
  node: TrackNode,
  compiled: Record<string, CompiledEdge>
): StaticCrossingGeometry | null {
  const cfg = node.crossingConfig;
  if (!cfg) return null;
  const halfGauge = STANDARD_GAUGE_M * 0.5;
  const guardOffset = halfGauge - 0.17;
  const guardHalfLen = 1.7;
  const flareLen = 0.28;
  const flareOut = 0.08;
  const guardLines: Vec2[][] = [];
  const flangeTicks: Vec2[][] = [];

  for (const pair of [cfg.pairA, cfg.pairB]) {
    const c0 = compiled[pair[0]];
    const c1 = compiled[pair[1]];
    if (!c0 || !c1) continue;
    const s0 = sampleBranchOutward(c0, node.id, 4, 0.5);
    const s1 = sampleBranchOutward(c1, node.id, 4, 0.5);
    if (s0.length < 2 || s1.length < 2) continue;
    const p0 = s0[Math.min(2, s0.length - 1)];
    const p1 = s1[Math.min(2, s1.length - 1)];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dLen = Math.hypot(dx, dy);
    if (dLen < 1e-4) continue;
    const ux = dx / dLen;
    const uy = dy / dLen;
    const nx = -uy;
    const ny = ux;

    for (const side of [-1, 1] as const) {
      const gx = nx * guardOffset * side;
      const gy = ny * guardOffset * side;
      const fx = nx * (guardOffset - flareOut) * side;
      const fy = ny * (guardOffset - flareOut) * side;
      guardLines.push([
        {
          x: node.pos.x - ux * (guardHalfLen + flareLen) + fx,
          y: node.pos.y - uy * (guardHalfLen + flareLen) + fy,
        },
        {
          x: node.pos.x - ux * guardHalfLen + gx,
          y: node.pos.y - uy * guardHalfLen + gy,
        },
        {
          x: node.pos.x + ux * guardHalfLen + gx,
          y: node.pos.y + uy * guardHalfLen + gy,
        },
        {
          x: node.pos.x + ux * (guardHalfLen + flareLen) + fx,
          y: node.pos.y + uy * (guardHalfLen + flareLen) + fy,
        },
      ]);
      // Subtle center flangeway gap accent
      flangeTicks.push([
        {
          x: node.pos.x - ux * 0.42 + nx * halfGauge * side,
          y: node.pos.y - uy * 0.42 + ny * halfGauge * side,
        },
        {
          x: node.pos.x + ux * 0.42 + nx * halfGauge * side,
          y: node.pos.y + uy * 0.42 + ny * halfGauge * side,
        },
      ]);
    }
  }

  return {
    nodeId: node.id,
    pos: { x: node.pos.x, y: node.pos.y },
    bbox: {
      minX: node.pos.x - 6,
      maxX: node.pos.x + 6,
      minY: node.pos.y - 6,
      maxY: node.pos.y + 6,
    },
    guardLines,
    flangeTicks,
  };
}

const staticCacheMap = createMapCache<YardTrackStaticCache>();

/**
 * Returns the cached precomputed static turnout/crossing geometry, rail cutout spans,
 * and sleeper exclusion registry for `map`. Computed once per map load!
 */
export function getYardTrackStaticCache(
  map: YardMapData,
  compiled: Record<string, CompiledEdge>
): YardTrackStaticCache {
  let cached = staticCacheMap.get(map);
  if (cached) return cached;

  const railCutouts = new RailCutoutRegistry();
  const sleeperExclusions = new SleeperExclusionRegistry();
  const turnouts: Record<string, StaticTurnoutGeometry> = {};
  const crossings: Record<string, StaticCrossingGeometry> = {};
  const halfWidth = getMaxVehicleWidthForMap(map)/2;
  const obstacles: Vec2[] = [];
  for (const signal of map.signals) {
    const anchor = computeSignalWorldAnchor(signal, compiled, map.signalSystem);
    if (anchor) obstacles.push(anchor.mastPos);
  }

  for (const node of map.nodes) {
    if (node.kind === 'switch' && node.switchConfig) {
      const st = buildSingleStaticTurnout(
        node,
        map,
        compiled,
        railCutouts,
        sleeperExclusions,
        obstacles,
        halfWidth
      );
      if (st) {
        turnouts[node.id] = st;
        if (st.bladesStatic.standScale) obstacles.push(st.bladesStatic.standPos);
      }
    } else if (node.kind === 'crossing' && node.crossingConfig) {
      const cr = buildSingleStaticCrossing(node, compiled);
      if (cr) crossings[node.id] = cr;
    }
  }

  const visibleRailSpans: Record<string, { right: Interval[]; left: Interval[] }> = {};
  for (const edge of map.edges) {
    const len = compiled[edge.id]?.length ?? 0;
    visibleRailSpans[edge.id] = {
      right: railCutouts.getVisibleSpans(edge.id, 1, len),
      left: railCutouts.getVisibleSpans(edge.id, -1, len),
    };
  }

  cached = { turnouts, crossings, railCutouts, sleeperExclusions, visibleRailSpans };
  staticCacheMap.set(map, cached);
  return cached;
}

/** Fast per-frame dynamic evaluation: ONLY computes moving tapered blades & rods. */
export function evaluateDynamicTurnout(
  staticGeo: StaticTurnoutGeometry,
  sw: SwitchRuntimeState
): DynamicTurnoutFrame {
  const throwT = computeSwitchThrowT(sw);
  const blades = evaluateBladeAssembly(staticGeo.bladesStatic, throwT);
  const activeGuideLine =
    sw.position === 'straight'
      ? staticGeo.guideLineStraight
      : staticGeo.guideLineDiverging;
  return { staticGeo, throwT, blades, activeGuideLine };
}

/**
 * Standalone helper computing full turnout geometry (backward-compatible API for tests).
 */
export function computeTurnoutGeometry(
  node: TrackNode,
  sw: SwitchRuntimeState,
  compiled: Record<string, CompiledEdge>,
  map?: YardMapData
): TurnoutGeometry | null {
  let staticGeo: StaticTurnoutGeometry | null = null;
  if (map) {
    staticGeo = getYardTrackStaticCache(map, compiled).turnouts[node.id] ?? null;
  } else {
    // Minimal synthetic map for isolated single-node unit tests
    const cfg = node.switchConfig;
    if (!cfg) return null;
    const edges = Object.values(compiled).map((c) => c.edge);
    const synthMap: YardMapData = {
      id: '__synth__',
      name: '__synth__',
      description: '',
      version: '1.0',
      bounds: { minX: -1000, maxX: 1000, minY: -1000, maxY: 1000 },
      nodes: [node],
      edges,
      signals: [],
      initialConsists: [],
    };
    const cutouts = new RailCutoutRegistry();
    const exclusions = new SleeperExclusionRegistry();
    staticGeo = buildSingleStaticTurnout(node, synthMap, compiled, cutouts, exclusions);
  }
  if (!staticGeo) return null;

  const dyn = evaluateDynamicTurnout(staticGeo, sw);
  return {
    nodeId: staticGeo.nodeId,
    toePos: staticGeo.toePos,
    divSide: staticGeo.divSide,
    throwT: dyn.throwT,
    frogPoint: staticGeo.frog.theoreticalTip,
    frogDistStraight: staticGeo.frog.frogDistA,
    frogDistDiverging: staticGeo.frog.frogDistB,
    frogAngle: staticGeo.frog.frogAngle,
    frogValid: staticGeo.frog.frogValid,
    extendedSleepers: staticGeo.timbering.timbers,
    divergingBlade: dyn.blades.divergingBladeEdge,
    straightBlade: dyn.blades.straightBladeEdge,
    stretcherBar: dyn.blades.stretcherBar,
    throwRod: dyn.blades.throwRod,
    standPos: staticGeo.bladesStatic.standPos,
    standAngle: staticGeo.bladesStatic.standAngle,
    frogVLeft: staticGeo.frog.frogLegA,
    frogVRight: staticGeo.frog.frogLegB,
    wingRailStraight: staticGeo.frog.wingRailA,
    wingRailDiverging: staticGeo.frog.wingRailB,
    guardRailStraight: staticGeo.frog.guardRailA.rail,
    guardRailDiverging: staticGeo.frog.guardRailB.rail,
    activeGuideLine: dyn.activeGuideLine,
    frog: staticGeo.frog,
    bladesStatic: staticGeo.bladesStatic,
    bladesDynamic: dyn.blades,
    timbering: staticGeo.timbering,
  };
}

export interface SignalWorldAnchor {
  trackPos: Vec2;
  mastPos: Vec2;
  travelAngle: number; // direction trains move when obeying this signal
  facingAngle: number; // direction signal lens faces (opposite travelAngle, facing oncoming trains)
  side: SignalSide;
  sideOffsetM: number;
}

/**
 * Shared exact anchor calculation for both rendering and click hit-testing of signals,
 * strictly honoring map regional preset (`CN`/`US`/`JP`/`EU`) and `sideOverride`.
 */
export function computeSignalWorldAnchor(
  sigDef: SignalDef,
  compiled: Record<string, CompiledEdge>,
  systemId?: SignalSystemId
): SignalWorldAnchor | null {
  const comp = compiled[sigDef.edgeId];
  if (!comp) return null;
  const p = sampleEdge(comp, sigDef.s);
  const travelAngle = sigDef.direction === 1 ? p.angle : p.angle + Math.PI;
  const facingAngle = travelAngle + Math.PI;
  const side = resolveSignalSide(sigDef, systemId);
  const sideSign = side === 'right' ? 1 : -1;
  const sideOffsetM = sigDef.kind === 'main' ? 2.55 : 2.05;
  const nx = -Math.sin(travelAngle) * sideSign;
  const ny = Math.cos(travelAngle) * sideSign;
  return {
    trackPos: { x: p.x, y: p.y },
    mastPos: { x: p.x + nx * sideOffsetM, y: p.y + ny * sideOffsetM },
    travelAngle,
    facingAngle,
    side,
    sideOffsetM,
  };
}
