import type { BlockEvaluation } from './blockOrder';
// Pure headless freight contracts, platform servicing & hazmat buffer-car validation.
// ZERO React / DOM / Canvas imports.

import {
  CargoType,
  Consist,
  ConsistGeometrySnapshot,
  ContractCarSpec,
  FreightContract,
  FreightFlow,
  PlatformProgressGroup,
  SimState,
  Vehicle,
  YardMapData,
} from './types';
import { getPlatformSpeedMultiplier } from './upgrades';
import { alternativeExits, pickAvailableYardEdge, scheduleExternalTrain } from './timetable';
import { isUnitTankTrain, prepareFreightSpecs, validateHazmatFormation } from './timetableBridge';
import { recordCargoServiceInIndustry } from './industry';
import { getEdgeCode, isPlatformEdge, isYardDeliveryEdge, listPortalConnections, pickPortalPair } from './topology';
import { createVehicle, computeConsistPhysics, computeTractionAccelMps2, freightFormationLength, getFreightCarSpec, getRollingStockPreset, setFreightLoad } from './rollingStock';
import { compileMapEdges, computeConsistLength } from './geometry';
import { planDispatchRoute } from './pathfinder';
import { carLocations, getSpottingZones, type SpottingZone } from './spotting';
import { getRailNetwork, receivingPool } from './railTopology';
import { freightPressure, FREIGHT_RETRY_SEC } from './freightPressure';
import { accrueDwell, DEMURRAGE_PER_HOUR, freightRandom, getEconomy, postLedger, rateShippers, TRANSFER_OWNER } from './economy';

export { validateHazmatFormation };

const MAX_COMPLETED_CONTRACTS = 30;

function findPlatformForCargo(map: YardMapData, cargo: CargoType): string | null {
  const platforms = map.edges.filter((e) => e.trackType === 'platform');
  const exact = platforms.find((p) => p.platformCargoTypes?.includes(cargo));
  return exact?.id ?? platforms[0]?.id ?? null;
}

function getDepotStockPct(state: SimState, cargo: CargoType): number | null {
  const depot = Object.values(state.industry?.depots ?? {}).find(
    (d) => d.cargoType === cargo
  );
  if (!depot) return null;
  return depot.stock / Math.max(1, depot.capacity);
}

export function computeContractWindowSec(
  carSpecs: ContractCarSpec[],
  baseWindowSec: number
): number {
  const totalCars = carSpecs.reduce((sum, s) => sum + s.count, 0);
  const platformCount = new Set(carSpecs.map((s) => s.targetPlatformEdgeId)).size;
  const extraPlatforms = Math.max(0, platformCount - 1);
  const extraCars = Math.max(0, totalCars - 2);
  return baseWindowSec + extraPlatforms * 420 + extraCars * 120;
}

export function maxReceivingLength(map: YardMapData): number {
  const berths = getRailNetwork(map).pools.get(receivingPool)?.berths ?? [];
  return Math.max(0, ...berths.map((b) => b.usableLengthM));
}

export function freightLength(map: YardMapData, specs: ContractCarSpec[]) {
  return freightFormationLength(map.signalSystem, specs);
}

type Product = Exclude<CargoType, 'none'>;
interface Source { zone: SpottingZone; cargo: Product; action: 'load' | 'unload' }

function products(state: SimState): Source[] {
  const result: Source[] = [];
  for (const zone of getSpottingZones(state.map).values()) {
    for (const cargo of zone.cargos) {
      if (cargo === 'none' || (cargo === 'fuel' && !state.upgrades.p3HazmatUnlocked) ||
          (cargo === 'container' && !state.upgrades.p3ContainerUnlocked)) continue;
      if (zone.cargos.includes('cement') && cargo !== 'cement') continue;
      if (getFreightCarSpec(state, cargo).length > zone.spotMaxS - zone.spotMinS) continue;
      const action = cargo === 'coal' || cargo === 'ore' || cargo === 'cement' ? 'unload' : 'load';
      result.push({ zone, cargo, action });
      if (cargo === 'fuel' && state.map.signalSystem !== 'JP') result.push({ zone, cargo, action: 'unload' });
    }
  }
  return result;
}

const freightNames: Record<Product, string> = {
  fuel: '油品', cement: '散装水泥', coal: '煤炭', ore: '矿石', general: '棚车杂货', container: '集装箱',
};

export const flowNames: Record<FreightFlow, string> = {
  mixed_manifest: '多厂摘挂', unit_cycle: '定班循环', transit_reblock: '中转改编',
};

