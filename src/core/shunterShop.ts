// Pure headless locomotive depot acquisition, safe spawn selection & retirement module.
// ZERO React / DOM / Canvas imports. All runtime fields stay JSON-serializable.

import {
  Consist,
  SignalSystemId,
  SimState,
  TrackType,
  Vec2,
  YardMapData,
} from './types';
import {
  evaluateConsistGeometry,
  sampleEdge,
} from './geometry';
import {
  FOULING_STOP_BUFFER_M,
  getFoulingTopology,
  getNodeEntryFoulingDistance,
} from './topology';
import { createVehicleOBB, testOBBOverlap } from './sat';
import { getRouteLockedEdgeIds } from './interlocking';
import {
  addLog,
  computeAllGeometries,
  consistHasLocomotive,
  getCompiledEdges,
} from './simulation';

import { occupiedLength } from '../rolling-stock/geometry';
import type { VehicleDimensions } from '../rolling-stock/scale';
import { catalogFor, createVehicle, type StockContext } from './rollingStock';
import { forgetPassage, syncRailOccupancy } from './railLedger';

export type ShunterSilhouetteKind = 'center_cab' | 'hood' | 'box';

export interface PurchasableShunterSpec {
  modelId: string;
  name: string;
  roleTag: string;
  description: string;
  kind: 'shunter' | 'mainline_loco';
  codePrefix: string;
  dimensions?: VehicleDimensions;
  length: number;
  width: number;
  color: string;
  maxSpeedMps: number;
  accelMps2: number;
  decelMps2: number;
  powerKw: number;
  tractiveEffortKn: number;
  tractionClass: string;
  cost: number;
  silhouetteKind: ShunterSilhouetteKind;
  numberStart: number;
}

type Offer = Pick<PurchasableShunterSpec, 'modelId' | 'name' | 'roleTag' | 'description' |
  'tractionClass' | 'cost' | 'silhouetteKind' | 'numberStart'>;

const offers: Record<SignalSystemId, Offer[]> = {
  CN: [
    {
      modelId: 'DF7G',
      name: '东风 7G 调车机',
      roleTag: '主力轻快调机',
      description: '转向灵活、车体紧凑，适合短股道高频解编与站台送取。',
      tractionClass: '中型调车',
      cost: 16000,
      silhouetteKind: 'hood',
      numberStart: 8,
    },
    {
      modelId: 'HXN3B',
      name: '和谐 N3B 重型调机',
      roleTag: '重型大牵引调机',
      description: '高功率重型编组机车，加速稳健，适合多节重载整列牵引与长距离取送。',
      tractionClass: '重型牵引',
      cost: 28000,
      silhouetteKind: 'hood',
      numberStart: 101,
    },
  ],
  JP: [
    {
      modelId: 'JNR_DE10',
      name: '国铁 DE10 液体式调车机',
      roleTag: '轻快调车主力',
      description: '中置驾驶室全向瞭望优秀，擅长窄轨距密集咽喉与专用线取送作业。',
      tractionClass: '中型调车',
      cost: 18000,
      silhouetteKind: 'center_cab',
      numberStart: 1561,
    },
    {
      modelId: 'JRF_DF200',
      name: 'JR 货物 DF200-200',
      roleTag: '重型大牵引机车',
      description: '大功率电传动干调机车，胜任水泥、油罐重载编组长距离高频转运。',
      tractionClass: '重型牵引',
      cost: 32000,
      silhouetteKind: 'box',
      numberStart: 205,
    },
  ],
  US: [
    {
      modelId: 'EMD_SW1500',
      name: 'EMD SW1500 调车机',
      roleTag: '短轴轻快调机',
      description: '北美经典短轴端驾调车机，擅长货场小半径曲线与频密转线分拣。',
      tractionClass: '轻中型调车',
      cost: 17000,
      silhouetteKind: 'hood',
      numberStart: 1508,
    },
    {
      modelId: 'EMD_GP38_2',
      name: 'EMD GP38-2 通用机车',
      roleTag: '重型大牵引调机',
      description: '经典四轴干调通用柴油机车，牵引裕度充沛，兼顾站内编组与外发转运。',
      tractionClass: '重型牵引',
      cost: 29000,
      silhouetteKind: 'hood',
      numberStart: 2041,
    },
  ],
  EU: [
    {
      modelId: 'DB_BR294',
      name: 'DB BR 294 编组调车机',
      roleTag: '轻快调车主力',
      description: '欧陆经典中置司机室液压调车机，视野通透，适合密集编组作业。',
      tractionClass: '中型调车',
      cost: 18000,
      silhouetteKind: 'center_cab',
      numberStart: 612,
    },
    {
      modelId: 'DB_BR185',
      name: 'DB BR 185 重型机车',
      roleTag: '重型大牵引机车',
      description: '高功率箱式电力干调机车，加速迅猛，适合大编组快速转线与发车。',
      tractionClass: '重型牵引',
      cost: 32000,
      silhouetteKind: 'box',
      numberStart: 124,
    },
  ],
};

