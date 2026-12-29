import { evaluateBlockOrder } from './blockOrder';
import { getEdgeCode } from './topology';
import { findContractTargetConsist, getContractBreakdown } from './contracts';
import { externalWorkLabel, isUnitTankTrain, pickupPrecheck } from './timetableBridge';
import {
  Consist, ExternalMissionKind,
  ExternalTrainNotice,
  FreightContract,
  SimState,
} from './types';

export function blockTelemetry(state: SimState, c: Consist, reverse = false) {
  const plan = evaluateBlockOrder(c.vehicles, state.map.signalSystem, reverse);
  const errors = new Set<string>();
  const seen = new Set<string>();
  let previous: string | undefined;
  for (const v of plan.cars) {
    if (!v.destinationBlockId || plan.exemptVehicleId === v.id) continue;
    if (v.destinationBlockId !== previous && seen.has(v.destinationBlockId)) errors.add(v.destinationBlockId);
    seen.add(v.destinationBlockId);
    previous = v.destinationBlockId;
  }
  return { ...plan, errors };
}

export const CONTRACT_COLOR_PALETTE = [
  '#D99B43', // 暖琥珀
  '#C76852', // 赭石红
  '#5E9A78', // 松柏绿
  '#558EA6', // 海青蓝
  '#9A7FA8', // 薰衣草灰
  '#B8825E', // 赤陶棕
] as const;

export function getContractColorTag(contractId: string): string {
  const trailingDigits = contractId.match(/(\d+)$/);
  if (trailingDigits) {
    const n = parseInt(trailingDigits[1], 10);
    if (Number.isFinite(n)) {
      return CONTRACT_COLOR_PALETTE[Math.abs(n) % CONTRACT_COLOR_PALETTE.length];
    }
  }
  let hash = 0;
  for (let i = 0; i < contractId.length; i++) {
    hash = (hash * 31 + contractId.charCodeAt(i)) >>> 0;
  }
  return CONTRACT_COLOR_PALETTE[hash % CONTRACT_COLOR_PALETTE.length];
}

export interface ConsistContractBadge {
  contractId: string;
  code: string;
  colorHex: string;
  carCount: number;
}

export function getConsistContractBadges(
  state: SimState,
  consistId: string
): ConsistContractBadge[] {
  const consist = state.consists.find((c) => c.id === consistId && !c.dispatched);
  if (!consist) return [];

  const counts = new Map<string, number>();
  for (const v of consist.vehicles) {
    if (!v.contractId) continue;
    counts.set(v.contractId, (counts.get(v.contractId) ?? 0) + 1);
  }
  const missionCid = consist.externalMission?.contractId;
  if (missionCid && !counts.has(missionCid)) {
    counts.set(missionCid, 0);
  }
  for (const id of consist.externalMission?.pickupOrderIds ?? []) if (!counts.has(id)) counts.set(id, 0);
  if (counts.size === 0) return [];

  const badges: ConsistContractBadge[] = [];
  for (const [contractId, carCount] of counts.entries()) {
    const contract = state.contracts.find((c) => c.id === contractId);
    badges.push({
      contractId,
      code: contract?.code ?? contractId,
      colorHex: getContractColorTag(contractId),
      carCount,
    });
  }
  badges.sort((a, b) => {
    if (b.carCount !== a.carCount) return b.carCount - a.carCount;
    return a.code.localeCompare(b.code);
  });
  return badges;
}

export interface ContractLinkedTrain {
  noticeId: string;
  trainNumber: string;
  consistId?: string;
  kind: ExternalMissionKind;
  status: ExternalTrainNotice['status'];
  phase: string;
  targetTrackCode?: string;
  etaOrStatus: string;
}

export interface ContractLocatedConsist {
  consistId: string;
  consistName: string;
  leadCarLabel: string;
  carCount: number;
  trackEdgeId: string;
  trackCode: string;
  isMainline: boolean;
  allDelivered: boolean;
  remainingTargets: Record<string, number>;
  remainingTargetEdges: Record<string, number>;
}

export interface ContractUnfinishedTarget {
  platformEdgeId: string;
  platformCode: string;
  remainingCount: number;
  totalCount: number;
  doneCount: number;
}