function makeDynamicContract(state: SimState, sources: Source[], ownerId?: string): FreightContract | undefined {
  const economy = getEconomy(state);
  const region = state.map.signalSystem;
  const budget = maxReceivingLength(state.map);
  if (!budget || !sources.length) return;
  const index = economy.issued++;
  const dedicated = state.map.edges.some((e) => e.spotting);
  const singleSite = new Set(sources.map((v) => v.zone.shipper)).size < 2;
  const random = () => freightRandom(state);
  const ownerOf = (id: string) => economy.shippers.find((s) => s.id === id)!;
  const choose = (choices: Source[]) => {
    const weights = choices.map(({ zone, cargo, action }) => {
      const stock = getDepotStockPct(state, cargo) ?? 0.5;
      return ownerOf(zone.shipper).tier * (0.5 + (action === 'load' ? stock : 1 - stock));
    });
    let roll = random() * weights.reduce((a, b) => a + b, 0);
    for (const [i, w] of weights.entries()) {
      roll -= w;
      if (roll <= 0) return choices[i];
    }
    return choices[choices.length - 1];
  };
  // A regular bulk service in both directions, one local collection and
  // one cross-network departure per cycle. Surplus demand follows the owners.
  const slot = index % 4;
  const flow: FreightFlow = ownerId === TRANSFER_OWNER ? 'transit_reblock' : ownerId || singleSite ? 'unit_cycle' :
    slot === 2 ? 'mixed_manifest' : slot === 3 ? 'transit_reblock' : 'unit_cycle';
  const bulk = sources.filter((s) => s.action === (slot === 0 ? 'unload' : 'load'));
  const unit = bulk.filter((s) => s.cargo === 'cement' || s.cargo === 'fuel');
  const site = ownerId && ownerId !== TRANSFER_OWNER ? sources.filter((s) => s.zone.shipper === ownerId) : null;
  if (site && !site.length) return;
  const primary = choose(site ?? (flow === 'unit_cycle' && unit.length ? unit : bulk.length ? bulk : sources));
  const jobs = [primary];
  if (flow === 'mixed_manifest') {
    const others = sources.filter((s) => s.zone.shipper !== primary.zone.shipper);
    const opposite = others.filter((s) => s.action !== primary.action);
    jobs.push(choose(opposite.length ? opposite : others));
    const third = others.filter((s) => s.zone.shipper !== jobs[1].zone.shipper);
    if (third.length && random() < 0.35) jobs.push(choose(third));
  }
  const transit = flow === 'transit_reblock';
  const shipperIds = transit ? [TRANSFER_OWNER] : jobs.map((j) => j.zone.shipper);
  const tier = Math.max(...shipperIds.map((id) => ownerOf(id).tier));
  const maxCars = state.industry.computedMaxCars;
  const minCars = Math.max(jobs.length, state.industry.computedMinCars);
  const base = Math.max(minCars, Math.ceil(maxCars * (0.4 + 0.2 * random())));
  let count = Math.min(maxCars, base + Math.ceil((maxCars - base) * (tier - 1) / 2));
  let carSpecs: ContractCarSpec[] = [];
  for (; count >= jobs.length; count--) {
    const specs = jobs.map((job, i) => {
      const cargo: Product = transit ? 'general' : job.cargo;
      const v = getFreightCarSpec(state, cargo);
      return {
        kind: v.kind, modelId: v.modelId, cargoType: cargo, count: Math.floor(count / jobs.length) +
          Number(i < count % jobs.length), targetPlatformEdgeId: transit ? '' : job.zone.edgeId,
        service: transit ? 'transfer' as const : job.action, color: v.color,
        length: v.length, width: v.width, codePrefix: v.codePrefix,
      };
    });
    if (specs.length === 1 && specs[0].cargoType === 'fuel' && region !== 'JP' && count < 2) break;
    const formed = prepareFreightSpecs(specs, state, true);
    if (freightFormationLength(state, formed) <= budget) {
      carSpecs = formed;
      break;
    }
  }
  if (!carSpecs.length) return;
  const cargoType = transit ? 'general' : primary.cargo;
  const kind = !transit && primary.action === 'load' ? 'outbound' : 'inbound';
  const carCount = carSpecs.reduce((sum, s) => sum + s.count, 0);
  const tons = carSpecs.reduce((sum, s) => sum + (s.cargoType === 'none' ? 0 :
    s.count * (getFreightCarSpec(state, s.cargoType).cargoTons ?? 0)), 0);
  const dangerous = carSpecs.some((s) => s.cargoType === 'fuel');
  const complexity = transit ? 0.68 : flow === 'mixed_manifest' ? 1 + jobs.length * 0.16 : 1;
  const baseReward = Math.round((carCount * 1200 + tons * 60) * complexity * (1 + (tier - 1) * 0.16));
  const surcharge = (dangerous ? 1800 * carCount : 0) + (flow === 'unit_cycle' ? 600 * carCount : 0);
  const pair = pickPortalPair(state.map, index);
  const ports = listPortalConnections(state.map);
  const entry = ports.find((p) => p.role === 'inbound')?.nodeId ?? pair.entryPortalNodeId;
  const exit = transit ? pair.exitPortalNodeId :
    ports.find((p) => p.role === 'outbound')?.nodeId ?? pair.exitPortalNodeId;
  const n = state.nextId++;
  return {
    id: 'ord_' + n, code: 'ORD-' + String(n + 2).padStart(3, '0'), flow, kind, cargoType,
    title: transit ? '干线跨向中转' : jobs.map((j) => freightNames[j.cargo]).join(' · ') +
      (flow === 'mixed_manifest' ? '摘挂' : kind === 'outbound' ? '装车返运' : '卸车回空'),
    ...(tier >= 2 && flow !== 'unit_cycle' && carCount >= 3 ? { strictBlockOrder: true } : {}),
    shipperIds, shipper: shipperIds.join(' / '), status: 'available', carCount, carSpecs,
    targetPlatformEdgeId: carSpecs[0].targetPlatformEdgeId, vehicleIds: [], loadingProgress: 0,
    baseReward, billedTons: tons, surcharge, onTimeBonus: Math.round(baseReward * 0.25),
    latePenalty: Math.round(baseReward * 0.18), demurrageCost: 0, impactDamageCost: 0,
    freeTimeSec: transit ? 900 : 1800,
    demurrageRate: DEMURRAGE_PER_HOUR,
    windowDurationSec: computeContractWindowSec(carSpecs, transit ? 1080 : 1800),
    serviceDurationPerCarSec: transit ? 0 : dedicated ? 45 + Math.floor(random() * 31) : 30,
    requiresHazmatBuffer: dangerous && !isUnitTankTrain(carSpecs, region),
    originPortalNodeId: transit ? pair.entryPortalNodeId : entry, exitPortalNodeId: exit,
    pickupPortalNodeId: ports.find((p) => p.role !== 'outbound' && p.direction !==
      ports.find((q) => q.nodeId === exit)?.direction && p.edge.code === 'SH1')?.nodeId,
    urgency: transit || dangerous ? 'high' : 'normal',
  };
}