function depotModels(region: SignalSystemId, source: StockContext) {
  return offers[region].map((offer): PurchasableShunterSpec => {
    const spec = catalogFor(source).find(offer.modelId);
    if (!spec || (spec.kind !== 'shunter' && spec.kind !== 'mainline_loco') ||
        !spec.powerKw || !spec.maxTractiveEffortKn) {
      throw new Error('机务段缺少机车数据 ' + offer.modelId);
    }
    return {
      ...offer, kind: spec.kind, codePrefix: spec.codePrefix, color: spec.color,
      ...(spec.dimensions && { dimensions: spec.dimensions }),
      ...(spec.dimensions && spec.modelId === 'DF7G' && {
        roleTag: '四方型调机',
        description: '红白外走廊调机，适合站内解编与取送。长编组折返时需留足牵出线长度。',
      }),
      length: spec.length, width: spec.width, maxSpeedMps: spec.maxSpeedKmh / 3.6,
      powerKw: spec.powerKw, tractiveEffortKn: spec.maxTractiveEffortKn,
      accelMps2: 0.9, decelMps2: 1.0,
    };
  });
}

export const SHUNTER_CATALOG = {
  CN: depotModels('CN', 'CN'), JP: depotModels('JP', 'JP'),
  US: depotModels('US', 'US'), EU: depotModels('EU', 'EU'),
};

export const SHUNTER_RETIRE_REFUND_RATE = 0.6;
export const SHUNTER_SPAWN_EXTRA_CLEARANCE_M = 4.0;
const BUFFER_END_SAFETY_MARGIN_M = 6.0;
const DEFAULT_END_SAFETY_MARGIN_M = 3.0;

export interface SafeSpawnTrackCandidate {
  edgeId: string;
  trackCode: string;
  trackName: string;
  trackType: TrackType;
  edgeLengthM: number;
  usableLengthM: number;
  safeCenterS: number;
}

export interface PurchasableShuntersResult {
  signalSystem: SignalSystemId;
  fleetCount: number;
  fleetCap: number;
  models: PurchasableShunterSpec[];
}

export interface PurchaseShunterParams {
  modelId: string;
  preferredEdgeId?: string;
  zoneLabel?: string;
}

export interface PurchaseShunterResult {
  ok: boolean;
  consistId?: string;
  label?: string;
  trackCode?: string;
  edgeId?: string;
  cost?: number;
  reason?: string;
}

export interface RetireShunterResult {
  ok: boolean;
  refund?: number;
  label?: string;
  reason?: string;
}

export interface RetireEligibility {
  eligible: boolean;
  reason?: string;
  refundAmount: number;
}

export function getFleetCap(map: YardMapData): number {
  if (typeof map.shunterFleetCap === 'number' && map.shunterFleetCap > 0) {
    return Math.round(map.shunterFleetCap);
  }
  const switchCount = map.nodes.filter((n) => n.kind === 'switch').length;
  return switchCount >= 30 ? 6 : 3;
}

export function getPlayerShunters(state: SimState): Consist[] {
  return state.consists.filter(
    (c) =>
      !c.dispatched &&
      c.controlMode !== 'external_ai' &&
      consistHasLocomotive(c)
  );
}

export function getPurchasableShunters(state: SimState): PurchasableShuntersResult {
  const signalSystem: SignalSystemId = state.map.signalSystem ?? 'CN';
  const models = depotModels(signalSystem, state);
  const fleetCount = getPlayerShunters(state).length;
  const fleetCap = getFleetCap(state.map);
  return { signalSystem, fleetCount, fleetCap, models };
}

