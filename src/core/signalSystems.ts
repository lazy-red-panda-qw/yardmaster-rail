// Pure headless regional railway signal system definitions (ZERO React / DOM / Canvas imports).
// Simulation logic uses abstract aspects ('red' | 'yellow_diverging' | 'yellow' | 'yellow_green' | 'green' | 'white');
// presentation layer maps them to authentic CN / JP / US / EU housing structures & Kodak 5200 drafting colors.

import { TURNOUT_STANDARDS } from './trackwork';
import {
  InterlockingMode,
  SignalAspect,
  SignalDef,
  SignalMountType,
  SignalRole,
  SignalSide,
  SignalSystemId,
  YardMapData,
} from './types';

export type SignalLampColor =
  | 'red'
  | 'yellow'
  | 'yellow_green'
  | 'green'
  | 'white'
  | 'lunar'
  | 'blue'
  | 'violet'
  | 'off';
export type SignalLampMode = 'steady' | 'flashing';

export type SignalHeadShape =
  | 'cn_pill'
  | 'us_hooded'
  | 'jp_oval'
  | 'eu_rect'
  | 'dwarf_box';

export type SignalHousingKind =
  | 'vertical_3'
  | 'vertical_4'
  | 'vertical_5'
  | 'dual_head_us'
  | 'board_ks_eu'
  | 'dwarf_2_cn'
  | 'dwarf_2_us'
  | 'position_light_jp'
  | 'dwarf_sh_eu';

export type DescriptorLampColor =
  | 'red'
  | 'yellow'
  | 'green'
  | 'blue'
  | 'lunar'
  | 'violet';

export type DescriptorLampState = 'off' | 'on' | 'flashing';

export interface SignalLampDescriptor {
  id: string;
  nx: number;
  ny: number;
  lampColor: DescriptorLampColor;
  state: DescriptorLampState;
  sizeWeight?: number;
}

export type SignalMastPlateStyle = 'white_red_white' | 'number_plate';

export interface SignalRouteIndicator {
  text: string;
  color: 'amber' | 'lunar';
  position: 'bottom' | 'top';
}

export interface SignalVisualDescriptor {
  region: SignalSystemId;
  role: SignalRole;
  housing: SignalHousingKind;
  lamps: SignalLampDescriptor[];
  routeIndicator?: SignalRouteIndicator;
  mastPlate?: SignalMastPlateStyle;
  coneColor: string;
  conePulse?: boolean;
  officialCode: string;
  aspectSummary: string;
  badgeLabel: string;
}

export interface SignalLensDef {
  id: string;
  cx: number;
  cy: number;
  r: number;
  role: SignalLampColor;
}

export interface SignalAuxiliaryUnit {
  kind: 'route_indicator' | 'calling_on' | 'shunt_strip';
  label?: string;
  position: 'top' | 'bottom';
}

export interface SignalHeadLayout {
  shape: SignalHeadShape;
  hasWhiteBorder: boolean;
  lampCount: number;
  arrangement: 'vertical' | 'diagonal';
  /** Lamp color lens per slot, ordered top-to-bottom. */
  slotColors: SignalLampColor[];
  /** ViewBox coordinate space for extensible manual-style SVG rendering. */
  viewBoxW: number;
  viewBoxH: number;
  /** Declarative lens geometry — extend here for 4-aspect / CR / JR signals without rewriting SVG. */
  lenses: SignalLensDef[];
  /** Optional auxiliary indicator unit (route indicator, calling-on strip, etc.). */
  auxiliaryUnit?: SignalAuxiliaryUnit;
}

export interface LitLensSpec {
  id: string;
  color: SignalLampColor;
  mode: SignalLampMode;
}

export interface SignalAspectDisplay {
  /** Which slot indices in `head.slotColors` are illuminated for this abstract aspect. */
  litIndices: number[];
  /** Extensible per-lens illumination specs supporting steady / flashing modes. */
  litLenses: LitLensSpec[];
  /** Primary visual lamp color (drives light cone, top-down lens, and status dot). */
  primaryColor: SignalLampColor;
  /** Authentic regional lamp label, e.g. "蓝灯" or "月白灯". */
  aspectName: string;
  /** Concise railway regulation meaning. */
  meaning: string;
  /** Compact log string, e.g. "蓝灯(禁止调车)". */
  shortSummary: string;
}

export interface SignalSystemPreset {
  id: SignalSystemId;
  name: string;
  shortName: string;
  description: string;
  defaultSide: SignalSide;
  highMast: {
    label: string;
    head: SignalHeadLayout;
    aspects: Record<SignalAspect, SignalAspectDisplay>;
  };
  dwarf: {
    label: string;
    head: SignalHeadLayout;
    aspects: Record<SignalAspect, SignalAspectDisplay>;
  };
}

/** Kodak 5200 low-saturation engineering drafting signal lamp palette. */
export const SIGNAL_LAMP_HEX: Record<SignalLampColor, string> = {
  red: '#D9534F',
  yellow: '#E5A93B',
  yellow_green: '#9BB258',
  green: '#4EBA7F',
  white: '#E8ECEF',
  lunar: '#E8ECEF',
  blue: '#4E86B8',
  violet: '#9A74B8',
  off: '#262320',
};