export function refillAvailableContracts(state: SimState): void {
  const target = 4;
  if (freightPressure(state)) {
    const e = getEconomy(state);
    e.nextOfferSec = Math.min(e.nextOfferSec, state.simTimeSec + FREIGHT_RETRY_SEC);
    return;
  }
  const sources = products(state);
  let needed = target - state.contracts.filter((c) => c.status === 'available').length;
  for (let i = 0; i < target * 3 && needed > 0; i++) {
    const next = makeDynamicContract(state, sources);
    if (next) {
      state.contracts.push(next);
      needed--;
    }
  }
}

export function initStarterContracts(state: SimState): void {
  const train402 = state.consists.find((c) => c.id === 'TRAIN_402');
  if (train402) {
    const id = 'ord_starter_in';
    const vehIds = train402.vehicles.map((v) => v.id);
    for (const v of train402.vehicles) {
      v.contractId = id;
      v.loadingProgress = 0;
    }
    state.contracts.push({
      id,
      code: 'ORD-001',
      title: '进站货列 #402 分拣卸货',
      kind: 'inbound',
      cargoType: 'coal',
      carCount: vehIds.length,
      carSpecs: [],
      targetPlatformEdgeId: 'E_P1',
      status: 'in_progress',
      baseReward: 14000,
      onTimeBonus: 4000,
      latePenalty: 2000,
      windowDurationSec: 2400,
      acceptedAtSec: 0,
      deadlineSec: 2400,
      serviceDurationPerCarSec: 12,
      loadingProgress: 0,
      vehicleIds: vehIds,
      originPortalNodeId: 'N_PORTAL_W',
      exitPortalNodeId: 'N_PORTAL_E',
    });
  }

  const cutP3 = state.consists.find((c) => c.id === 'CUT_P3');
  if (cutP3) {
    const id = 'ord_starter_out';
    const vehIds = cutP3.vehicles.map((v) => v.id);
    for (const v of cutP3.vehicles) {
      v.contractId = id;
      v.loadingProgress = 1;
    }
    state.contracts.push({
      id,
      code: 'ORD-002',
      title: '待发集装箱车组外发',
      kind: 'outbound',
      cargoType: 'container',
      carCount: vehIds.length,
      carSpecs: [],
      targetPlatformEdgeId: 'E_P3',
      status: 'ready_for_pickup',
      baseReward: 12500,
      onTimeBonus: 3500,
      latePenalty: 1800,
      windowDurationSec: 1500,
      acceptedAtSec: 0,
      deadlineSec: 1500,
      serviceDurationPerCarSec: 12,
      loadingProgress: 1,
      vehicleIds: vehIds,
      originPortalNodeId: 'N_PORTAL_W',
      exitPortalNodeId: 'N_PORTAL_E',
    });
  }

  refillAvailableContracts(state);
}

