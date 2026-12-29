// Pure headless upgrade tech tree & effect queries (ZERO React / DOM / Canvas imports).

import { SimState, TrackEdge, UpgradeId, UpgradeState } from './types';

export interface UpgradeDef {
  id: UpgradeId;
  category: 'signaling' | 'platform';
  title: string;
  description: string;
  cost: number;
  requires?: UpgradeId[];
}

export const DEFAULT_INITIAL_FUNDS = 30000;
export const MANUAL_THROW_SEC = 2.5;
export const ELECTRIC_THROW_SEC = 0.4;

export const UPGRADE_CATALOG: UpgradeDef[] = [
  {
    id: 'track_circuit',
    category: 'signaling',
    title: '轨道电路与占用锁闭',
    description: '升级至阶段 1：占用区段高亮显示，压占道岔自动锁闭禁止误扳脱轨。',
    cost: 12000,
  },
  {
    id: 'electric_switches',
    category: 'signaling',
    title: '电动转辙机',
    description: '全站道岔扳动时间由 2.5s 缩减至 0.4s，现场更换为工业灰电动转辙机箱体。',
    cost: 15000,
    requires: ['track_circuit'],
  },
  {
    id: 'interlocking',
    category: 'signaling',
    title: '微机联锁与一键排进路',
    description: '升级至阶段 2：解锁「始端→终端」一键排进路、敌对进路互斥锁闭与出清自动复红。',
    cost: 28000,
    requires: ['electric_switches'],
  },
  {
    id: 'ars_auto_routing',
    category: 'signaling',
    title: '阶段 3 · CTC/ARS 自动进路系统',
    description: '大站 CTC 调度自动化：可分别启停「正线绿波自动放行」与「调车/接发自动逐段排路」，支持单车扣车。',
    cost: 45000,
    requires: ['interlocking', 'electric_switches'],
  },
  {
    id: 'p1_crane_1',
    category: 'platform',
    title: 'P1 煤炭卸车机 I 级',
    description: '1 号散货站台装卸效率提升至 1.6×。',
    cost: 10000,
  },
  {
    id: 'p1_crane_2',
    category: 'platform',
    title: 'P1 翻车机自动线 II 级',
    description: '1 号散货站台装卸效率提升至 2.4×。',
    cost: 20000,
    requires: ['p1_crane_1'],
  },
  {
    id: 'p2_dock_1',
    category: 'platform',
    title: 'P2 仓储叉车扩编 I 级',
    description: '2 号棚车仓库装卸效率提升至 1.6×。',
    cost: 10000,
  },
  {
    id: 'p2_dock_2',
    category: 'platform',
    title: 'P2 自动化月台 II 级',
    description: '2 号棚车仓库装卸效率提升至 2.4×。',
    cost: 20000,
    requires: ['p2_dock_1'],
  },
  {
    id: 'p3_container',
    category: 'platform',
    title: 'P3 龙门吊与集装箱业务',
    description: '正式开放高收益集装箱急单外发/到达合同。',
    cost: 16000,
  },
  {
    id: 'p3_hazmat',
    category: 'platform',
    title: 'P3 油品危化品专营执照',
    description: '解锁高价油罐车专列（外发须遵守机车与油罐车之间挂隔离车规章）。',
    cost: 24000,
    requires: ['p3_container'],
  },
];

export function createDefaultUpgrades(): UpgradeState {
  return {
    unlocked: [],
    electricSwitches: false,
    arsAutoRouting: false,
    p1Level: 0,
    p2Level: 0,
    p3ContainerUnlocked: false,
    p3HazmatUnlocked: false,
  };
}

export function getSwitchThrowDuration(upgrades: UpgradeState | undefined): number {
  return upgrades?.electricSwitches ? ELECTRIC_THROW_SEC : MANUAL_THROW_SEC;
}