const CONE_HEX = {
  red: '#D9534F',
  yellow: '#E5A93B',
  yellowGreen: '#9BB258',
  green: '#4EBA7F',
  cnBlue: '#5B7C9E',
  lunar: '#C8D0D4',
  jpStopLunar: '#9E968E',
} as const;

function makeVerticalHighLenses(
  slotColors: [SignalLampColor, SignalLampColor, SignalLampColor]
): SignalLensDef[] {
  return [
    { id: 'top', cx: 20, cy: 16, r: 6.1, role: slotColors[0] },
    { id: 'mid', cx: 20, cy: 33, r: 6.1, role: slotColors[1] },
    { id: 'bot', cx: 20, cy: 50, r: 6.1, role: slotColors[2] },
  ];
}

function makeDwarfLenses(
  slotColors: [SignalLampColor, SignalLampColor]
): SignalLensDef[] {
  return [
    { id: 'top', cx: 20, cy: 16.5, r: 6.6, role: slotColors[0] },
    { id: 'bot', cx: 20, cy: 34.5, r: 6.6, role: slotColors[1] },
  ];
}

function makeDisplay(
  lenses: SignalLensDef[],
  litIndices: number[],
  primaryColor: SignalLampColor,
  aspectName: string,
  meaning: string,
  shortSummary: string,
  mode: SignalLampMode = 'steady'
): SignalAspectDisplay {
  return {
    litIndices,
    litLenses: litIndices.map((idx) => ({
      id: lenses[idx]?.id ?? String(idx),
      color: lenses[idx]?.role ?? primaryColor,
      mode,
    })),
    primaryColor,
    aspectName,
    meaning,
    shortSummary,
  };
}

const cnHighLenses = makeVerticalHighLenses(['green', 'yellow', 'red']);
const cnDwarfLenses = makeDwarfLenses(['white', 'blue']);
const usHighLenses = makeVerticalHighLenses(['green', 'yellow', 'red']);
const usDwarfLenses = makeDwarfLenses(['white', 'red']);
const jpHighLenses = makeVerticalHighLenses(['green', 'yellow', 'red']);
const jpDwarfLenses = makeDwarfLenses(['white', 'red']);
const euHighLenses = makeVerticalHighLenses(['green', 'yellow', 'red']);
const euDwarfLenses = makeDwarfLenses(['white', 'blue']);