// The dispatch panel polls every visible order. Keep one static check per
// cut, invalidated by map recompilation, regrouping, a new berth or exit.
const pickupChecks = new WeakMap<Consist, {
  network: ReturnType<typeof getRailNetwork>;
  edgeId: string; exit: string; length: number; fixed: boolean; issue?: string;
}>();

function pickupRouteIssue(state: SimState, consist: Consist, exit: string) {
  const edgeId = consist.chain[0].edgeId;
  const power = getRollingStockPreset(state).mainlineLoco;
  const length = computeConsistLength([power, ...consist.vehicles]);
  const network = getRailNetwork(state.map);
  const fixed = state.contracts.some(o => o.flow === 'transit_reblock' &&
    consist.vehicles.some(v => v.contractId === o.id));
  const previous = pickupChecks.get(consist);
  if (previous && previous.network === network && previous.edgeId === edgeId &&
      previous.exit === exit && previous.length === length && previous.fixed === fixed) return previous.issue;

  const vehicles = [createVehicle(power, 'power', power.codePrefix, false, true), ...consist.vehicles];
  const tracks = compileMapEdges(state.map);
  const exits = [exit, ...alternativeExits(state.map, exit, fixed).map(p => p.nodeId)];
  const berths = network.pools.get(receivingPool)?.berths ?? [];
  // Test permanent geometry only. Once fully inside a berth, both directions
  // are available. The live interlocking still checks traffic and end clearance.
  const reachable = (b: typeof berths[number]) => {
    if (b.usableLengthM < length) return false;
    return exits.some(portal => planDispatchRoute(state.map, tracks, {
      ...consist, controlMode: 'external_ai', vehicles,
      chain: [{ edgeId: b.berthId, dir: 1 }], headS: b.sMin + length,
    }, portal));
  };
  const here = berths.find(b => b.berthId === edgeId);
  let issue: string | undefined;
  if (here && !reachable(here)) {
    const alternative = berths.find(b => b !== here && reachable(b));
    const reason = here.usableLengthM < length ? '挂头后超过有效长' : '挂头后无出站路径';
    issue = getEdgeCode(state.map, edgeId) + ' ' + reason +
      (alternative ? '，请改在 ' + getEdgeCode(state.map, alternative.berthId) + ' 集结' : '，请核对编组与出口');
  }
  pickupChecks.set(consist, { network, edgeId, exit, length, fixed, issue });
  return issue;
}

export function findContractTargetConsist(
  state: SimState,
  contract: FreightContract
): { consist: SimState['consists'][number] | null; reason?: string } {
  const idSet = new Set(contract.vehicleIds);
  if (idSet.size === 0) return { consist: null, reason: '货单尚未分配车厢' };

  const matched = state.consists.filter(
    (c) => !c.dispatched && c.vehicles.some((v) => idSet.has(v.id))
  );
  if (matched.length === 0) return { consist: null, reason: '未在站场中找到货单车厢' };
  if (matched.length > 1) {
    return {
      consist: null,
      reason: `货单车厢分散在 ${matched.length} 个车组中，请先编组连挂在一起`,
    };
  }
  const consist = matched[0];
  if (contract.vehicleIds.some((id) => !consist.vehicles.some((v) => v.id === id))) {
    return { consist: null, reason: '货单车厢尚未集齐' };
  }
  if (consist.vehicles.some((v) => v.isLocomotive)) {
    return { consist: null, reason: '请先将本场调车机解挂分离，再呼叫干线提货' };
  }
  if (Math.abs(consist.speed) > 0.05) {
    return { consist: null, reason: '车组尚未停稳' };
  }
  const onYard = consist.chain.every((seg) => isYardDeliveryEdge(state.map, seg.edgeId) &&
    (!contract.flow || getRailNetwork(state.map).berths.get(seg.edgeId)?.poolId === receivingPool));
  if (!onYard) {
    return {
      consist: null,
      reason: '请先将待发车组调至到发线停稳后再呼叫干线提货',
    };
  }
  if (contract.flow && contract.exitPortalNodeId && consist.chain.length === 1) {
    const reason = pickupRouteIssue(state, consist, contract.exitPortalNodeId);
    if (reason) return { consist: null, reason };
  }
  return { consist };
}