export interface ContractLiveSummary {
  contractId: string;
  code: string;
  colorHex: string;
  linkedTrains: ContractLinkedTrain[];
  locatedConsists: ContractLocatedConsist[];
  unfinishedTargets: ContractUnfinishedTarget[];
  nextActionHint: string;
}

function formatTargetCounts(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([code, n]) => `${code}(${n})`)
    .join(' / ');
}

function formatTargetNames(counts: Record<string, number>): string {
  const entries = Object.entries(counts);
  if (entries.length === 1) return entries[0][0];
  return entries.map(([code, n]) => `${code}(${n})`).join(' / ');
}

function buildUnfinishedTargets(
  state: SimState,
  contract: FreightContract
): ContractUnfinishedTarget[] {
  if (contract.flow === 'transit_reblock') return [];
  const breakdown = getContractBreakdown(state, contract);
  const unfinished = breakdown
    .filter((g) => g.done < g.total)
    .map((g) => ({
      platformEdgeId: g.platformEdgeId,
      platformCode: g.platformCode,
      remainingCount: g.total - g.done,
      totalCount: g.total,
      doneCount: g.done,
    }));
  if (unfinished.length > 0) return unfinished;

  if (contract.status === 'accepted') {
    const grouped = new Map<string, number>();
    for (const spec of contract.carSpecs) {
      const pid = spec.targetPlatformEdgeId || contract.targetPlatformEdgeId;
      grouped.set(pid, (grouped.get(pid) ?? 0) + spec.count);
    }
    return [...grouped.entries()].map(([platformEdgeId, count]) => ({
      platformEdgeId,
      platformCode: getEdgeCode(state.map, platformEdgeId),
      remainingCount: count,
      totalCount: count,
      doneCount: 0,
    }));
  }
  return [];
}