export const SIGNAL_SYSTEM_PRESETS: Record<SignalSystemId, SignalSystemPreset> = {
  CN: {
    id: 'CN',
    name: '中国国铁 (CN)',
    shortName: 'CN',
    description: '高柱五灯进站双黄接侧线，三灯区间通过，矮型调车蓝灯禁行 / 月白灯准许。',
    defaultSide: 'right',
    highMast: {
      label: '高柱三灯色灯信号机',
      head: {
        shape: 'cn_pill',
        hasWhiteBorder: true,
        lampCount: 3,
        arrangement: 'vertical',
        slotColors: ['green', 'yellow', 'red'],
        viewBoxW: 40,
        viewBoxH: 66,
        lenses: cnHighLenses,
      },
      aspects: {
        red: makeDisplay(cnHighLenses, [2], 'red', '红灯', '禁止列车越过该信号机', '红灯(禁止越过)'),
        yellow_diverging: makeDisplay(cnHighLenses, [1], 'yellow', '黄闪 (侧股)', '侧股注意 — 经由道岔侧股', '黄闪(侧股)', 'flashing'),
        yellow: makeDisplay(cnHighLenses, [1], 'yellow', '黄灯', '注意 — 前方红灯或终点 · 限速 35 km/h', '黄灯(注意35km/h)'),
        yellow_green: makeDisplay(cnHighLenses, [0, 1], 'yellow_green', '绿黄灯 (减速)', '减速 — 前方第 2 闭塞红灯/侧股 · 限速 65 km/h', '绿黄(减速65km/h)'),
        green: makeDisplay(cnHighLenses, [0], 'green', '绿灯', '准许列车按规定速度运行', '绿灯(准许运行)'),
        white: makeDisplay(cnHighLenses, [0], 'green', '绿灯', '准许列车按规定速度运行', '绿灯(准许运行)'),
      },
    },
    dwarf: {
      label: '矮型调车信号机',
      head: {
        shape: 'dwarf_box',
        hasWhiteBorder: false,
        lampCount: 2,
        arrangement: 'vertical',
        slotColors: ['white', 'blue'],
        viewBoxW: 40,
        viewBoxH: 50,
        lenses: cnDwarfLenses,
      },
      aspects: {
        red: makeDisplay(cnDwarfLenses, [1], 'blue', '蓝灯', '禁止越过该信号机调车', '蓝灯(禁止调车)'),
        white: makeDisplay(cnDwarfLenses, [0], 'white', '月白灯', '准许越过该信号机调车', '月白灯(准许调车)'),
        yellow_diverging: makeDisplay(cnDwarfLenses, [0], 'white', '月白灯', '准许越过该信号机调车', '月白灯(准许调车)'),
        yellow: makeDisplay(cnDwarfLenses, [0], 'white', '月白灯', '准许越过该信号机调车', '月白灯(准许调车)'),
        yellow_green: makeDisplay(cnDwarfLenses, [0], 'white', '月白灯', '准许越过该信号机调车', '月白灯(准许调车)'),
        green: makeDisplay(cnDwarfLenses, [0], 'white', '月白灯', '准许越过该信号机调车', '月白灯(准许调车)'),
      },
    },
  },

  US: {
    id: 'US',
    name: '北美支线 (US)',
    shortName: 'US',
    description: 'GCOR / NORAC 双头圆罩进站（黄/黄 Approach Medium），区间带编号牌，调车月白 Restricting。',
    defaultSide: 'right',
    highMast: {
      label: '高柱遮檐色灯信号机',
      head: {
        shape: 'us_hooded',
        hasWhiteBorder: false,
        lampCount: 3,
        arrangement: 'vertical',
        slotColors: ['green', 'yellow', 'red'],
        viewBoxW: 40,
        viewBoxH: 66,
        lenses: usHighLenses,
      },
      aspects: {
        red: makeDisplay(usHighLenses, [2], 'red', '红灯', 'Stop — 停车并禁止越过', '红灯(Stop)'),
        yellow_diverging: makeDisplay(usHighLenses, [1], 'yellow', 'Flashing Yellow', 'Diverging — 经由道岔侧股', '黄闪(Diverging)', 'flashing'),
        yellow: makeDisplay(usHighLenses, [1], 'yellow', '黄灯', 'Approach — 准备在下一信号前停车 · 限速 35 km/h', '黄灯(Approach)'),
        yellow_green: makeDisplay(usHighLenses, [0, 1], 'yellow_green', 'Approach Medium', 'Advance Approach — 减速至 65 km/h', '绿黄(Approach Med)'),
        green: makeDisplay(usHighLenses, [0], 'green', '绿灯', 'Clear — 按允许速度通过', '绿灯(Clear)'),
        white: makeDisplay(usHighLenses, [0], 'green', '绿灯', 'Clear — 按允许速度通过', '绿灯(Clear)'),
      },
    },
    dwarf: {
      label: '矮型调车信号机',
      head: {
        shape: 'dwarf_box',
        hasWhiteBorder: false,
        lampCount: 2,
        arrangement: 'vertical',
        slotColors: ['white', 'red'],
        viewBoxW: 40,
        viewBoxH: 50,
        lenses: usDwarfLenses,
      },
      aspects: {
        red: makeDisplay(usDwarfLenses, [1], 'red', '红灯', 'Stop — 调车停车等待', '红灯(停车)'),
        white: makeDisplay(usDwarfLenses, [0], 'white', '月白灯', 'Restricting — 准许低速瞭望调车', '月白灯(准许调车)'),
        yellow_diverging: makeDisplay(usDwarfLenses, [0], 'white', '月白灯', 'Restricting — 准许低速瞭望调车', '月白灯(准许调车)'),
        yellow: makeDisplay(usDwarfLenses, [0], 'white', '月白灯', 'Restricting — 准许低速瞭望调车', '月白灯(准许调车)'),
        yellow_green: makeDisplay(usDwarfLenses, [0], 'white', '月白灯', 'Restricting — 准许低速瞭望调车', '月白灯(准许调车)'),
        green: makeDisplay(usDwarfLenses, [0], 'white', '月白灯', 'Restricting — 准许低速瞭望调车', '月白灯(准许调车)'),
      },
    },
  },

  JP: {
    id: 'JP',
    name: '日本铁路 (JP)',
    shortName: 'JP',
    description: '左侧安装椭圆四灯主信号（双黄警戒），调车为灯列式水平/45°双白灯，阶段 2+ 点亮识别紫灯。',
    defaultSide: 'left',
    highMast: {
      label: '椭圆背板色灯信号机',
      head: {
        shape: 'jp_oval',
        hasWhiteBorder: false,
        lampCount: 3,
        arrangement: 'vertical',
        slotColors: ['green', 'yellow', 'red'],
        viewBoxW: 40,
        viewBoxH: 66,
        lenses: jpHighLenses,
      },
      aspects: {
        red: makeDisplay(jpHighLenses, [2], 'red', '红灯 (停止)', '停止现示 — 禁止越过信号机', '红灯(停止)'),
        yellow_diverging: makeDisplay(jpHighLenses, [1], 'yellow', '黄闪 (侧线注意)', '侧股注意 — 经由道岔侧股', '黄闪(侧线)', 'flashing'),
        yellow: makeDisplay(jpHighLenses, [1], 'yellow', '黄灯 (注意)', '注意现示 — 前方红灯或终点 · 限速 35 km/h', '黄灯(注意35km/h)'),
        yellow_green: makeDisplay(jpHighLenses, [0, 1], 'yellow_green', '减速度 (绿黄)', '减速现示 — 前方第 2 闭塞红灯/侧股 · 限速 65 km/h', '绿黄(减速65km/h)'),
        green: makeDisplay(jpHighLenses, [0], 'green', '绿灯 (进行)', '进行现示 — 准许按规定速度运行', '绿灯(进行)'),
        white: makeDisplay(jpHighLenses, [0], 'green', '绿灯 (进行)', '进行现示 — 准许按规定速度运行', '绿灯(进行)'),
      },
    },
    dwarf: {
      label: '地面矮型入换信号机',
      head: {
        shape: 'dwarf_box',
        hasWhiteBorder: false,
        lampCount: 2,
        arrangement: 'vertical',
        slotColors: ['white', 'red'],
        viewBoxW: 40,
        viewBoxH: 50,
        lenses: jpDwarfLenses,
      },
      aspects: {
        red: makeDisplay(jpDwarfLenses, [1], 'red', '红灯 (禁止)', '入换禁止 — 禁止调车越过', '红灯(禁止调车)'),
        white: makeDisplay(jpDwarfLenses, [0], 'white', '白灯 (进行)', '入换进行 — 准许调车越过', '白灯(准许调车)'),
        yellow_diverging: makeDisplay(jpDwarfLenses, [0], 'white', '白灯 (进行)', '入换进行 — 准许调车越过', '白灯(准许调车)'),
        yellow: makeDisplay(jpDwarfLenses, [0], 'white', '白灯 (进行)', '入换进行 — 准许调车越过', '白灯(准许调车)'),
        yellow_green: makeDisplay(jpDwarfLenses, [0], 'white', '白灯 (进行)', '入换进行 — 准许调车越过', '白灯(准许调车)'),
        green: makeDisplay(jpDwarfLenses, [0], 'white', '白灯 (进行)', '入换进行 — 准许调车越过', '白灯(准许调车)'),
      },
    },
  },

  EU: {
    id: 'EU',
    name: '欧陆风格 (EU)',
    shortName: 'EU',
    description: '德国 DB Ks-System 白边矩形板 + 红白红柱标（绿闪预告减速、Zs 3 侧股数显），矮柱 Sperrsignal 双红 / Sh 1 双白斜排。',
    defaultSide: 'right',
    highMast: {
      label: '白边矩形高柱信号机',
      head: {
        shape: 'eu_rect',
        hasWhiteBorder: true,
        lampCount: 3,
        arrangement: 'vertical',
        slotColors: ['green', 'yellow', 'red'],
        viewBoxW: 40,
        viewBoxH: 66,
        lenses: euHighLenses,
      },
      aspects: {
        red: makeDisplay(euHighLenses, [2], 'red', '红灯', 'Halt — 禁止越过该信号机', '红灯(Halt)'),
        yellow_diverging: makeDisplay(euHighLenses, [1], 'yellow', '黄闪 (侧股)', 'Diverging — 经由道岔侧股', '黄闪(侧股)', 'flashing'),
        yellow: makeDisplay(euHighLenses, [1], 'yellow', '黄灯', 'Caution — 前方红灯或终点 · 限速 35 km/h', '黄灯(Caution)'),
        yellow_green: makeDisplay(euHighLenses, [0, 1], 'yellow_green', '绿黄灯 (减速)', 'Reduced Speed — 减速至 65 km/h', '绿黄(减速65km/h)'),
        green: makeDisplay(euHighLenses, [0], 'green', '绿灯', 'Proceed — 准许通过进路', '绿灯(Proceed)'),
        white: makeDisplay(euHighLenses, [0], 'green', '绿灯', 'Proceed — 准许通过进路', '绿灯(Proceed)'),
      },
    },
    dwarf: {
      label: '地面矮型调车灯箱',
      head: {
        shape: 'dwarf_box',
        hasWhiteBorder: true,
        lampCount: 2,
        arrangement: 'vertical',
        slotColors: ['white', 'blue'],
        viewBoxW: 40,
        viewBoxH: 50,
        lenses: euDwarfLenses,
      },
      aspects: {
        red: makeDisplay(euDwarfLenses, [1], 'blue', '蓝灯', 'Shunt Halt — 禁止调车作业越过', '蓝灯(禁止调车)'),
        white: makeDisplay(euDwarfLenses, [0], 'white', '白灯', 'Shunt Clear — 准许调车越过', '白灯(准许调车)'),
        yellow_diverging: makeDisplay(euDwarfLenses, [0], 'white', '白灯', 'Shunt Clear — 准许调车越过', '白灯(准许调车)'),
        yellow: makeDisplay(euDwarfLenses, [0], 'white', '白灯', 'Shunt Clear — 准许调车越过', '白灯(准许调车)'),
        yellow_green: makeDisplay(euDwarfLenses, [0], 'white', '白灯', 'Shunt Clear — 准许调车越过', '白灯(准许调车)'),
        green: makeDisplay(euDwarfLenses, [0], 'white', '白灯', 'Shunt Clear — 准许调车越过', '白灯(准许调车)'),
      },
    },
  },
};