function getVehicleTargetPlatform(
  map: YardMapData,
  v: Vehicle,
  contract: FreightContract
): string {
  if (v.targetPlatformEdgeId && isPlatformEdge(map, v.targetPlatformEdgeId)) {
    return v.targetPlatformEdgeId;
  }
  if (v.destinationHint) {
    const byHint = map.edges.find(
      (e) =>
        e.trackType === 'platform' &&
        (e.id === v.destinationHint || e.code === v.destinationHint)
    );
    if (byHint) return byHint.id;
  }
  if (contract.targetPlatformEdgeId && isPlatformEdge(map, contract.targetPlatformEdgeId)) {
    return contract.targetPlatformEdgeId;
  }
  return findPlatformForCargo(map, v.cargoType) ?? contract.targetPlatformEdgeId;
}

/**
 * Summarizes per-platform completion counts and detects stationary cars seated at mismatched platforms.
 */
export function getContractBreakdown(
  state: SimState,
  contract: FreightContract,
  geos?: Record<string, ConsistGeometrySnapshot>
): PlatformProgressGroup[] {
  if (contract.flow === 'transit_reblock') return [];
  const groupMap = new Map<string, PlatformProgressGroup>();
  const codeOf = (edgeId: string) =>
    state.map.edges.find((e) => e.id === edgeId)?.code ?? edgeId.replace('E_', '');
  const ensureGroup = (platformEdgeId: string): PlatformProgressGroup => {
    let g = groupMap.get(platformEdgeId);
    if (!g) {
      g = {
        platformEdgeId,
        platformCode: codeOf(platformEdgeId),
        total: 0,
        done: 0,
        wrongPlatformCars: [],
      };
      groupMap.set(platformEdgeId, g);
    }
    return g;
  };

  if (contract.vehicleIds.length > 0) {
    const idSet = new Set(contract.vehicleIds);
    for (const consist of state.consists) {
      if (consist.dispatched) continue;
      const isStationary = Math.abs(consist.speed) <= 0.05;
      if (!consist.vehicles.some((v) => idSet.has(v.id))) continue;
      for (const { vehicle: v, zone } of carLocations(state.map, consist)) {
        if (!idSet.has(v.id) || v.service === 'buffer') continue;
        const occupiedPlat = zone && (!geos || geos[consist.id]?.occupiedEdgeSpans.some((p) => p.edgeId === zone.edgeId))
          ? zone.edgeId : undefined;
        const targetEdge = getVehicleTargetPlatform(state.map, v, contract);
        const grp = ensureGroup(targetEdge);
        grp.total += 1;
        const isDone = (v.loadingProgress ?? 0) >= 0.999;
        if (isDone) grp.done += 1;

        if (
          contract.status === 'in_progress' &&
          !isDone &&
          isStationary &&
          occupiedPlat &&
          occupiedPlat !== targetEdge
        ) {
          grp.wrongPlatformCars.push({
            code: v.code,
            currentPlatform: codeOf(occupiedPlat),
            targetPlatform: codeOf(targetEdge),
          });
        }
      }
    }
  } else if (contract.carSpecs.length > 0) {
    for (const sp of contract.carSpecs) {
      if (sp.service === 'buffer') continue;
      const grp = ensureGroup(sp.targetPlatformEdgeId);
      grp.total += sp.count;
    }
  }

  return Array.from(groupMap.values()).sort((a, b) =>
    a.platformCode.localeCompare(b.platformCode)
  );
}

/**
 * Advances loading/unloading progress for stationary freight cars seated at their matching platform.
 */