function computeNextActionHint(
  state: SimState,
  contract: FreightContract,
  linkedTrains: ContractLinkedTrain[],
  locatedConsists: ContractLocatedConsist[],
  unfinishedTargets: ContractUnfinishedTarget[]
): string {
  const isOutbound = contract.kind === 'outbound';
  const hazmatSuffix = isUnitTankTrain(contract.carSpecs, state.map.signalSystem)
    ? '（纯油罐专列可直挂，混编须挂隔离车）'
    : contract.requiresHazmatBuffer || contract.cargoType === 'fuel' ? '（须挂隔离车）' : '';

  if (contract.status === 'completed') {
    return '运单已完成结算';
  }
  if (contract.status === 'cancelled') {
    return '运单已取消';
  }
  if (contract.status === 'available') {
    if (contract.flow === 'transit_reblock') return '进站后直接改编至指定出口，无需装卸';
    if (contract.flow === 'mixed_manifest') return '逐车分送装卸，完工后集结同向货车';
    return `接单后将由干线送来 ${contract.carCount} 节${isOutbound ? '空车' : '重车'}`;
  }

  const inboundTrain = linkedTrains.find((t) => t.kind === 'inbound_dropoff');
  const onlyOnInboundMainline =
    locatedConsists.length > 0 &&
    locatedConsists.every((l) => l.isMainline) &&
    Boolean(inboundTrain);

  if (contract.status === 'accepted' || onlyOnInboundMainline) {
    if (inboundTrain) {
      const yardLabel = inboundTrain.targetTrackCode ?? '到发线';
      if (inboundTrain.status === 'awaiting_clearance') {
        return `请先在车次页放行 ${inboundTrain.trainNumber}（进站→${yardLabel}）`;
      }
      if (inboundTrain.phase === 'servicing') {
        return `${inboundTrain.trainNumber} 正在 ${yardLabel} 摘钩甩车`;
      }
      return `等待 ${inboundTrain.trainNumber} 进站并在 ${yardLabel} 甩车${isOutbound ? '（空车）' : ''}`;
    }
    return `等待干线列车送达 ${contract.carCount} 节${isOutbound ? '空车' : '货车'}`;
  }

  if (contract.status === 'ready_for_pickup') {
    const pickupTrain = linkedTrains.find((t) => t.kind === 'outbound_pickup');
    if (pickupTrain) {
      if (pickupTrain.status === 'awaiting_clearance') {
        const notice = state.externalTrains.find((n) => n.id === pickupTrain.noticeId);
        const blocked = notice && pickupPrecheck(state, notice).reason;
        if (blocked) return blocked;
        return `提货机车 ${pickupTrain.trainNumber} 待放行 → 前往车次页同意闭塞`;
      }
      return `干线提货机车 ${pickupTrain.trainNumber} ${pickupTrain.etaOrStatus}`;
    }
    const pickupCheck = findContractTargetConsist(state, contract);
    if (contract.flow === 'transit_reblock') {
      const exit = state.map.nodes.find((n) => n.id === contract.exitPortalNodeId);
      return `中转至 ${exit?.name ?? '指定出口'} · ${pickupCheck.consist ? '已集结，可呼叫提货' : pickupCheck.reason}`;
    }
    if (pickupCheck.consist) {
      const trackCode = getEdgeCode(state.map, pickupCheck.consist.chain[0].edgeId);
      return `已装完并在 ${trackCode} 就绪 → 点击「呼叫干线提货」`;
    }
    if (pickupCheck.reason) return `已装完，${pickupCheck.reason}`;
    return `已装完，请编组 ${contract.carCount} 节至到发线 → 呼叫干线提货${hazmatSuffix}`;
  }

  const working = state.consists.flatMap((c) => c.vehicles.filter((v) => v.contractId === contract.id && v.servicing));
  if (working.length) {
    const places = [...new Set(working.map((v) => v.destinationHint))].join(' / ');
    return `${places} · ${working.length} 节对位作业中，移动将暂停计时`;
  }
  // in_progress
  const pendingConsists = locatedConsists.filter((l) => !l.allDelivered);
  const aggregatedTargets: Record<string, number> = {};
  let remTotal = 0;
  let doneTotal = 0;
  for (const t of unfinishedTargets) {
    aggregatedTargets[t.platformCode] =
      (aggregatedTargets[t.platformCode] ?? 0) + t.remainingCount;
    remTotal += t.remainingCount;
    doneTotal += t.doneCount;
  }
  if (remTotal === 0) {
    for (const loc of pendingConsists) {
      for (const [code, cnt] of Object.entries(loc.remainingTargets)) {
        aggregatedTargets[code] = (aggregatedTargets[code] ?? 0) + cnt;
        remTotal += cnt;
      }
    }
  }

  if (pendingConsists.length === 0) {
    return isOutbound
      ? `空车待送至装车线装货${hazmatSuffix}`
      : `待送至指定站台卸货${hazmatSuffix}`;
  }

  const tracksStr = [...new Set(pendingConsists.map((l) => l.trackCode))].join(' / ');
  const targetsStr = formatTargetCounts(aggregatedTargets);
  const targetNamesStr = formatTargetNames(aggregatedTargets);

  // Case A: Single unfinished consist carrying mixed destinations
  if (
    pendingConsists.length === 1 &&
    Object.keys(pendingConsists[0].remainingTargets).length > 1
  ) {
    const loc = pendingConsists[0];
    return `${loc.trackCode} 混编待拆解 → ${formatTargetCounts(loc.remainingTargets)}${isOutbound ? ' 装货' : ''}${hazmatSuffix}`;
  }

  // Case B: Partial delivery already completed
  if (doneTotal > 0 && remTotal > 0) {
    return `剩余 ${remTotal} 节在 ${tracksStr} → 送至 ${targetNamesStr}${isOutbound ? ' 装货' : ''}${hazmatSuffix}`;
  }

  // Case C: Single target platform
  if (Object.keys(aggregatedTargets).length === 1) {
    const platCode = Object.keys(aggregatedTargets)[0];
    return `从 ${tracksStr} 取 ${remTotal} 节${isOutbound ? '空车' : ''} → 送至 ${platCode}${isOutbound ? ' 装货' : ''}${hazmatSuffix}`;
  }

  // Case D: Multiple unfinished consists across multiple targets
  return `待分拣（${tracksStr}）→ ${targetsStr}${isOutbound ? ' 装货' : ''}${hazmatSuffix}`;
}

