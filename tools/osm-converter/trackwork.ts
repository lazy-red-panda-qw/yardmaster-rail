import { compileMapEdges, invalidateMapCaches, sampleEdge } from '../../src/core/geometry';
import { getFoulingTopology, getNodeEntryFoulingDistance } from '../../src/core/topology';
import { makePortRoutes, measureFrog, TURNOUT_NUMBERS } from '../../src/core/trackwork';
import type {
  TrackNode, TrackworkAssemblyKind, TurnoutNumber, Vec2, YardMapData,
} from '../../src/core/types';
import type { OsmNode, OsmTags, OsmWay } from './types';

interface Survey {
  nodes: Map<number, OsmNode>;
  ways: OsmWay[];
  project: (lat: number, lon: number) => Vec2;
  component: Set<number>;
}

function taggedNumber(tags?: OsmTags): TurnoutNumber | undefined {
  const value = tags?.['railway:switch:turnout_number'] ?? tags?.['railway:switch:number'] ??
    tags?.['railway:switch:ratio'] ?? tags?.['railway:turnout_number'] ?? tags?.turnoutNumber;
  if (!value) return;
  const n = Number(value.replace(/^(#|1[:/])/, ''));
  return TURNOUT_NUMBERS.find((item) => item === n);
}

export function applyTrackwork(map: YardMapData, survey?: Survey): YardMapData {
  const compiled = compileMapEdges(map);
  const facilities = map.facilities ??= [];
  const assemblies = map.assemblies ??= [];
  const nodes = new Map(map.nodes.map((node) => [node.id, node]));
  const bearing = (node: TrackNode, edgeId: string) => {
    const c = compiled[edgeId];
    const d = Math.min(c.length, 15);
    const p = sampleEdge(c, c.edge.fromNodeId === node.id ? d : c.length - d);
    return Math.atan2(p.y - node.pos.y, p.x - node.pos.x);
  };
  const angle = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

  for (const node of map.nodes) {
    const tags = survey?.nodes.get(Number(node.id.slice(2)))?.tags;
    const tag = tags?.['railway:switch'];
    if (node.kind === 'buffer') {
      if (facilities.some((f) => f.kind === 'buffer_stop' && f.nodeId === node.id)) continue;
      const hydraulic = /friction|hydraulic/.test(tags?.['railway:buffer_stop'] ?? tags?.buffer_stop ?? '');
      facilities.push({
        id: 'B_' + node.id, kind: 'buffer_stop', nodeId: node.id,
        type: hydraulic ? 'friction_hydraulic' : 'fixed',
        setbackM: hydraulic ? 2 : 0.75, impactToleranceMps: hydraulic ? 1.5 : 0.9,
      });
      continue;
    }
    if (node.routes || (node.kind !== 'switch' && node.kind !== 'crossing')) continue;
    let kind: TrackworkAssemblyKind;
    let ports: string[];
    const sw = node.switchConfig;
    if (sw) {
      kind = node.assemblyKind ?? (tag === 'wye' || tag === 'symmetric_wye' ? 'symmetric_wye' :
        tag === 'curved_wye' ? 'curved_wye' : 'simple_turnout');
      ports = [sw.facingEdgeId, sw.straightEdgeId, sw.divergingEdgeId];
    } else if (node.crossingConfig) {
      const { pairA, pairB } = node.crossingConfig;
      const four = [...pairA, ...pairB];
      if (tag === 'three_way' || tag === 'asymmetric_three_way') {
        const offset = Number(tags?.['railway:switch:offset'] ?? 0);
        kind = tag === 'asymmetric_three_way' || offset > 0 ? 'asymmetric_three_way' : 'symmetric_three_way';
        if (kind === 'asymmetric_three_way') node.bladeOffsetM = offset || 6;
        const separation = (id: string) => four.reduce((sum, other) =>
          sum + Math.abs(angle(bearing(node, id), bearing(node, other))), 0);
        const toe = four.reduce((a, b) => separation(a) > separation(b) ? a : b);
        const axis = bearing(node, toe) + Math.PI;
        const remaining = four.filter((id) => id !== toe).sort((a, b) =>
          angle(bearing(node, a), axis) - angle(bearing(node, b), axis));
        ports = [toe, ...remaining];
        node.initialRouteIndex = 1;
      } else {
        const outside = tag === 'double_slip_outside' || tags?.['railway:switch:blades'] === 'outside';
        kind = tag === 'single_slip' ? 'single_slip' :
          tag === 'double_slip' || outside ? (outside ? 'double_slip_outside' : 'double_slip_inside') :
          tag === 'movable_crossing' ? 'movable_point_diamond' : 'diamond_crossing';
        if (outside) node.outsideBlades = true;
        const a = bearing(node, pairA[0]);
        const b = [...pairB].sort((x, y) => Math.abs(angle(a, bearing(node, x))) - Math.abs(angle(a, bearing(node, y))));
        ports = [pairA[0], b[0], pairA[1], b[1]];
      }
      if (kind !== 'diamond_crossing') {
        node.kind = 'switch';
        delete node.crossingConfig;
      }
    } else continue;
    node.assemblyKind = kind;
    const explicit = node.turnoutNumber ?? sw?.turnoutNumber ?? taggedNumber(tags);
    const number = (a: string, b: string) =>
      explicit ?? measureFrog(compiled[a], compiled[b], node.id).turnoutNumber;
    const grade = sw || kind.includes('three_way') ? number(ports[1], ports[2]) : number(ports[0], ports[1]);
    node.routes = makePortRoutes(kind, ports, grade);
    if (kind.includes('three_way')) {
      node.routes[2] = makePortRoutes(kind, ports, number(ports[2], ports[3]))[2];
    }
  }

  for (const e of map.edges) {
    if (nodes.get(e.fromNodeId)?.switchConfig?.divergingEdgeId === e.id &&
        nodes.get(e.toNodeId)?.switchConfig?.divergingEdgeId === e.id) {
      assemblies.push({ id: 'XO_' + e.id, kind: 'crossover', nodeIds: [e.fromNodeId, e.toNodeId], edgeIds: [e.id] });
    }
  }

  function nearest(point: Vec2) {
    let best: { edgeId: string; s: number; distance: number } | undefined;
    for (const c of Object.values(compiled)) {
      for (let i = 1; i < c.samples.length; i++) {
        const a = c.samples[i - 1];
        const b = c.samples[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)));
        const distance = Math.hypot(point.x - a.x - dx * t, point.y - a.y - dy * t);
        if (!best || distance < best.distance) best = { edgeId: c.edge.id, s: a.s + t * (b.s - a.s), distance };
      }
    }
    if (!best || best.distance > 8) throw new Error('工务设施与轨道偏离超过 8 米');
    return { edgeId: best.edgeId, s: Math.round(best.s * 100) / 100 };
  }

  if (survey) {
    for (const id of survey.component) {
      const n = survey.nodes.get(id)!;
      if (n.tags?.railway !== 'derail' && n.tags?.railway !== 'derailer') continue;
      facilities.push({ kind: 'derailer', id: 'D_' + id, name: n.tags.name ?? '脱轨器',
        ...nearest(survey.project(n.lat, n.lon)), direction: n.tags.direction === 'backward' ? -1 : 1 });
    }
    const bridgeEnds = new Map<number, number>();
    for (const way of survey.ways) {
      if (!way.tags?.['bridge:movable'] && way.tags?.bridge !== 'movable') continue;
      for (const id of [way.nodes[0], way.nodes[way.nodes.length - 1]]) {
        bridgeEnds.set(id, (bridgeEnds.get(id) ?? 0) + 1);
      }
    }
    for (const [id, count] of bridgeEnds) {
      if (count !== 1) continue;
      const n = survey.nodes.get(id)!;
      const point = survey.project(n.lat, n.lon);
      const anchor = nearest(point);
      const bridge = map.scenery?.find((item) => item.kind === 'bridge_deck' &&
        Math.hypot(item.x - point.x, item.y - point.y) < 100);
      const p = sampleEdge(compiled[anchor.edgeId], anchor.s);
      const along = bridge ? (bridge.x - p.x) * Math.cos(p.angle) + (bridge.y - p.y) * Math.sin(p.angle) : 1;
      facilities.push({ kind: 'expansion_joint', id: 'J_' + id, ...anchor, direction: along > 0 ? 1 : -1,
        bridgeId: bridge?.id ?? 'bridge_' + id, name: (bridge?.text ?? '活动桥') + ' · 伸缩调节器',
        inspection: '检查尖轨滑移、伸缩余量与扣件' });
    }
  }

  const topo = getFoulingTopology(map, compiled);
  function protect(code: string, nodeName: string, name: string) {
    const edge = map.edges.find((e) => e.code === code);
    const node = map.nodes.find((n) => n.name === nodeName);
    if (!edge || !node || (node.id !== edge.fromNodeId && node.id !== edge.toNodeId)) {
      throw new Error(`防溜点不在指定咽喉：${code} / ${nodeName}`);
    }
    if (facilities.some((d) => d.kind === 'derailer' && d.edgeId === edge.id)) return;
    const distance = Math.max(12, getNodeEntryFoulingDistance(topo, edge.id, node.id) + 4);
    const from = node.id === edge.fromNodeId;
    facilities.push({ kind: 'derailer', id: 'D_' + edge.id, edgeId: edge.id, name,
      direction: from ? -1 : 1, s: from ? distance : compiled[edge.id].length - distance });
  }
  if (map.id === 'yokkaichi_jr_yard_v1') {
    protect('PT1-1', 'SW20', '港线防溜');
    protect('CS1-1', 'SW26', '炼油专用线防溜');
    protect('CM1-1', 'SW24', '水泥线防溜');
  }
  if (map.id === 'oakridge_industrial_yard') protect('PL2', 'P2岔', '油品线防溜');
  // Scenario gradients (per mille), not elevations surveyed from OSM.
  // Increasing s points away from the protected industrial necks.
  const grades: Record<string, Record<string, number>> = {
    yokkaichi_jr_yard_v1: { 'PT1-1': 6, 'CS1-1': 5, 'CM1-1': 4, 'PT1-4': 4, 'PT1-5': -4 },
    oakridge_industrial_yard: { IL: 3, PL1: 3, PL2: 5, P1: 4, P2: 4, P3: 5 },
    trackwork_proving_ground: { TEST: -5 },
  };
  for (const edge of map.edges) {
    const grade = grades[map.id]?.[edge.code];
    if (grade === undefined) continue;
    edge.gradePermille = grade;
    const joint = facilities.find((f) => f.kind === 'expansion_joint' && f.edgeId === edge.id);
    if (joint?.kind === 'expansion_joint' && joint.direction === 1) edge.gradeEndS = joint.s;
    if (joint?.kind === 'expansion_joint' && joint.direction === -1) edge.gradeStartS = joint.s;
  }
  invalidateMapCaches(map);
  return map;
}