export function stepContracts(
  state: SimState,
  dt: number,
  geos: Record<string, ConsistGeometrySnapshot>,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): void {
  const contractById = new Map(state.contracts.map((c) => [c.id, c]));
  const used = new Map<string, number>();
  const cars = new Map<string, Vehicle[]>();
  for (const consist of state.consists) {
    if (consist.dispatched) continue;
    for (const v of consist.vehicles) {
      if (!v.contractId) continue;
      const list = cars.get(v.contractId) ?? [];
      list.push(v);
      cars.set(v.contractId, list);
      if (v.servicing) v.servicing = false;
    }
    if (consist.derailed || Math.abs(consist.speed) > 0.05 || !geos[consist.id] ||
        !consist.vehicles.some((v) => v.contractId && (v.loadingProgress ?? 0) < 1)) continue;
    let changed = false;
    for (const { vehicle: v, zone, inside } of carLocations(state.map, consist)) {
      if (!v.contractId || v.isLocomotive || (v.loadingProgress ?? 0) >= 1) continue;
      const order = contractById.get(v.contractId);
      if (!order || order.status !== 'in_progress' || !order.vehicleIds.includes(v.id) ||
          v.service === 'buffer' || v.service === 'transfer') continue;
      const target = getVehicleTargetPlatform(state.map, v, order);
      if (zone && target !== zone.edgeId) {
        v.wrongPlatformSec = (v.wrongPlatformSec ?? 0) + dt;
        if (v.wrongPlatformSec >= 2 && !v.wrongPlatformWarned) {
          v.wrongPlatformWarned = true;
          logFn?.('warn', v.code + ' 需送往 ' + getEdgeCode(state.map, target) + ' 对位');
        }
        continue;
      }
      v.wrongPlatformSec = 0;
      v.wrongPlatformWarned = false;
      if (!zone || !inside || (v.service && !zone.cargos.includes(v.cargoType))) continue;
      const active = used.get(target) ?? 0;
      if (active >= zone.parallelCars) continue;
      used.set(target, active + 1);
      const edge = state.map.edges.find((e) => e.id === target);
      const rate = getPlatformSpeedMultiplier(state.upgrades, target, edge) / Math.max(2, order.serviceDurationPerCarSec);
      const progress = (v.loadingProgress ?? 0) + rate * dt;
      v.loadingProgress = progress >= 1 - 1e-9 ? 1 : progress;
      v.servicing = v.loadingProgress < 1;
      if (!v.servicing) {
        const load = v.service ? v.service === 'load' : order.kind === 'outbound';
        setFreightLoad(v, load, state);
        recordCargoServiceInIndustry(state, target, v.cargoType, load ? 'outbound' : 'inbound');
        changed = true;
        logFn?.('info', v.code + ' 在 ' + edge?.code + (load ? ' 装车完成' : ' 卸车完成') +
          ' · ' + v.massTons!.toFixed(1) + ' t');
      }
    }
    if (changed) {
      const phys = computeConsistPhysics(consist.vehicles, state);
      consist.decelMps2 = phys.serviceDecelMps2;
      consist.accelMps2 = computeTractionAccelMps2(phys, consist.speed);
    }
  }

  for (const order of state.contracts) {
    if (order.status === 'completed' || order.status === 'cancelled' || order.status === 'available') continue;
    const live = cars.get(order.id) ?? [];
    accrueDwell(state, order, dt, live.length);
    if (order.status !== 'in_progress' || !order.vehicleIds.length) continue;
    const assigned = live.filter((v) => order.vehicleIds.includes(v.id));
    order.loadingProgress = assigned.reduce((sum, v) => sum + (v.loadingProgress ?? 0), 0) / order.vehicleIds.length;
    if (assigned.length === order.vehicleIds.length && assigned.every((v) => v.loadingProgress === 1)) {
      order.status = 'ready_for_pickup';
      logFn?.('info', '货单 ' + order.code + ' 作业完毕，请集结后呼叫提货。');
    }
  }
  const economy = getEconomy(state);
  if (state.simTimeSec >= economy.nextOfferSec) {
    if (freightPressure(state)) {
      economy.nextOfferSec = state.simTimeSec + FREIGHT_RETRY_SEC;
      return;
    }
    economy.nextOfferSec = state.simTimeSec + 60;
    if (state.contracts.filter((o) => o.status === 'available').length < 4) refillAvailableContracts(state);
    const sources = products(state);
    for (const owner of economy.shippers) {
      if (owner.tier === 1 || state.simTimeSec < owner.nextOfferSec) continue;
      owner.nextOfferSec = state.simTimeSec + (owner.tier === 3 ? 180 : 360);
      const open = state.contracts.filter((o) => o.status === 'available' && o.shipperIds?.includes(owner.id));
      if (open.length >= owner.tier) continue;
      const bonus = makeDynamicContract(state, sources, owner.id);
      if (bonus) state.contracts.push(bonus);
    }
  }
}

function archiveContract(state: SimState, order: FreightContract) {
  const active: FreightContract[] = [], done: FreightContract[] = [];
  for (const c of state.contracts) {
    if (c === order) continue;
    if (c.status === 'completed' || c.status === 'cancelled') done.push(c);
    else active.push(c);
  }
  done.push(order);
  state.contracts = active.concat(done.slice(-MAX_COMPLETED_CONTRACTS));
}