export function getSuggestedZonePresets(map: YardMapData): string[] {
  if (map.id.includes('yokkaichi') || map.signalSystem === 'JP') {
    return ['主货场', 'コスモ石油', '太平洋水泥港', '北咽喉'];
  }
  if (map.id.includes('industrial_branch')) {
    return ['编组场', '货台区', '东咽喉'];
  }
  return ['主货场', '东咽喉', '西咽喉'];
}

export function getEffectiveShunterZoneLabel(consist: Consist): string {
  if (consist.zoneLabel && consist.zoneLabel.trim().length > 0) {
    return consist.zoneLabel.trim();
  }
  const match = consist.name.match(/[（(]([^）)]+)[）)]$/);
  return match ? match[1].trim() : '';
}

export function getShunterDisplayCode(consist: Consist): string {
  const loco = consist.vehicles.find((v) => v.isLocomotive);
  if (loco?.code) return loco.code;
  return consist.name.replace(/\s*[（(][^）)]+[）)]$/, '').trim();
}

export function estimateShunterBaseCost(state: SimState, consist: Consist): number {
  if (typeof consist.purchaseCost === 'number' && consist.purchaseCost > 0) {
    return consist.purchaseCost;
  }
  const loco = consist.vehicles.find((v) => v.isLocomotive);
  if (loco?.modelId === 'SW-07') return 16000;
  if (loco?.modelId) {
    const spec = Object.values(offers).flat().find(m => m.modelId === loco.modelId);
    if (spec) return spec.cost;
  }
  const sys = state.map.signalSystem ?? 'CN';
  return offers[sys][0].cost;
}

export function getRetireEligibility(state: SimState, consistId: string): RetireEligibility {
  const consist = state.consists.find(
    (c) => !c.dispatched && c.id === consistId && c.controlMode !== 'external_ai'
  );
  if (!consist || !consistHasLocomotive(consist)) {
    return { eligible: false, reason: '未找到该在编调机', refundAmount: 0 };
  }
  const refundAmount = Math.round(
    estimateShunterBaseCost(state, consist) * SHUNTER_RETIRE_REFUND_RATE
  );
  const fleet = getPlayerShunters(state);
  if (!fleet.some(c => c !== consist && !c.derailed)) {
    return { eligible: false, reason: '至少需保留 1 台调机运转货场', refundAmount };
  }
  if (consist.derailed) {
    return { eligible: false, reason: '脱轨事故机车不可直接出售', refundAmount };
  }
  if (consist.vehicles.length !== 1 || !consist.vehicles[0].isLocomotive) {
    return { eligible: false, reason: '请先摘除全部挂车后再出售', refundAmount };
  }
  if (Math.abs(consist.speed) > 0.05) {
    return { eligible: false, reason: '请先将机车完全停稳后再出售', refundAmount };
  }
  if (consist.charging || consist.brakePrepState === 'charging' || consist.pendingCut || consist.kick || consist.portalExit) {
    return { eligible: false, reason: '请等当前作业结束再出售', refundAmount };
  }
  if (state.consists.some(c => !c.dispatched && c.tasks.some(t =>
    t.type === 'couple' && t.targetConsistId === consistId))) {
    return { eligible: false, reason: '其他车列正准备与本车连挂', refundAmount };
  }
  if (consist.tasks.length > 0 || consist.activeRoute) {
    return { eligible: false, reason: '请先清空待执行任务队列', refundAmount };
  }
  if (state.lockedRoutes.some(r => r.consistId === consistId) ||
      state.dispatch?.reservations.some(r => r.agentId === consistId)) {
    return { eligible: false, reason: '机车仍持有未释放的联锁进路', refundAmount };
  }
  return { eligible: true, refundAmount };
}

/**
 * Finds safe, collision-free delivery tracks passing all 4 engineering checks:
 * 1. Effective usable length after subtracting 3.2g fouling clearance at both ends >= locoLength + 4m
 * 2. Zero active consist occupancy on that edge
 * 3. Zero active interlocking route locks on that edge
 * 4. Zero SAT OBB overlap with any active vehicle on the entire yard
 */
