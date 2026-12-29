// Pure headless DAG view model & multi-map facility mapping for the upgrade tech tree.
// ZERO React / DOM / Canvas imports; ZERO changes to upgrade IDs, costs, or save schema.

import {
  CargoType,
  SimState,
  TrackEdge,
  UpgradeId,
  YardMapData,
} from './types';
import { UPGRADE_CATALOG, UpgradeDef } from './upgrades';

export type UpgradeBranch = 'interlocking' | 'industry' | 'license';
export type UpgradeColumnKey = 'signaling' | 'bulk' | 'general' | 'license';
export type UpgradeNodeStatus =
  | 'unlocked'
  | 'available'
  | 'insufficient_funds'
  | 'locked';
export type UpgradeEdgeState = 'unlocked' | 'ready' | 'locked';

export interface UpgradePrereqDetail {
  id: UpgradeId;
  title: string;
  met: boolean;
}

export interface UpgradeAffectedEdge {
  edgeId: string;
  code: string;
}

export interface UpgradeGraphNode {
  id: UpgradeId;
  branch: UpgradeBranch;
  column: UpgradeColumnKey;
  tier: number;
  stageTag: string;
  displayTitle: string;
  displayDescription: string;
  cost: number;
  effectDelta: string;
  affectedTargets: string[];
  affectedEdges: UpgradeAffectedEdge[];
  status: UpgradeNodeStatus;
  missingFunds: number;
  isInitialEquipped: boolean;
  prereqDetails: UpgradePrereqDetail[];
  upstreamIds: UpgradeId[];
  downstreamIds: UpgradeId[];
}

export interface UpgradeBaselineNode {
  id: 'baseline_stage0';
  isBaseline: true;
  branch: 'interlocking';
  tier: 0;
  stageTag: string;
  displayTitle: string;
  displayDescription: string;
  effectDelta: string;
  affectedTargets: string[];
  status: 'unlocked';
  connectsToId: 'track_circuit';
}

export interface UpgradeGraphEdge {
  fromId: UpgradeId;
  toId: UpgradeId;
  state: UpgradeEdgeState;
}

export interface UpgradeGraphModel {
  baselineNode: UpgradeBaselineNode;
  nodes: UpgradeGraphNode[];
  nodeMap: Record<UpgradeId, UpgradeGraphNode>;
  edges: UpgradeGraphEdge[];
}

function getInitialEquippedSet(map: YardMapData): Set<UpgradeId> {
  const set = new Set<UpgradeId>();
  const mode = map.initialInterlockingMode ?? 'stage0_manual';
  if (mode === 'stage1_track_circuit') set.add('track_circuit');
  if (mode === 'stage2_interlocking') {
    set.add('track_circuit');
    set.add('interlocking');
  }
  if (Array.isArray(map.initialUpgrades)) {
    for (const uid of map.initialUpgrades) {
      set.add(uid);
      if (uid === 'interlocking') set.add('track_circuit');
      if (uid === 'ars_auto_routing') {
        set.add('track_circuit');
        set.add('electric_switches');
        set.add('interlocking');
      }
    }
  } else if (map.initialUpgrades && typeof map.initialUpgrades === 'object') {
    const p = map.initialUpgrades;
    if (Array.isArray(p.unlocked)) {
      for (const uid of p.unlocked) set.add(uid);
    }
    if (p.electricSwitches) {
      set.add('track_circuit');
      set.add('electric_switches');
    }
    if (p.arsAutoRouting) {
      set.add('track_circuit');
      set.add('electric_switches');
      set.add('interlocking');
      set.add('ars_auto_routing');
    }
    if ((p.p1Level ?? 0) >= 1) set.add('p1_crane_1');
    if ((p.p1Level ?? 0) >= 2) set.add('p1_crane_2');
    if ((p.p2Level ?? 0) >= 1) set.add('p2_dock_1');
    if ((p.p2Level ?? 0) >= 2) set.add('p2_dock_2');
    if (p.p3ContainerUnlocked) set.add('p3_container');
    if (p.p3HazmatUnlocked) set.add('p3_hazmat');
  }
  return set;
}

