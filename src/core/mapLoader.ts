import { YardMapData } from './types';
import { validateMap } from './topology';
import { TURNOUT_STANDARDS } from './trackwork';

export function parseMapJson(jsonText: string): YardMapData {
  const raw = JSON.parse(jsonText) as YardMapData;
  for (const node of raw.nodes) {
    const grade = node.turnoutNumber ?? node.switchConfig?.turnoutNumber;
    if (grade === undefined) continue;
    if (!TURNOUT_STANDARDS[grade]) throw new Error(`道岔 ${node.id} 号数无效`);
    for (const route of node.routes ?? []) {
      route.turnoutNumber = grade;
      if (route.kind === 'diverging') Object.assign(route, TURNOUT_STANDARDS[grade]);
    }
  }
  const result = validateMap(raw);
  if (!result.valid) {
    throw new Error(`地图校验失败:\n- ${result.errors.join('\n- ')}`);
  }
  return raw;
}

// Preserve custom restrictions and the saved topology. Only fill missing
// properties on edges that still match the published track and its endpoints.
export function inheritTrackRules(saved: YardMapData, current: YardMapData): YardMapData {
  if (saved.id !== current.id) return saved;
  const rules = new Map(current.edges.map((edge) => [edge.id, edge]));
  const edges = saved.edges.map((edge) => {
    const rule = rules.get(edge.id);
    if (!rule || rule.code !== edge.code || rule.trackType !== edge.trackType ||
        rule.fromNodeId !== edge.fromNodeId || rule.toNodeId !== edge.toNodeId) return edge;
    const speed = edge.maxSpeedKmh === undefined ? rule.maxSpeedKmh : undefined;
    const reversal = edge.allowSwitchback === undefined ? rule.allowSwitchback : undefined;
    const passenger = edge.passengerPlatform === undefined ? rule.passengerPlatform : undefined;
    const grade = edge.gradePermille === undefined ? rule.gradePermille : undefined;
    const spotting = edge.spotting === undefined ? rule.spotting : undefined;
    if (speed === undefined && reversal === undefined && passenger === undefined && grade === undefined && !spotting) return edge;
    return {
      ...edge,
      ...(grade !== undefined ? { gradePermille: grade, gradeStartS: rule.gradeStartS, gradeEndS: rule.gradeEndS } : {}),
      ...(speed !== undefined ? { maxSpeedKmh: speed, maxSpeedMps: speed / 3.6 } : {}),
      ...(reversal !== undefined ? { allowSwitchback: reversal } : {}),
      ...(passenger !== undefined ? { passengerPlatform: passenger } : {}),
      ...(spotting ? { spotting, platformCargoTypes: [...new Set([...(edge.platformCargoTypes ?? []),
        ...(rule.platformCargoTypes ?? [])])] } : {}),
    };
  });
  const published = new Map(current.nodes.map((n) => [n.id, n]));
  const nodes = saved.nodes.map((node) => {
    const next = published.get(node.id);
    if (!next?.routes || node.routes || next.kind !== node.kind || node.turnoutNumber || node.switchConfig?.turnoutNumber) return node;
    const connected = edges.filter((e) => e.fromNodeId === node.id || e.toNodeId === node.id);
    if (!next.routes.every((r) => r.edgePair.every((id) => connected.some((e) => e.id === id)))) return node;
    return { ...node, assemblyKind: next.assemblyKind, routes: next.routes };
  });
  const sameTopology = edges.length === current.edges.length && edges.every((e) => {
    const other = rules.get(e.id);
    return other?.fromNodeId === e.fromNodeId && other.toNodeId === e.toNodeId;
  });
  return {
    ...saved, edges, nodes,
    trafficProfile: sameTopology && !saved.trafficProfile?.clockface && current.trafficProfile?.clockface
      ? { ...saved.trafficProfile, ...current.trafficProfile } : saved.trafficProfile,
    facilities: saved.facilities ?? (sameTopology ? current.facilities : undefined),
    assemblies: saved.assemblies ?? (sameTopology ? current.assemblies : undefined),
  };
}