export function getPlatformSpeedMultiplier(
  upgrades: UpgradeState | undefined,
  edgeId: string,
  edge?: TrackEdge
): number {
  if (!upgrades) return 1.0;
  if (edgeId === 'E_P1') {
    if (upgrades.p1Level >= 2) return 2.4;
    if (upgrades.p1Level >= 1) return 1.6;
    return 1.0;
  }
  if (edgeId === 'E_P2') {
    if (upgrades.p2Level >= 2) return 2.4;
    if (upgrades.p2Level >= 1) return 1.6;
    return 1.0;
  }
  if (edgeId === 'E_P3') {
    if (upgrades.p3HazmatUnlocked) return 1.8;
    if (upgrades.p3ContainerUnlocked) return 1.4;
    return 1.0;
  }
  // Map-agnostic fallback based on platform cargo types
  const cargos = edge?.platformCargoTypes ?? [];
  let mult = 1.0;
  if (cargos.includes('coal') || cargos.includes('ore')) {
    mult = Math.max(mult, upgrades.p1Level >= 2 ? 2.4 : upgrades.p1Level >= 1 ? 1.6 : 1.0);
  }
  if (cargos.includes('general')) {
    mult = Math.max(mult, upgrades.p2Level >= 2 ? 2.4 : upgrades.p2Level >= 1 ? 1.6 : 1.0);
  }
  if (cargos.includes('container') || cargos.includes('fuel')) {
    mult = Math.max(
      mult,
      upgrades.p3HazmatUnlocked ? 1.8 : upgrades.p3ContainerUnlocked ? 1.4 : 1.0
    );
  }
  return mult;
}

export function getUpgradeDef(id: UpgradeId): UpgradeDef | undefined {
  return UPGRADE_CATALOG.find((u) => u.id === id);
}

export function canPurchaseUpgrade(
  state: SimState,
  id: UpgradeId
): { ok: boolean; reason?: string } {
  const def = getUpgradeDef(id);
  if (!def) return { ok: false, reason: '未知升级项' };
  if (state.upgrades.unlocked.includes(id)) {
    return { ok: false, reason: '已解锁' };
  }
  if (def.requires) {
    for (const req of def.requires) {
      if (!state.upgrades.unlocked.includes(req)) {
        const reqDef = getUpgradeDef(req);
        return { ok: false, reason: `需先解锁「${reqDef?.title ?? req}」` };
      }
    }
  }
  if (state.funds < def.cost) {
    return { ok: false, reason: `资金不足（需 ¥${def.cost.toLocaleString()}）` };
  }
  return { ok: true };
}

export function purchaseUpgrade(
  state: SimState,
  id: UpgradeId,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): { ok: boolean; reason?: string } {
  const check = canPurchaseUpgrade(state, id);
  if (!check.ok) return check;
  const def = getUpgradeDef(id)!;

  state.funds -= def.cost;
  state.upgrades.unlocked.push(id);

  switch (id) {
    case 'track_circuit':
      if (state.interlockingMode === 'stage0_manual') {
        state.interlockingMode = 'stage1_track_circuit';
      }
      break;
    case 'electric_switches':
      state.upgrades.electricSwitches = true;
      for (const sw of Object.values(state.switches)) {
        sw.throwDurationSec = ELECTRIC_THROW_SEC;
      }
      break;
    case 'interlocking':
      state.interlockingMode = 'stage2_interlocking';
      break;
    case 'ars_auto_routing':
      state.upgrades.arsAutoRouting = true;
      state.arsMainlineEnabled = true;
      state.arsShuntingEnabled = true;
      break;
    case 'p1_crane_1':
      state.upgrades.p1Level = Math.max(state.upgrades.p1Level, 1);
      break;
    case 'p1_crane_2':
      state.upgrades.p1Level = Math.max(state.upgrades.p1Level, 2);
      break;
    case 'p2_dock_1':
      state.upgrades.p2Level = Math.max(state.upgrades.p2Level, 1);
      break;
    case 'p2_dock_2':
      state.upgrades.p2Level = Math.max(state.upgrades.p2Level, 2);
      break;
    case 'p3_container':
      state.upgrades.p3ContainerUnlocked = true;
      break;
    case 'p3_hazmat':
      state.upgrades.p3HazmatUnlocked = true;
      break;
  }

  logFn?.('info', `已升级设施「${def.title}」（-¥${def.cost.toLocaleString()}）`);
  return { ok: true };
}