function findPlatformEdgesByCargos(
  map: YardMapData,
  cargos: CargoType[]
): TrackEdge[] {
  return map.edges
    .filter(
      (e) =>
        e.trackType === 'platform' &&
        (e.platformCargoTypes ?? []).some((c) => cargos.includes(c))
    )
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
}

function uniqueCodes(edges: TrackEdge[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of edges) {
    if (!seen.has(e.code)) {
      seen.add(e.code);
      out.push(e.code);
    }
  }
  return out;
}

function resolveDepotPrefixLabel(
  state: SimState,
  edges: TrackEdge[],
  cargos: CargoType[]
): string {
  const edgeIds = new Set(edges.map((e) => e.id));
  const depots = Object.values(state.industry?.depots ?? {}).filter(
    (d) => edgeIds.has(d.platformEdgeId) && cargos.includes(d.cargoType)
  );
  if (depots.length > 0) {
    const names = [...new Set(depots.map((d) => d.label.split(' ')[0]))];
    return names.join(' / ');
  }
  const names = [...new Set(edges.map((e) => e.name).filter(Boolean))];
  return names.join(' / ');
}

function getBranchAndColumn(id: UpgradeId): {
  branch: UpgradeBranch;
  column: UpgradeColumnKey;
  stageTag: string;
} {
  switch (id) {
    case 'track_circuit':
      return { branch: 'interlocking', column: 'signaling', stageTag: '阶段 1' };
    case 'electric_switches':
      return { branch: 'interlocking', column: 'signaling', stageTag: '转辙升级' };
    case 'interlocking':
      return { branch: 'interlocking', column: 'signaling', stageTag: '阶段 2' };
    case 'ars_auto_routing':
      return { branch: 'interlocking', column: 'signaling', stageTag: '阶段 3' };
    case 'p1_crane_1':
      return { branch: 'industry', column: 'bulk', stageTag: 'I 级' };
    case 'p1_crane_2':
      return { branch: 'industry', column: 'bulk', stageTag: 'II 级' };
    case 'p2_dock_1':
      return { branch: 'industry', column: 'general', stageTag: 'I 级' };
    case 'p2_dock_2':
      return { branch: 'industry', column: 'general', stageTag: 'II 级' };
    case 'p3_container':
      return { branch: 'license', column: 'license', stageTag: '业务执照' };
    case 'p3_hazmat':
      return { branch: 'license', column: 'license', stageTag: '危化执照' };
  }
}

