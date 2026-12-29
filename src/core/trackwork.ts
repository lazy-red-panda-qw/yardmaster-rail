import { sampleEdge } from './geometry';
import type {
  CompiledEdge, NodePortRoute, RoutePosition, SwitchPosition, SwitchRuntimeState,
  TrackNode, TrackworkAssemblyKind, TurnoutNumber,
} from './types';

export const TURNOUT_STANDARDS = {
  6: { maxSpeedKmh: 25, curveResistanceFactor: 1.80 },
  8: { maxSpeedKmh: 25, curveResistanceFactor: 1.45 },
  9: { maxSpeedKmh: 30, curveResistanceFactor: 1.30 },
  12: { maxSpeedKmh: 45, curveResistanceFactor: 1.15 },
  16: { maxSpeedKmh: 60, curveResistanceFactor: 1.08 },
} as const;

export const TURNOUT_NUMBERS: readonly TurnoutNumber[] = [6, 8, 9, 12, 16];
export const STANDARD_GAUGE_M = 1.435;

export function measureFrog(first: CompiledEdge, second: CompiledEdge, nodeId: string) {
  const length = Math.min(first.length, second.length);
  function outward(comp: CompiledEdge, s: number) {
    const forward = comp.edge.fromNodeId === nodeId;
    if (!forward && comp.edge.toNodeId !== nodeId) throw new Error('辙叉分支未连接到指定节点');
    const p = sampleEdge(comp, forward ? s : comp.length - s);
    return { ...p, angle: p.angle + (forward ? 0 : Math.PI) };
  }
  function offset(s: number) {
    const a = outward(first, s);
    const b = outward(second, s);
    return Math.abs((b.y - a.y) * Math.cos(a.angle) - (b.x - a.x) * Math.sin(a.angle));
  }
  // Bracket the first gauge crossing, then refine it to sub-millimetre precision.
  let s = 0;
  while (s < length && offset(s) < STANDARD_GAUGE_M) s = Math.min(length, s + 0.25);
  const reachedGauge = offset(s) >= STANDARD_GAUGE_M;
  if (reachedGauge) {
    let lo = Math.max(0, s - 0.25);
    for (let i = 0; i < 16; i++) {
      const mid = (s + lo) / 2;
      if (offset(mid) < STANDARD_GAUGE_M) lo = mid;
      else s = mid;
    }
  }
  const tangent = (comp: CompiledEdge) => {
    const a = outward(comp, Math.max(0, s - 0.35));
    const b = outward(comp, Math.min(comp.length, s + 0.35));
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const alphaRad = Math.acos(Math.max(-1, Math.min(1, Math.cos(tangent(first) - tangent(second)))));
  const rawNumber = 1 / (2 * Math.tan(alphaRad / 2));
  const turnoutNumber = TURNOUT_NUMBERS.reduce((best, n) =>
    Math.abs(rawNumber - n) < Math.abs(rawNumber - best) ? n : best,
    16 as TurnoutNumber);
  return { s, alphaRad, reachedGauge, rawNumber, turnoutNumber };
}

// Turnouts use [toe, branch ...]. Crossings use cyclic ports A,B,C,D.
export function makePortRoutes(
  kind: TrackworkAssemblyKind,
  ports: string[],
  number: TurnoutNumber = 8
): NodePortRoute[] {
  const routes: NodePortRoute[] = [];
  const add = (a: number, b: number, diverging = false) => {
    if (!ports[a] || !ports[b]) throw new Error(`${kind} 缺少端口`);
    const index = routes.length;
    routes.push({
      id: `r${index}`, index, edgePair: [ports[a], ports[b]],
      kind: diverging ? 'diverging' : 'through',
      turnoutNumber: kind === 'diamond_crossing' ? null : number,
      ...(diverging ? TURNOUT_STANDARDS[number] : { maxSpeedKmh: null, curveResistanceFactor: 1 }),
    });
  };
  switch (kind) {
    case 'simple_turnout':
    case 'symmetric_wye':
    case 'curved_wye':
      add(0, 1, kind !== 'simple_turnout');
      add(0, 2, true);
      break;
    case 'symmetric_three_way':
    case 'asymmetric_three_way':
      add(0, 1, true);
      add(0, 2);
      add(0, 3, true);
      break;
    case 'diamond_crossing':
    case 'movable_point_diamond':
    case 'single_slip':
    case 'double_slip_inside':
    case 'double_slip_outside':
      add(0, 2);
      add(1, 3);
      if (kind.includes('slip')) add(0, 3, true);
      if (kind.startsWith('double_slip')) add(1, 2, true);
      break;
    default:
      throw new Error(`${kind} 由多个节点或轨道段组成`);
  }
  return routes;
}

export function nodeRoutes(node: TrackNode): NodePortRoute[] {
  if (node.routes) return node.routes;
  const sw = node.switchConfig;
  if (sw) return makePortRoutes(node.assemblyKind ?? 'simple_turnout',
    [sw.facingEdgeId, sw.straightEdgeId, sw.divergingEdgeId], node.turnoutNumber ?? sw.turnoutNumber);
  const cr = node.crossingConfig;
  if (cr) return makePortRoutes(node.assemblyKind ?? 'diamond_crossing',
    [cr.pairA[0], cr.pairB[0], cr.pairA[1], cr.pairB[1]], node.turnoutNumber);
  return [];
}

export function pairedEdge(route: NodePortRoute, edgeId: string): string | undefined {
  const [a, b] = route.edgePair;
  return a === edgeId ? b : b === edgeId ? a : undefined;
}

export function transitionRoute(node: TrackNode, from: string, to: string) {
  return nodeRoutes(node).find((r) => pairedEdge(r, from) === to);
}

export function positionIndex(value: RoutePosition | 'normal' | 'reverse'): number {
  if (typeof value === 'number') return value;
  return value === 'diverging' || value === 'reverse' ? 1 : 0;
}

export function routePosition(index: number): RoutePosition {
  if (index === 0) return 'straight';
  if (index === 1) return 'diverging';
  if (index === 2 || index === 3) return index;
  throw new Error(`无效道岔路由序号 ${index}`);
}

export function legacyPosition(index: number): 'normal' | 'reverse' {
  if (index !== 0 && index !== 1) throw new Error('多态路由无法用二元字段表示');
  return index ? 'reverse' : 'normal';
}

export function binaryPosition(index: number): SwitchPosition {
  return index === 0 ? 'straight' : 'diverging';
}

export function activeIndex(sw: SwitchRuntimeState): number {
  return sw.routeIndex ?? positionIndex(sw.position);
}

export function targetIndex(sw: SwitchRuntimeState): number {
  return sw.targetRouteIndex ?? positionIndex(sw.targetPosition);
}

export function bladeTarget(sw: SwitchRuntimeState, count: number): number {
  return targetIndex(sw) / (count - 1);
}

// Interrupting a multi-way throw must preserve every actuator's current position.
// A single scalar cannot describe a transition directly from e.g. route 3 to 0.
export function routeWeight(sw: SwitchRuntimeState, index: number): number {
  if (sw.routeIndex === undefined) return index === 1 ? sw.bladePos : 1 - sw.bladePos;
  if (!sw.moving) return Number(sw.routeIndex === index);
  const start = sw.startRouteWeights?.[index] ?? Number(sw.routeIndex === index);
  const t = sw.progress * sw.progress * (3 - 2 * sw.progress);
  return start + (Number(targetIndex(sw) === index) - start) * t;
}

export function driveSwitch(sw: SwitchRuntimeState, count: number, index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new Error('道岔目标路由不存在');
  if (targetIndex(sw) === index && (sw.moving || activeIndex(sw) === index)) return;
  sw.targetPosition = binaryPosition(index);
  if (count > 2) {
    sw.startRouteWeights = Array.from({ length: count }, (_, i) => routeWeight(sw, i));
    sw.targetRouteIndex = index;
    sw.startBladePos = sw.bladePos;
  }
  sw.moving = true;
  sw.progress = count > 2 ? 0 : 1 - Math.abs(bladeTarget(sw, count) - sw.bladePos);
}

export function routeBadge(node: TrackNode, sw: SwitchRuntimeState): string {
  const routes = nodeRoutes(node);
  const route = routes[sw.moving ? targetIndex(sw) : activeIndex(sw)];
  const number = route?.turnoutNumber;
  return `${number ? '#' + number + ' · ' : ''}${route.index + 1}/${routes.length}`;
}