export const SIGNAL_SYSTEM_IDS: SignalSystemId[] = ['CN', 'US', 'JP', 'EU'];

export function getSignalSystemPreset(
  systemId?: SignalSystemId
): SignalSystemPreset {
  if (systemId && SIGNAL_SYSTEM_PRESETS[systemId]) {
    return SIGNAL_SYSTEM_PRESETS[systemId];
  }
  return SIGNAL_SYSTEM_PRESETS.CN;
}

export function getInterlockingStageNumber(mode: InterlockingMode): 0 | 1 | 2 {
  switch (mode) {
    case 'stage0_manual':
      return 0;
    case 'stage1_track_circuit':
      return 1;
    case 'stage2_interlocking':
      return 2;
  }
}

export function resolveSignalMountType(sig: SignalDef): SignalMountType {
  if (sig.mountType) return sig.mountType;
  return sig.kind === 'main' ? 'high' : 'dwarf';
}

export function resolveSignalSide(
  sig: SignalDef,
  systemId?: SignalSystemId
): SignalSide {
  if (sig.sideOverride) return sig.sideOverride;
  return getSignalSystemPreset(systemId).defaultSide;
}

/**
 * Pure, zero-map-ID-hardcoded signal role classifier.
 */
export function resolveSignalRole(map: YardMapData, signal: SignalDef): SignalRole {
  if (signal.role) return signal.role;
  if (signal.kind === 'shunt') return 'shunting';

  const edge = map.edges.find((e) => e.id === signal.edgeId);
  if (
    edge &&
    (edge.trackType === 'yard' ||
      edge.trackType === 'siding' ||
      edge.trackType === 'industry' ||
      edge.trackType === 'headshunt' ||
      edge.trackType === 'platform' ||
      edge.trackType === 'runaround')
  ) {
    return 'shunting';
  }
  if (/调|入換|入换|\bSH\b/i.test(signal.name)) {
    return 'shunting';
  }
  if (/闭|闭塞|通过|Block/i.test(signal.name)) {
    return 'mainline_block';
  }
  if (/进|出|Home|Starter|主/i.test(signal.name)) {
    return 'mainline_home';
  }
  if (edge) {
    const exitNodeId = signal.direction === 1 ? edge.toNodeId : edge.fromNodeId;
    const exitNode = map.nodes.find((n) => n.id === exitNodeId);
    if (
      exitNode?.kind === 'switch' ||
      exitNode?.kind === 'crossing' ||
      exitNode?.kind === 'portal'
    ) {
      return 'mainline_home';
    }
    if (exitNode?.kind === 'junction') {
      return 'mainline_block';
    }
  }
  return 'mainline_home';
}