export function findSafeShunterSpawnTracks(
  state: SimState,
  locoLength: number,
  locoWidth: number = 3.15,
  dimensions?: VehicleDimensions
): SafeSpawnTrackCandidate[] {
  const compiled = getCompiledEdges(state.map);
  const foulingTopo = getFoulingTopology(state.map, compiled);
  const geos = computeAllGeometries(state);

  const nodeKindMap = new Map(state.map.nodes.map((n) => [n.id, n.kind]));

  // Check 2 source: occupied edges across all active consists
  const occupiedEdges = new Set<string>();
  const existingOBBs: ReturnType<typeof createVehicleOBB>[] = [];
  for (const c of state.consists) {
    if (c.dispatched) continue;
    for (const ce of c.chain) occupiedEdges.add(ce.edgeId);
    const snap = geos[c.id];
    if (!snap) continue;
    for (const sp of snap.occupiedEdgeSpans) {
      if (sp.sMax - sp.sMin > 0.01) occupiedEdges.add(sp.edgeId);
    }
    for (const obb of snap.vehicleOBBs) {
      existingOBBs.push(obb);
    }
  }

  // Check 3 source: edges currently held by unreleased locked routes
  const lockedEdges = new Set<string>();
  for (const route of state.lockedRoutes) {
    for (const eid of getRouteLockedEdgeIds(route)) {
      lockedEdges.add(eid);
    }
  }

  // Reference anchor = average position of existing player shunters (or map center)
  const shunterPts: Vec2[] = [];
  for (const s of getPlayerShunters(state)) {
    const snap = geos[s.id];
    const mid = snap?.vehiclePoses[Math.floor((snap.vehiclePoses.length ?? 0) / 2)];
    if (mid) shunterPts.push({ x: mid.x, y: mid.y });
  }
  const refCenter: Vec2 =
    shunterPts.length > 0
      ? {
          x: shunterPts.reduce((acc, p) => acc + p.x, 0) / shunterPts.length,
          y: shunterPts.reduce((acc, p) => acc + p.y, 0) / shunterPts.length,
        }
      : {
          x: (state.map.bounds.minX + state.map.bounds.maxX) * 0.5,
          y: (state.map.bounds.minY + state.map.bounds.maxY) * 0.5,
        };

  const allowedTypes: Set<TrackType> = new Set(['yard', 'headshunt', 'runaround']);
  const candidates: Array<SafeSpawnTrackCandidate & { score: number }> = [];

  for (const edge of state.map.edges) {
    if (!allowedTypes.has(edge.trackType)) continue;
    const fromKind = nodeKindMap.get(edge.fromNodeId);
    const toKind = nodeKindMap.get(edge.toNodeId);
    // Never deliver directly onto a portal boundary track
    if (fromKind === 'portal' || toKind === 'portal') continue;

    // Check 2: zero occupancy
    if (occupiedEdges.has(edge.id)) continue;

    // Check 3: zero active route locks
    if (lockedEdges.has(edge.id)) continue;

    const comp = compiled[edge.id];
    if (!comp) continue;

    // Check 1: fouling clearance & usable length
    const foulFrom = getNodeEntryFoulingDistance(foulingTopo, edge.id, edge.fromNodeId);
    const foulTo = getNodeEntryFoulingDistance(foulingTopo, edge.id, edge.toNodeId);
    const marginFrom =
      foulFrom > 0
        ? foulFrom + FOULING_STOP_BUFFER_M
        : fromKind === 'buffer'
          ? BUFFER_END_SAFETY_MARGIN_M
          : DEFAULT_END_SAFETY_MARGIN_M;
    const marginTo =
      foulTo > 0
        ? foulTo + FOULING_STOP_BUFFER_M
        : toKind === 'buffer'
          ? BUFFER_END_SAFETY_MARGIN_M
          : DEFAULT_END_SAFETY_MARGIN_M;

    const safeStart = marginFrom;
    const safeEnd = comp.length - marginTo;
    const usableLengthM = safeEnd - safeStart;
    const occupied = dimensions?.overCouplers ?? locoLength;
    if (usableLengthM < occupied + SHUNTER_SPAWN_EXTRA_CLEARANCE_M) continue;

    const safeCenterS = (safeStart + safeEnd) * 0.5;
    const headS = safeCenterS + occupied * 0.5;

    // Check 4: SAT OBB zero collision/encroachment against all active vehicles
    const probeConsist: Consist = {
      id: '__spawn_probe__',
      name: '__spawn_probe__',
      vehicles: [
        {
          id: '__spawn_probe_v__',
          code: 'PROBE',
          kind: 'shunter',
          dimensions, length: locoLength,
          width: locoWidth,
          color: '#C49347',
          cargoType: 'none',
          cargoLoaded: false,
          isLocomotive: true,
          flipped: false,
        },
      ],
      chain: [{ edgeId: edge.id, dir: 1 }],
      headS,
      speed: 0,
      maxSpeedMps: 14,
      accelMps2: 1,
      decelMps2: 1.5,
      tasks: [],
      activeRoute: null,
      aiState: 'idle',
      reversingTimerSec: 0,
      derailed: false,
      controlMode: 'player_shunter',
    };
    const probeSnap = evaluateConsistGeometry(probeConsist, compiled);
    let collides = false;
    for (const pObb of probeSnap.vehicleOBBs) {
      for (const other of existingOBBs) {
        if (testOBBOverlap(pObb, other).overlapped) {
          collides = true;
          break;
        }
      }
      if (collides) break;
    }
    if (collides) continue;

    const centerPose = sampleEdge(comp, safeCenterS);
    const dist = Math.hypot(centerPose.x - refCenter.x, centerPose.y - refCenter.y);
    const typePenalty = edge.trackType === 'yard' ? 0 : 180;
    const score = typePenalty + dist - Math.min(80, usableLengthM * 0.25);

    candidates.push({
      edgeId: edge.id,
      trackCode: edge.code || edge.id,
      trackName: edge.name || edge.code || edge.id,
      trackType: edge.trackType,
      edgeLengthM: comp.length,
      usableLengthM,
      safeCenterS,
      score,
    });
  }

  candidates.sort((a, b) => a.score - b.score);
  return candidates.map(({ score: _score, ...rest }) => rest);
}