export function settleContractOnDeparture(
  state: SimState,
  contractId: string,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void,
  formation?: BlockEvaluation
): number {
  const contract = state.contracts.find((c) => c.id === contractId);
  if (!contract || contract.status === 'completed' || contract.status === 'cancelled') return 0;

  const onTime =
    contract.deadlineSec === undefined || state.simTimeSec <= contract.deadlineSec;
  const penalty = onTime ? 0 : Math.min(contract.baseReward, contract.latePenalty);
  const bonus = onTime ? contract.onTimeBonus : 0;
  const surcharge = contract.surcharge ?? 0;
  const grade = formation?.eligible ? formation.grade : undefined;
  const premium = Math.round(contract.baseReward * (formation?.rate ?? 0));
  const rework = grade === 'scrambled' && contract.strictBlockOrder ? Math.round(contract.baseReward * 0.05) : 0;
  const payout = contract.baseReward + bonus + surcharge + premium - penalty - rework;
  contract.blockGrade = grade;
  contract.blockOrderBonus = premium;
  contract.reclassificationCost = rework;
  postLedger(state, 'blockOrderBonus', premium, contract.code);
  postLedger(state, 'reclassificationCost', -rework, contract.code);

  contract.status = 'completed';
  contract.hazmatWarning = undefined;
  contract.departurePayout = payout;
  postLedger(state, 'freightRevenue', contract.baseReward, contract.code);
  postLedger(state, 'onTimeBonus', bonus, contract.code);
  postLedger(state, 'surcharge', surcharge, contract.code);
  postLedger(state, 'lateCost', -penalty, contract.code);
  const good = onTime && (contract.impactDamageCost ?? 0) < 250;
  const reputation = good ? 6 : !onTime && !contract.severeLate ? -4 : 0;
  rateShippers(state, contract, rework ? Math.min(0, reputation) - 3 : reputation + (grade === 'exact_order' ? 2 : 0), true);
  logFn?.(
    onTime ? 'info' : 'warn',
    `💰 货单「${contract.code}」交付结算：${onTime ? '准点 +' : '超时 '}${`¥${payout.toLocaleString()}`}`
  );
  archiveContract(state, contract);
  refillAvailableContracts(state);
  return payout;
}

/**
 * Accepts a self-paced available contract, starts its delivery window,
 * and schedules an external mainline AI train to deliver the cars (loaded for inbound, empty for outbound).
 */
export function acceptContract(
  state: SimState,
  contractId: string,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): { ok: boolean; reason?: string } {
  const contract = state.contracts.find((c) => c.id === contractId);
  if (!contract) return { ok: false, reason: '货单不存在' };
  if (contract.status !== 'available') {
    return { ok: false, reason: '该货单已被接取' };
  }

  // Older available orders can predate the automatic provision of buffers.
  const specs = prepareFreightSpecs(contract.carSpecs, state);
  const requiredLengthM = freightFormationLength(state, specs);
  if (requiredLengthM > maxReceivingLength(state.map)) {
    return { ok: false, reason: '含本务机及隔离车的编组超过可用到发线净长' };
  }
  contract.carSpecs = specs;
  if (contract.carSpecs.some((s) => s.cargoType === 'fuel')) {
    contract.carCount = contract.carSpecs.reduce((sum, spec) => sum + spec.count, 0);
    contract.requiresHazmatBuffer = !isUnitTankTrain(contract.carSpecs, state.map.signalSystem);
  }
  contract.status = 'accepted';
  contract.acceptedAtSec = state.simTimeSec;
  contract.deadlineSec = state.simTimeSec + contract.windowDurationSec;

  const defaultPair = pickPortalPair(state.map, state.nextId);
  const entryPortal = contract.originPortalNodeId || defaultPair.entryPortalNodeId;
  const exitPortal = contract.exitPortalNodeId || defaultPair.exitPortalNodeId || entryPortal;

  // Reservation-aware siding pick (excludes physically occupied AND already-reserved edges)
  const targetYardEdgeId = pickAvailableYardEdge(state, { requiredLengthM });

  scheduleExternalTrain(state, {
    kind: 'inbound_dropoff',
    label: `${contract.code} ${contract.flow === 'mixed_manifest' ? '送达混编' : contract.kind === 'inbound' ? '送达重车' : '送达空车'}`,
    entryPortalNodeId: entryPortal,
    exitPortalNodeId: exitPortal,
    targetYardEdgeId,
    contractId: contract.id,
    carSpecs: contract.carSpecs,
    delaySec: 1.5,
    deadlineSec: contract.deadlineSec,
    requireManualClearance: true,
  });

  logFn?.(
    'info',
    `已接取货单「${contract.code} ${contract.title}」，请在「车次」页签同意闭塞放行进 [${getEdgeCode(state.map, targetYardEdgeId)}]。`
  );
  refillAvailableContracts(state);
  return { ok: true };
}