function normalizeMainlineAspect(aspect: SignalAspect): Exclude<SignalAspect, 'white'> {
  return aspect === 'white' ? 'green' : aspect;
}

function lamp(
  id: string,
  nx: number,
  ny: number,
  lampColor: DescriptorLampColor,
  state: DescriptorLampState,
  sizeWeight?: number
): SignalLampDescriptor {
  return sizeWeight !== undefined
    ? { id, nx, ny, lampColor, state, sizeWeight }
    : { id, nx, ny, lampColor, state };
}

/**
 * Resolves the complete pure-JSON declarative visual descriptor shared by Canvas & 2D Manual SVG.
 */
export function resolveSignalVisual(params: {
  region: SignalSystemId;
  role: SignalRole;
  aspect: SignalAspect;
  interlockingStage?: number;
  divergingSpeedKmh?: number;
}): SignalVisualDescriptor {
  const { region, role, aspect, interlockingStage = 0 } = params;
  const divergingKmh = params.divergingSpeedKmh ?? TURNOUT_STANDARDS[8].maxSpeedKmh;
  const mainAspect = normalizeMainlineAspect(aspect);
  const isShuntStop = aspect === 'red';

  // --- 1. CHINA RAILWAYS (CN) ---
  if (region === 'CN') {
    if (role === 'mainline_home') {
      const st = (k: 'y1' | 'g' | 'r' | 'y2' | 'l'): DescriptorLampState => {
        if (mainAspect === 'red') return k === 'r' ? 'on' : 'off';
        if (mainAspect === 'yellow_diverging') return k === 'y1' || k === 'y2' ? 'on' : 'off';
        if (mainAspect === 'yellow') return k === 'y1' ? 'on' : 'off';
        if (mainAspect === 'yellow_green') return k === 'g' || k === 'y1' ? 'on' : 'off';
        return k === 'g' ? 'on' : 'off';
      };
      const meta: Record<Exclude<SignalAspect, 'white'>, [string, string, string]> = {
        red: ['红灯', '禁止列车越过该信号机 · 限速 0 km/h', CONE_HEX.red],
        yellow_diverging: ['双黄', `侧股注意 · 经由道岔侧股 · 限速 ${divergingKmh} km/h`, CONE_HEX.yellow],
        yellow: ['黄灯', '注意减速 · 前方红灯或终点 · 限速 35 km/h', CONE_HEX.yellow],
        yellow_green: ['绿黄', '提前减速 · 前方第 2 闭塞红灯 · 限速 65 km/h', CONE_HEX.yellowGreen],
        green: ['绿灯', '准许进行 · 按区间限速通行', CONE_HEX.green],
      };
      const [officialCode, aspectSummary, coneColor] = meta[mainAspect];
      return {
        region,
        role,
        housing: 'vertical_5',
        lamps: [
          lamp('y1', 0.5, 0.14, 'yellow', st('y1')),
          lamp('g', 0.5, 0.32, 'green', st('g')),
          lamp('r', 0.5, 0.5, 'red', st('r')),
          lamp('y2', 0.5, 0.68, 'yellow', st('y2')),
          lamp('l', 0.5, 0.86, 'lunar', st('l')),
        ],
        coneColor,
        officialCode,
        aspectSummary,
        badgeLabel: 'CN · 进站/出站',
      };
    }

    if (role === 'mainline_block') {
      const g: DescriptorLampState =
        mainAspect === 'green' || mainAspect === 'yellow_green' ? 'on' : 'off';
      const y: DescriptorLampState =
        mainAspect === 'yellow_diverging'
          ? 'flashing'
          : mainAspect === 'yellow' || mainAspect === 'yellow_green'
            ? 'on'
            : 'off';
      const r: DescriptorLampState = mainAspect === 'red' ? 'on' : 'off';
      const meta: Record<Exclude<SignalAspect, 'white'>, [string, string, string, boolean]> = {
        red: ['红灯', '禁止越过 · 限速 0 km/h', CONE_HEX.red, false],
        yellow_diverging: ['黄闪', `侧股注意 · 经由道岔侧股 · 限速 ${divergingKmh} km/h`, CONE_HEX.yellow, true],
        yellow: ['黄灯', '注意减速 · 前方闭塞红灯 · 限速 35 km/h', CONE_HEX.yellow, false],
        yellow_green: ['绿黄', '提前减速 · 前方第 2 闭塞红灯 · 限速 65 km/h', CONE_HEX.yellowGreen, false],
        green: ['绿灯', '准许进行 · 按区间限速通行', CONE_HEX.green, false],
      };
      const [officialCode, aspectSummary, coneColor, conePulse] = meta[mainAspect];
      return {
        region,
        role,
        housing: 'vertical_3',
        lamps: [
          lamp('g', 0.5, 0.2, 'green', g),
          lamp('y', 0.5, 0.5, 'yellow', y),
          lamp('r', 0.5, 0.8, 'red', r),
        ],
        coneColor,
        conePulse,
        officialCode,
        aspectSummary,
        badgeLabel: 'CN · 通过信号',
      };
    }

    return {
      region,
      role,
      housing: 'dwarf_2_cn',
      lamps: [
        lamp('l', 0.5, 0.28, 'lunar', isShuntStop ? 'off' : 'on'),
        lamp('b', 0.5, 0.72, 'blue', isShuntStop ? 'on' : 'off'),
      ],
      coneColor: isShuntStop ? CONE_HEX.cnBlue : CONE_HEX.lunar,
      officialCode: isShuntStop ? '蓝灯' : '月白',
      aspectSummary: isShuntStop
        ? '禁止调车越过 · 限速 0 km/h'
        : '准许调车越过 · 限速 35 km/h',
      badgeLabel: 'CN · 调车信号',
    };
  }

  // --- 2. JAPAN RAILWAYS (JP) ---
  if (region === 'JP') {
    if (role === 'mainline_home') {
      const st = (k: 'g' | 'y1' | 'r' | 'y2'): DescriptorLampState => {
        if (mainAspect === 'red') return k === 'r' ? 'on' : 'off';
        if (mainAspect === 'yellow_diverging') return k === 'y1' || k === 'y2' ? 'on' : 'off';
        if (mainAspect === 'yellow') return k === 'y1' ? 'on' : 'off';
        if (mainAspect === 'yellow_green') return k === 'g' || k === 'y1' ? 'on' : 'off';
        return k === 'g' ? 'on' : 'off';
      };
      const meta: Record<Exclude<SignalAspect, 'white'>, [string, string, string]> = {
        red: ['停止', '停止现示 · 禁止越过 · 限速 0 km/h', CONE_HEX.red],
        yellow_diverging: ['警戒', `警戒（双黄）· 侧股注意 · 限速 ${divergingKmh} km/h`, CONE_HEX.yellow],
        yellow: ['注意', '注意现示 · 前方红灯或终点 · 限速 35 km/h', CONE_HEX.yellow],
        yellow_green: ['減速', '减速（绿黄）· 提前减速 · 限速 65 km/h', CONE_HEX.yellowGreen],
        green: ['進行', '进行现示 · 按区间限速通行', CONE_HEX.green],
      };
      const [officialCode, aspectSummary, coneColor] = meta[mainAspect];
      return {
        region,
        role,
        housing: 'vertical_4',
        lamps: [
          lamp('g', 0.5, 0.16, 'green', st('g')),
          lamp('y1', 0.5, 0.39, 'yellow', st('y1')),
          lamp('r', 0.5, 0.61, 'red', st('r')),
          lamp('y2', 0.5, 0.84, 'yellow', st('y2')),
        ],
        coneColor,
        officialCode,
        aspectSummary,
        badgeLabel: 'JP · 場内/出発',
      };
    }

    if (role === 'mainline_block') {
      const g: DescriptorLampState =
        mainAspect === 'green' || mainAspect === 'yellow_green' ? 'on' : 'off';
      const y: DescriptorLampState =
        mainAspect === 'yellow_diverging'
          ? 'flashing'
          : mainAspect === 'yellow' || mainAspect === 'yellow_green'
            ? 'on'
            : 'off';
      const r: DescriptorLampState = mainAspect === 'red' ? 'on' : 'off';
      const meta: Record<Exclude<SignalAspect, 'white'>, [string, string, string, boolean]> = {
        red: ['停止', '停止现示 · 限速 0 km/h', CONE_HEX.red, false],
        yellow_diverging: ['警戒', `侧股注意 · 限速 ${divergingKmh} km/h`, CONE_HEX.yellow, true],
        yellow: ['注意', '注意现示 · 限速 35 km/h', CONE_HEX.yellow, false],
        yellow_green: ['減速', '减速（绿黄）· 限速 65 km/h', CONE_HEX.yellowGreen, false],
        green: ['進行', '进行现示 · 按区间限速通行', CONE_HEX.green, false],
      };
      const [officialCode, aspectSummary, coneColor, conePulse] = meta[mainAspect];
      return {
        region,
        role,
        housing: 'vertical_3',
        lamps: [
          lamp('g', 0.5, 0.2, 'green', g),
          lamp('y', 0.5, 0.5, 'yellow', y),
          lamp('r', 0.5, 0.8, 'red', r),
        ],
        coneColor,
        conePulse,
        officialCode,
        aspectSummary,
        badgeLabel: 'JP · 閉塞信号',
      };
    }

    const hasInterlockingViolet = interlockingStage >= 2;
    return {
      region,
      role,
      housing: 'position_light_jp',
      lamps: [
        lamp('left', 0.28, 0.62, 'lunar', 'on'),
        lamp('right', 0.72, 0.62, 'lunar', isShuntStop ? 'on' : 'off'),
        lamp('diag', 0.72, 0.18, 'lunar', isShuntStop ? 'off' : 'on'),
        lamp('violet', 0.24, 0.84, 'violet', hasInterlockingViolet ? 'on' : 'off', 0.55),
      ],
      coneColor: isShuntStop ? CONE_HEX.jpStopLunar : CONE_HEX.lunar,
      officialCode: isShuntStop ? '入換停止' : '入換進行',
      aspectSummary: isShuntStop
        ? '水平双白 · 禁止调车越过 · 限速 0 km/h'
        : '斜排双白 · 准许调车越过 · 限速 35 km/h',
      badgeLabel: hasInterlockingViolet ? 'JP · 入換信号機' : 'JP · 入換標識',
    };
  }

  // --- 3. NORTH AMERICA (US — GCOR / NORAC) ---
  if (region === 'US') {
    if (role === 'mainline_home') {
      const top = (k: 'g1' | 'y1' | 'r1'): DescriptorLampState => {
        if (mainAspect === 'green') return k === 'g1' ? 'on' : 'off';
        if (mainAspect === 'yellow' || mainAspect === 'yellow_green') {
          return k === 'y1' ? 'on' : 'off';
        }
        return k === 'r1' ? 'on' : 'off';
      };
      const bot = (k: 'g2' | 'y2' | 'r2'): DescriptorLampState => {
        if (mainAspect === 'yellow_diverging' || mainAspect === 'yellow_green') {
          return k === 'y2' ? 'on' : 'off';
        }
        return k === 'r2' ? 'on' : 'off';
      };
      const meta: Record<Exclude<SignalAspect, 'white'>, [string, string, string]> = {
        red: ['Stop', '红/红 · 停车禁止越过 · 限速 0 km/h', CONE_HEX.red],
        yellow_diverging: ['Diverging Approach', `红/黄 · 侧股进路 · 限速 ${divergingKmh} km/h`, CONE_HEX.yellow],
        yellow: ['Approach', '黄/红 · 准备停车 · 限速 35 km/h', CONE_HEX.yellow],
        yellow_green: ['Approach Medium', '黄/黄 · 提前减速 · 限速 65 km/h', CONE_HEX.yellowGreen],
        green: ['Clear', '绿/红 · 按允许速度通行', CONE_HEX.green],
      };
      const [officialCode, aspectSummary, coneColor] = meta[mainAspect];
      return {
        region,
        role,
        housing: 'dual_head_us',
        lamps: [
          lamp('g1', 0.5, 0.12, 'green', top('g1')),
          lamp('y1', 0.5, 0.25, 'yellow', top('y1')),
          lamp('r1', 0.5, 0.38, 'red', top('r1')),
          lamp('g2', 0.5, 0.62, 'green', bot('g2')),
          lamp('y2', 0.5, 0.75, 'yellow', bot('y2')),
          lamp('r2', 0.5, 0.88, 'red', bot('r2')),
        ],
        coneColor,
        officialCode,
        aspectSummary,
        badgeLabel: 'US · GCOR Home',
      };
    }

    if (role === 'mainline_block') {
      const g: DescriptorLampState = mainAspect === 'green' ? 'on' : 'off';
      const y: DescriptorLampState =
        mainAspect === 'yellow_green' || mainAspect === 'yellow_diverging'
          ? 'flashing'
          : mainAspect === 'yellow'
            ? 'on'
            : 'off';
      const r: DescriptorLampState = mainAspect === 'red' ? 'on' : 'off';
      const meta: Record<Exclude<SignalAspect, 'white'>, [string, string, string, boolean]> = {
        red: ['Stop & Proceed', '红灯 · 停车后确认闭塞 · 限速 0 km/h', CONE_HEX.red, false],
        yellow_diverging: ['Diverging', `黄闪 · 侧股注意 · 限速 ${divergingKmh} km/h`, CONE_HEX.yellow, true],
        yellow: ['Approach', '黄灯 · 准备在下一架停车 · 限速 35 km/h', CONE_HEX.yellow, false],
        yellow_green: ['Advance Approach', '黄闪 · 提前减速 · 限速 65 km/h', CONE_HEX.yellow, true],
        green: ['Clear', '绿灯 · 按允许速度通行', CONE_HEX.green, false],
      };
      const [officialCode, aspectSummary, coneColor, conePulse] = meta[mainAspect];
      return {
        region,
        role,
        housing: 'vertical_3',
        mastPlate: 'number_plate',
        lamps: [
          lamp('g', 0.5, 0.2, 'green', g),
          lamp('y', 0.5, 0.5, 'yellow', y),
          lamp('r', 0.5, 0.8, 'red', r),
        ],
        coneColor,
        conePulse,
        officialCode,
        aspectSummary,
        badgeLabel: 'US · Auto Block',
      };
    }

    return {
      region,
      role,
      housing: 'dwarf_2_us',
      lamps: [
        lamp('l', 0.5, 0.28, 'lunar', isShuntStop ? 'off' : 'on'),
        lamp('r', 0.5, 0.72, 'red', isShuntStop ? 'on' : 'off'),
      ],
      coneColor: isShuntStop ? CONE_HEX.red : CONE_HEX.lunar,
      officialCode: isShuntStop ? 'Stop' : 'Restricting',
      aspectSummary: isShuntStop
        ? '禁止调车越过 · 限速 0 km/h'
        : '月白 · 低速瞭望调车 · 限速 35 km/h',
      badgeLabel: 'US · Dwarf Shunt',
    };
  }

  // --- 4. EUROPEAN / DB KS-SYSTEM (EU) ---
  if (role === 'mainline_home' || role === 'mainline_block') {
    const isHome = role === 'mainline_home';
    const g: DescriptorLampState =
      mainAspect === 'green'
        ? 'on'
        : mainAspect === 'yellow_green'
          ? 'flashing'
          : 'off';
    const y: DescriptorLampState =
      mainAspect === 'yellow' || mainAspect === 'yellow_diverging' ? 'on' : 'off';
    const r: DescriptorLampState = mainAspect === 'red' ? 'on' : 'off';

    const routeIndicator: SignalRouteIndicator | undefined =
      isHome && mainAspect === 'yellow_diverging'
        ? { text: String(Math.round(divergingKmh / 10)), color: 'amber', position: 'bottom' }
        : isHome && mainAspect === 'yellow_green'
          ? { text: '6', color: 'amber', position: 'bottom' }
          : undefined;

    const meta: Record<Exclude<SignalAspect, 'white'>, [string, string, string, boolean]> = {
      red: ['Hp 0', '停止 · 禁止越过 · 限速 0 km/h', CONE_HEX.red, false],
      yellow_diverging: [
        isHome ? 'Ks 2 + Zs 3' : 'Ks 2',
        `侧股注意 · 经由道岔侧股 · 限速 ${divergingKmh} km/h`,
        CONE_HEX.yellow,
        false,
      ],
      yellow: ['Ks 2', '注意 · 前方红灯或终点 · 限速 35 km/h', CONE_HEX.yellow, false],
      yellow_green: ['Ks 1', '绿闪预告减速 · 限速 65 km/h', CONE_HEX.yellowGreen, true],
      green: ['Ks 1', '进行 · 按区间限速通行', CONE_HEX.green, false],
    };
    const [officialCode, aspectSummary, coneColor, conePulse] = meta[mainAspect];
    return {
      region,
      role,
      housing: 'board_ks_eu',
      mastPlate: isHome ? 'white_red_white' : undefined,
      routeIndicator,
      lamps: [
        lamp('g', 0.32, 0.28, 'green', g),
        lamp('y', 0.68, 0.28, 'yellow', y),
        lamp('r', 0.5, 0.58, 'red', r),
      ],
      coneColor,
      conePulse,
      officialCode,
      aspectSummary,
      badgeLabel: isHome ? 'EU · DB Ks 主' : 'EU · DB Ks 闭',
    };
  }

  // EU Sperrsignal dwarf
  return {
    region,
    role,
    housing: 'dwarf_sh_eu',
    lamps: [
      lamp('r1', 0.26, 0.5, 'red', isShuntStop ? 'on' : 'off'),
      lamp('r2', 0.74, 0.5, 'red', isShuntStop ? 'on' : 'off'),
      lamp('w1', 0.28, 0.74, 'lunar', isShuntStop ? 'off' : 'on'),
      lamp('w2', 0.72, 0.3, 'lunar', isShuntStop ? 'off' : 'on'),
    ],
    coneColor: isShuntStop ? CONE_HEX.red : CONE_HEX.lunar,
    officialCode: isShuntStop ? 'Hp 0' : 'Sh 1',
    aspectSummary: isShuntStop
      ? '水平双红 · 禁止调车 · 限速 0 km/h'
      : 'Sh 1（双白斜排）· 准许调车 · 限速 35 km/h',
    badgeLabel: 'EU · Sperrsignal',
  };
}