function resolveDynamicCopy(
  state: SimState,
  def: UpgradeDef,
  isOakridge: boolean,
  switchCount: number,
  signalCount: number
): {
  displayTitle: string;
  displayDescription: string;
  effectDelta: string;
  affectedTargets: string[];
  affectedEdges: UpgradeAffectedEdge[];
} {
  const map = state.map;

  switch (def.id) {
    case 'track_circuit':
      return {
        displayTitle: def.title,
        displayDescription: def.description,
        effectDelta: '占用高亮 · 压岔锁闭',
        affectedTargets: [`全站 ${switchCount} 组道岔`, '全站轨道电路'],
        affectedEdges: [],
      };
    case 'electric_switches':
      return {
        displayTitle: def.title,
        displayDescription: `全站道岔扳动耗时由 2.5s 缩减至 0.4s，升级为工业灰电动转辙机。`,
        effectDelta: '2.5s → 0.4s',
        affectedTargets: [`全站 ${switchCount} 组道岔`],
        affectedEdges: [],
      };
    case 'interlocking':
      return {
        displayTitle: def.title,
        displayDescription: '解锁一键排进路、敌对进路互斥锁闭与出清逐段解锁。',
        effectDelta: '一键排路 · 互斥锁闭',
        affectedTargets: [`全站 ${signalCount} 架信号`, '微机联锁'],
        affectedEdges: [],
      };
    case 'ars_auto_routing':
      return {
        displayTitle: def.title,
        displayDescription: '可独立启停「正线绿波自动放行」与「调车/接发自动排路」，支持单车扣车。',
        effectDelta: 'CTC 绿波 · 自动排路',
        affectedTargets: ['正线绿波', '调车自动排路'],
        affectedEdges: [],
      };
    case 'p1_crane_1':
    case 'p1_crane_2': {
      const isLv2 = def.id === 'p1_crane_2';
      const delta = isLv2 ? '1.6× → 2.4×' : '1.0× → 1.6×';
      if (isOakridge) {
        const p1 = map.edges.find((e) => e.id === 'E_P1');
        return {
          displayTitle: def.title,
          displayDescription: def.description,
          effectDelta: delta,
          affectedTargets: ['P1'],
          affectedEdges: p1 ? [{ edgeId: p1.id, code: p1.code }] : [],
        };
      }
      const matched = findPlatformEdgesByCargos(map, ['coal', 'ore']);
      const codes = uniqueCodes(matched);
      if (matched.length === 0) {
        return {
          displayTitle: isLv2 ? '自动化散货卸料线 II 级' : '散货装卸设施 I 级',
          displayDescription: '当前站场暂无散货（煤/矿）作业站台，解锁后仅保留倍率配置。',
          effectDelta: delta,
          affectedTargets: ['当前站场无对应设施'],
          affectedEdges: [],
        };
      }
      const codeLabel = codes.join(' / ');
      const depotName = resolveDepotPrefixLabel(state, matched, ['coal', 'ore']);
      return {
        displayTitle: isLv2
          ? `${codeLabel} 自动化卸料线 II 级`
          : `${codeLabel} 散货装卸设施 I 级`,
        displayDescription: `${depotName ? `${depotName} ` : ''}散货装卸线作业效率提升至 ${isLv2 ? '2.4×' : '1.6×'}。`,
        effectDelta: delta,
        affectedTargets: codes,
        affectedEdges: matched.map((e) => ({ edgeId: e.id, code: e.code })),
      };
    }
    case 'p2_dock_1':
    case 'p2_dock_2': {
      const isLv2 = def.id === 'p2_dock_2';
      const delta = isLv2 ? '1.6× → 2.4×' : '1.0× → 1.6×';
      if (isOakridge) {
        const p2 = map.edges.find((e) => e.id === 'E_P2');
        return {
          displayTitle: def.title,
          displayDescription: def.description,
          effectDelta: delta,
          affectedTargets: ['P2'],
          affectedEdges: p2 ? [{ edgeId: p2.id, code: p2.code }] : [],
        };
      }
      const matched = findPlatformEdgesByCargos(map, ['general']);
      const codes = uniqueCodes(matched);
      if (matched.length === 0) {
        return {
          displayTitle: isLv2 ? '自动化月台 II 级' : '综合货场扩编 I 级',
          displayDescription: '当前站场暂无棚车/成品作业站台，解锁后仅保留倍率配置。',
          effectDelta: delta,
          affectedTargets: ['当前站场无对应设施'],
          affectedEdges: [],
        };
      }
      const codeLabel = codes.join(' / ');
      const depotName = resolveDepotPrefixLabel(state, matched, ['general']);
      return {
        displayTitle: isLv2
          ? `${codeLabel} 自动化月台 II 级`
          : `${codeLabel} 综合货场扩编 I 级`,
        displayDescription: `${depotName ? `${depotName} ` : ''}成品与棚车站台装卸效率提升至 ${isLv2 ? '2.4×' : '1.6×'}。`,
        effectDelta: delta,
        affectedTargets: codes,
        affectedEdges: matched.map((e) => ({ edgeId: e.id, code: e.code })),
      };
    }
    case 'p3_container': {
      if (isOakridge) {
        const p3 = map.edges.find((e) => e.id === 'E_P3');
        return {
          displayTitle: def.title,
          displayDescription: def.description,
          effectDelta: '解锁集装箱 · 1.4×',
          affectedTargets: ['P3'],
          affectedEdges: p3 ? [{ edgeId: p3.id, code: p3.code }] : [],
        };
      }
      const matched = findPlatformEdgesByCargos(map, ['container']);
      const codes = uniqueCodes(matched);
      if (matched.length === 0) {
        return {
          displayTitle: '集装箱龙门吊与业务',
          displayDescription: '当前站场暂无集装箱作业线，仅解锁集装箱合同资格。',
          effectDelta: '解锁集装箱 · 1.4×',
          affectedTargets: ['当前站场无对应设施'],
          affectedEdges: [],
        };
      }
      const codeLabel = codes.join(' / ');
      return {
        displayTitle: `${codeLabel} 集装箱龙门吊与业务`,
        displayDescription: `开放高收益集装箱急单，对应作业线效率提升至 1.4×。`,
        effectDelta: '解锁集装箱 · 1.4×',
        affectedTargets: codes,
        affectedEdges: matched.map((e) => ({ edgeId: e.id, code: e.code })),
      };
    }
    case 'p3_hazmat': {
      if (isOakridge) {
        const p3 = map.edges.find((e) => e.id === 'E_P3');
        return {
          displayTitle: def.title,
          displayDescription: def.description,
          effectDelta: '解锁危化专列 · 1.8×',
          affectedTargets: ['P3'],
          affectedEdges: p3 ? [{ edgeId: p3.id, code: p3.code }] : [],
        };
      }
      const matched = findPlatformEdgesByCargos(map, ['fuel']);
      const codes = uniqueCodes(matched);
      if (matched.length === 0) {
        return {
          displayTitle: '油品危化品专营执照',
          displayDescription: '当前站场暂无油品专用装卸线，仅解锁危化专列资格。',
          effectDelta: '解锁危化专列 · 1.8×',
          affectedTargets: ['当前站场无对应设施'],
          affectedEdges: [],
        };
      }
      const codeLabel = codes.join(' / ');
      const depotName = resolveDepotPrefixLabel(state, matched, ['fuel']);
      return {
        displayTitle: `${codeLabel} 油品危化品专营执照`,
        displayDescription: `${depotName ? `${depotName} ` : ''}解锁燃油运输，效率提升至 1.8×。${map.signalSystem === 'JP' ? '纯油罐专列可直挂，混编须挂隔离车。' : '重油罐车与机车之间须挂隔离车。'}`,
        effectDelta: '解锁危化专列 · 1.8×',
        affectedTargets: codes,
        affectedEdges: matched.map((e) => ({ edgeId: e.id, code: e.code })),
      };
    }
  }
}