function generateUniqueShunterIdentity(
  state: SimState,
  spec: PurchasableShunterSpec
): { consistId: string; vehicleId: string; code: string } {
  const usedConsistIds = new Set(state.consists.map((c) => c.id));
  const usedVehicleIds = new Set<string>();
  const usedCodes = new Set<string>();
  for (const c of state.consists) {
    for (const v of c.vehicles) {
      usedVehicleIds.add(v.id);
      usedCodes.add(v.code);
    }
  }

  let seq = spec.numberStart;
  let code = '';
  while (seq < spec.numberStart + 9999) {
    const formatted =
      spec.codePrefix === 'SW'
        ? `${spec.codePrefix}-${String(seq).padStart(2, '0')}`
        : spec.codePrefix === 'HXN3B'
          ? `${spec.codePrefix}-${String(seq).padStart(4, '0')}`
          : `${spec.codePrefix}-${seq}`;
    if (!usedCodes.has(formatted)) {
      code = formatted;
      break;
    }
    seq += 1;
  }
  if (!code) {
    code = `${spec.codePrefix}-${state.nextId}`;
  }

  let cidNum = state.nextId;
  let consistId = `SHUNTER_${String(cidNum).padStart(2, '0')}`;
  while (usedConsistIds.has(consistId)) {
    cidNum += 1;
    consistId = `SHUNTER_${String(cidNum).padStart(2, '0')}`;
  }
  state.nextId = Math.max(state.nextId + 1, cidNum + 1);

  let vehicleId = `V_${consistId}_01`;
  let vSeq = 1;
  while (usedVehicleIds.has(vehicleId)) {
    vSeq += 1;
    vehicleId = `V_${consistId}_${String(vSeq).padStart(2, '0')}`;
  }

  return { consistId, vehicleId, code };
}