export function getContractLiveSummary(
  state: SimState,
  contractId: string
): ContractLiveSummary | null {
  const contract = state.contracts.find((c) => c.id === contractId);
  if (!contract) return null;

  const linkedTrains: ContractLinkedTrain[] = [];
  for (const t of state.externalTrains) {
    if ((t.contractId !== contractId && !t.pickupOrderIds?.includes(contractId)) || t.status === 'completed') continue;
    const live = t.consistId
      ? state.consists.find((c) => c.id === t.consistId && !c.dispatched)
      : undefined;
    const targetTrackCode = t.targetYardEdgeId
      ? getEdgeCode(state.map, t.targetYardEdgeId)
      : undefined;

    let phase = 'scheduled';
    let etaOrStatus = '待进站';
    if (t.status === 'awaiting_clearance') {
      phase = 'awaiting_clearance';
      etaOrStatus = '待放行';
    } else if (t.status === 'scheduled') {
      const etaSec = Math.max(0, Math.round(t.spawnAtSec - state.simTimeSec));
      etaOrStatus = etaSec > 0 ? `约 ${etaSec}s 进站` : '即将进站';
    } else if (live) {
      const emPhase = live.externalMission?.phase;
      if (live.externalMission?.awaitingHazmatFix) {
        phase = live.externalMission.phase;
        etaOrStatus = externalWorkLabel(live.externalMission);
      } else if (emPhase === 'entering_yard') {
        phase = 'entering_yard';
        etaOrStatus = `进站→${targetTrackCode ?? '站内'}`;
      } else if (emPhase === 'servicing') {
        phase = 'servicing';
        etaOrStatus = externalWorkLabel(live.externalMission!);
      } else if (emPhase === 'departing') {
        phase = 'departing';
        etaOrStatus = '离场中';
      } else {
        phase = emPhase ?? 'active';
        etaOrStatus = '在途';
      }
      if (live.aiState === 'waiting_signal') {
        etaOrStatus += '·等待信号';
      } else if (live.aiState === 'waiting_switch') {
        etaOrStatus += '·等待道岔';
      }
    }

    linkedTrains.push({
      noticeId: t.id,
      trainNumber: t.trainNumber,
      consistId: live?.id ?? t.consistId,
      kind: t.kind,
      status: t.status,
      phase,
      targetTrackCode,
      etaOrStatus,
    });
  }

  const locatedConsists: ContractLocatedConsist[] = [];
  for (const consist of state.consists) {
    if (consist.dispatched) continue;
    const contractCars = consist.vehicles.filter(
      (v) => !v.isLocomotive && v.contractId === contractId
    );
    if (contractCars.length === 0) continue;

    const trackEdgeId = consist.chain[0]?.edgeId ?? '';
    const trackCode = trackEdgeId ? getEdgeCode(state.map, trackEdgeId) : '未知';
    const remainingTargets: Record<string, number> = {};
    const remainingTargetEdges: Record<string, number> = {};

    for (const v of contractCars) {
      if ((v.loadingProgress ?? 0) >= 0.999) continue;
      const platId = v.targetPlatformEdgeId ?? contract.targetPlatformEdgeId;
      const platCode = getEdgeCode(state.map, platId);
      remainingTargets[platCode] = (remainingTargets[platCode] ?? 0) + 1;
      remainingTargetEdges[platId] = (remainingTargetEdges[platId] ?? 0) + 1;
    }

    locatedConsists.push({
      consistId: consist.id,
      consistName: consist.name,
      leadCarLabel: contractCars[0].code || consist.name,
      carCount: contractCars.length,
      trackEdgeId,
      trackCode,
      isMainline: consist.controlMode === 'external_ai',
      allDelivered: Object.keys(remainingTargets).length === 0,
      remainingTargets,
      remainingTargetEdges,
    });
  }

  const unfinishedTargets = buildUnfinishedTargets(state, contract);
  const nextActionHint = computeNextActionHint(
    state,
    contract,
    linkedTrains,
    locatedConsists,
    unfinishedTargets
  );

  return {
    contractId: contract.id,
    code: contract.code,
    colorHex: getContractColorTag(contract.id),
    linkedTrains,
    locatedConsists,
    unfinishedTargets,
    nextActionHint,
  };
}