/**
 * Calls an external mainline AI locomotive to pick up a ready-for-pickup contract consist from Y1/Y2.
 */
export function callMainlinePickup(
  state: SimState,
  contractId: string,
  logFn?: (level: 'info' | 'warn' | 'error', msg: string) => void
): { ok: boolean; reason?: string } {
  const contract = state.contracts.find((c) => c.id === contractId);
  if (!contract) return { ok: false, reason: '货单不存在' };
  if (contract.status !== 'ready_for_pickup') {
    return { ok: false, reason: '货单尚未完成站台装卸' };
  }
  if (contract.pickupCalled) {
    return { ok: false, reason: '已呼叫干线提货机车，正在途中或站内' };
  }

  const target = findContractTargetConsist(state, contract);
  if (!target.consist) {
    logFn?.('warn', `暂无法呼叫提货：${target.reason}`);
    return { ok: false, reason: target.reason };
  }

  const power = getRollingStockPreset(state).mainlineLoco;
  const length = computeConsistLength([power, ...target.consist.vehicles]);
  if (length > maxReceivingLength(state.map)) return { ok: false, reason: '挂头后超过到发线净长，请分拆其他车组' };
  const place = getRailNetwork(state.map).berths.get(target.consist.chain[0].edgeId);
  if (contract.flow && (!place || length > place.usableLengthM)) {
    return { ok: false, reason: '当前到发线有效长不足，请改编到更长股道' };
  }
  const otherOrders = new Set(target.consist.vehicles.map((v) => v.contractId).filter((id) => id && id !== contract.id));
  for (const id of otherOrders) {
    const extra = state.contracts.find((o) => o.id === id);
    if (!extra || extra.status !== 'ready_for_pickup' || extra.pickupCalled ||
        extra.exitPortalNodeId !== contract.exitPortalNodeId ||
        !extra.vehicleIds.every((v) => target.consist!.vehicles.some((car) => car.id === v))) {
      return { ok: false, reason: '合并提货要求同一出口、整单齐备且未重复呼叫' };
    }
  }
  for (const extra of state.contracts) if (otherOrders.has(extra.id)) extra.pickupCalled = true;
  contract.pickupCalled = true;
  const defaultPair = pickPortalPair(state.map, state.nextId);
  const entryPortal = contract.pickupPortalNodeId || contract.originPortalNodeId || defaultPair.entryPortalNodeId;
  const exitPortal = contract.exitPortalNodeId || defaultPair.exitPortalNodeId || entryPortal;

  const pickup = scheduleExternalTrain(state, {
    kind: 'outbound_pickup',
    label: `${contract.code} 干线提货`,
    entryPortalNodeId: entryPortal,
    exitPortalNodeId: exitPortal,
    targetConsistId: target.consist.id,
    contractId: contract.id,
    delaySec: 1.0,
    deadlineSec: contract.deadlineSec,
    requireManualClearance: true,
  });

  pickup.pickupOrderIds = [contract.id, ...state.contracts.filter((o) => otherOrders.has(o.id)).map((o) => o.id)];
  logFn?.(
    'info',
    `已呼叫干线机车提走「${contract.code}」，请在「车次」页签确认区间空闲后同意闭塞放行。`
  );
  return { ok: true };
}

export function abandonContract(state: SimState, id: string) {
  const order = state.contracts.find((o) => o.id === id);
  if (!order || !['accepted', 'in_progress', 'ready_for_pickup'].includes(order.status)) return false;
  if (order.pickupCalled || state.externalTrains.some((n) => n.contractId === id && n.status === 'active')) return false;
  state.externalTrains = state.externalTrains.filter((n) => n.contractId !== id || n.status === 'completed');
  rateShippers(state, order, -15);
  postLedger(state, 'lateCost', -order.latePenalty, order.code + ' 弃单');
  order.status = 'cancelled';
  archiveContract(state, order);
  for (const c of state.consists) for (const v of c.vehicles) {
    if (v.contractId !== id) continue;
    v.contractId = undefined;
    v.destinationBlockId = undefined;
    v.sequenceIndex = undefined;
    v.servicing = false;
    v.service = undefined;
    v.loadingProgress = undefined;
    v.destinationHint = undefined;
    v.targetPlatformEdgeId = undefined;
  }
  refillAvailableContracts(state);
  return true;
}