export function purchaseShunter(
  state: SimState,
  params: PurchaseShunterParams
): PurchaseShunterResult {
  const spec = getPurchasableShunters(state).models.find(m => m.modelId === params.modelId);
  if (!spec) {
    return { ok: false, reason: '未找到所选机车型号' };
  }

  const fleetCount = getPlayerShunters(state).length;
  const fleetCap = getFleetCap(state.map);
  if (fleetCount >= fleetCap) {
    return {
      ok: false,
      reason: `已达本站调机编制上限 (${fleetCount}/${fleetCap})`,
    };
  }

  if (state.funds < spec.cost) {
    return {
      ok: false,
      reason: `资金不足，需 ¥${spec.cost.toLocaleString()}（当前 ¥${Math.round(state.funds).toLocaleString()}）`,
    };
  }

  const safeTracks = findSafeShunterSpawnTracks(state, spec.length, spec.width, spec.dimensions);
  if (safeTracks.length === 0) {
    return {
      ok: false,
      reason: '站场暂无空闲股道，请先腾出一条编组线',
    };
  }

  const chosen = params.preferredEdgeId
    ? safeTracks.find((t) => t.edgeId === params.preferredEdgeId)
    : safeTracks[0];
  if (!chosen) {
    return {
      ok: false,
      reason: '所选交付股道当前被占用、已锁闭或有效长不足',
    };
  }

  const { consistId, vehicleId, code } = generateUniqueShunterIdentity(state, spec);
  const trimmedZone = params.zoneLabel?.trim() || undefined;
  const headS = chosen.safeCenterS + occupiedLength(spec) * 0.5;

  const newConsist: Consist = {
    brakePrepState: 'ready', pipePressureKpa: 500,
    id: consistId,
    name: trimmedZone ? `${code} (${trimmedZone})` : code,
    vehicles: [
      {
        ...createVehicle(catalogFor(state).find(spec.modelId)!, vehicleId, code, false, true),
        leased: true,
        powerKw: spec.powerKw,
        maxTractiveEffortKn: spec.tractiveEffortKn,
      },
    ],
    chain: [{ edgeId: chosen.edgeId, dir: 1 }],
    headS,
    speed: 0,
    maxSpeedMps: spec.maxSpeedMps,
    accelMps2: spec.accelMps2,
    decelMps2: spec.decelMps2,
    tasks: [],
    activeRoute: null,
    aiState: 'idle',
    reversingTimerSec: 0,
    derailed: false,
    controlMode: 'player_shunter',
    zoneLabel: trimmedZone,
    purchaseCost: spec.cost,
  };

  state.funds -= spec.cost;
  state.consists.push(newConsist);
  syncRailOccupancy(state, computeAllGeometries(state));

  addLog(
    state,
    'info',
    `机务段采购：新增 ${spec.name} [${code}]，花费 ¥${spec.cost.toLocaleString()}，已安全交付至 [${chosen.trackCode}] 股道${trimmedZone ? `（${trimmedZone}）` : ''}。`
  );

  return {
    ok: true,
    consistId,
    label: code,
    trackCode: chosen.trackCode,
    edgeId: chosen.edgeId,
    cost: spec.cost,
  };
}

export function retireShunter(
  state: SimState,
  consistId: string
): RetireShunterResult {
  const elig = getRetireEligibility(state, consistId);
  if (!elig.eligible) {
    return { ok: false, reason: elig.reason ?? '当前不可出售' };
  }

  const idx = state.consists.findIndex((c) => c.id === consistId);
  if (idx < 0) {
    return { ok: false, reason: '未找到该调机' };
  }
  const consist = state.consists[idx];
  const label = getShunterDisplayCode(consist);

  forgetPassage(state, consistId);
  state.consists.splice(idx, 1);
  syncRailOccupancy(state, computeAllGeometries(state));
  state.funds += elig.refundAmount;

  addLog(
    state,
    'info',
    `机务段出售：已出售调机 [${label}]，按 60% 残值收回 ¥${elig.refundAmount.toLocaleString()}。`
  );

  return {
    ok: true,
    refund: elig.refundAmount,
    label,
  };
}

export function setShunterZoneLabel(
  state: SimState,
  consistId: string,
  zoneLabel: string
): boolean {
  const consist = state.consists.find(
    (c) => !c.dispatched && c.id === consistId && c.controlMode !== 'external_ai'
  );
  if (!consist || !consistHasLocomotive(consist)) return false;
  const trimmed = zoneLabel.trim();
  consist.zoneLabel = trimmed || undefined;
  return true;
}