/**
 * Pure read-only builder transforming `UPGRADE_CATALOG` + live `SimState` into a DAG view model
 * with multi-map dynamic facility copy, 4-state status, recursive upstream/downstream IDs, and real edges.
 */
export function buildUpgradeGraph(state: SimState): UpgradeGraphModel {
  const map = state.map;
  const isOakridge =
    map.id === 'oakridge_industrial_yard' ||
    map.id.startsWith('industrial_branch_yard') ||
    map.edges.some((e) => e.id === 'E_P1');
  const switchCount = map.nodes.filter((n) => n.kind === 'switch').length;
  const signalCount = map.signals.length;
  const unlockedSet = new Set(state.upgrades.unlocked);
  const initialEquippedSet = getInitialEquippedSet(map);

  const defById = new Map<UpgradeId, UpgradeDef>();
  const childrenMap = new Map<UpgradeId, UpgradeId[]>();
  for (const def of UPGRADE_CATALOG) {
    defById.set(def.id, def);
    childrenMap.set(def.id, []);
  }
  for (const def of UPGRADE_CATALOG) {
    for (const req of def.requires ?? []) {
      childrenMap.get(req)?.push(def.id);
    }
  }

  // Compute topological tier (longest prerequisite path, starting at 1)
  const tierMemo = new Map<UpgradeId, number>();
  const visiting = new Set<UpgradeId>();
  const getTier = (id: UpgradeId): number => {
    const cached = tierMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 1;
    visiting.add(id);
    const def = defById.get(id);
    const reqs = def?.requires ?? [];
    const tier =
      reqs.length === 0 ? 1 : 1 + Math.max(...reqs.map((r) => getTier(r)));
    visiting.delete(id);
    tierMemo.set(id, tier);
    return tier;
  };

  const collectRecursive = (
    startId: UpgradeId,
    nextFn: (id: UpgradeId) => UpgradeId[]
  ): UpgradeId[] => {
    const seen = new Set<UpgradeId>();
    const queue = [...nextFn(startId)];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur === startId || seen.has(cur)) continue;
      seen.add(cur);
      for (const nxt of nextFn(cur)) {
        if (!seen.has(nxt)) queue.push(nxt);
      }
    }
    return [...seen];
  };

  // Pre-compute dynamic display copy so prerequisite chips show accurate map-specific titles
  const copyMap = new Map<
    UpgradeId,
    ReturnType<typeof resolveDynamicCopy>
  >();
  for (const def of UPGRADE_CATALOG) {
    copyMap.set(
      def.id,
      resolveDynamicCopy(state, def, isOakridge, switchCount, signalCount)
    );
  }

  const nodes: UpgradeGraphNode[] = [];
  const nodeMap = {} as Record<UpgradeId, UpgradeGraphNode>;

  for (const def of UPGRADE_CATALOG) {
    const { branch, column, stageTag } = getBranchAndColumn(def.id);
    const copy = copyMap.get(def.id)!;
    const reqs = def.requires ?? [];
    const prereqDetails: UpgradePrereqDetail[] = reqs.map((rid) => ({
      id: rid,
      title: copyMap.get(rid)?.displayTitle ?? defById.get(rid)?.title ?? rid,
      met: unlockedSet.has(rid),
    }));
    const allPrereqsMet = prereqDetails.every((p) => p.met);

    let status: UpgradeNodeStatus;
    let missingFunds = 0;
    if (unlockedSet.has(def.id)) {
      status = 'unlocked';
    } else if (!allPrereqsMet) {
      status = 'locked';
    } else if (state.funds < def.cost) {
      status = 'insufficient_funds';
      missingFunds = def.cost - state.funds;
    } else {
      status = 'available';
    }

    const node: UpgradeGraphNode = {
      id: def.id,
      branch,
      column,
      tier: getTier(def.id),
      stageTag,
      displayTitle: copy.displayTitle,
      displayDescription: copy.displayDescription,
      cost: def.cost,
      effectDelta: copy.effectDelta,
      affectedTargets: copy.affectedTargets,
      affectedEdges: copy.affectedEdges,
      status,
      missingFunds,
      isInitialEquipped: unlockedSet.has(def.id) && initialEquippedSet.has(def.id),
      prereqDetails,
      upstreamIds: collectRecursive(def.id, (id) => defById.get(id)?.requires ?? []),
      downstreamIds: collectRecursive(def.id, (id) => childrenMap.get(id) ?? []),
    };
    nodes.push(node);
    nodeMap[def.id] = node;
  }

  // Strictly real edges derived 1-to-1 from UPGRADE_CATALOG.requires
  const edges: UpgradeGraphEdge[] = [];
  for (const def of UPGRADE_CATALOG) {
    for (const req of def.requires ?? []) {
      const fromUnlocked = unlockedSet.has(req);
      const toUnlocked = unlockedSet.has(def.id);
      const edgeState: UpgradeEdgeState =
        fromUnlocked && toUnlocked
          ? 'unlocked'
          : fromUnlocked
            ? 'ready'
            : 'locked';
      edges.push({ fromId: req, toId: def.id, state: edgeState });
    }
  }

  const baselineNode: UpgradeBaselineNode = {
    id: 'baseline_stage0',
    isBaseline: true,
    branch: 'interlocking',
    tier: 0,
    stageTag: '阶段 0',
    displayTitle: '机械手扳 / 基础闭塞',
    displayDescription: '全站默认人工扳道（2.5s）与基础人工信号闭塞。',
    effectDelta: '基线能力',
    affectedTargets: [`全站 ${switchCount} 组道岔`],
    status: 'unlocked',
    connectsToId: 'track_circuit',
  };

  return { baselineNode, nodes, nodeMap, edges };
}