export interface ResolvedSignalPresentation {
  preset: SignalSystemPreset;
  mountType: SignalMountType;
  side: SignalSide;
  typeLabel: string;
  head: SignalHeadLayout;
  display: SignalAspectDisplay;
  primaryHex: string;
  abstractAspect: SignalAspect;
}

export function resolveSignalPresentation(
  sig: SignalDef,
  aspect: SignalAspect,
  systemId?: SignalSystemId,
  divergingKmh: number = TURNOUT_STANDARDS[8].maxSpeedKmh
): ResolvedSignalPresentation {
  const preset = getSignalSystemPreset(systemId);
  const mountType = resolveSignalMountType(sig);
  const side = resolveSignalSide(sig, systemId);
  const spec = mountType === 'high' ? preset.highMast : preset.dwarf;
  const base = spec.aspects[aspect] ?? spec.aspects.red;
  const display = aspect === 'yellow_diverging' && mountType === 'high' ? {
    ...base,
    meaning: `${base.meaning} · 限速 ${divergingKmh} km/h`,
    shortSummary: `${base.shortSummary} · ${divergingKmh}km/h`,
  } : base;
  return {
    preset,
    mountType,
    side,
    typeLabel: spec.label,
    head: spec.head,
    display,
    primaryHex: SIGNAL_LAMP_HEX[display.primaryColor],
    abstractAspect: aspect,
  };
}
