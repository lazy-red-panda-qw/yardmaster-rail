import { compileMapEdges, computeConsistLength, getConsistEndpoints } from './geometry';
import { getFreightCarSpec, getRollingStockPreset, type StockContext } from './rollingStock';
import { FOULING_STOP_BUFFER_M, getFoulingTopology, getNodeEntryFoulingDistance } from './topology';
import type {
  CompiledEdge, Consist, ContractCarSpec, ExternalTrainMission, ExternalTrainNotice,
  SignalSystemId, SimState, Vehicle, YardMapData,
} from './types';

type Car = Pick<Vehicle, 'kind' | 'cargoType'>;
type FormationCar = Car & Pick<Vehicle, 'code' | 'isLocomotive' | 'cargoLoaded'>;
export type PickupEnd = 'east' | 'west';

export function isUnitTankTrain(cars: readonly Car[], region?: SignalSystemId): boolean {
  return region === 'JP' && cars.length > 0 &&
    cars.every((v) => v.kind === 'tankcar' && v.cargoType === 'fuel');
}

export function validateHazmatFormation(
  vehicles: readonly FormationCar[],
  region?: SignalSystemId
): { valid: boolean; reason?: string } {
  const freight = vehicles.filter((v) => !v.isLocomotive);
  if (isUnitTankTrain(freight, region)) return { valid: true };
  for (let i = 0; i < vehicles.length; i++) {
    const loco = vehicles[i];
    if (!loco.isLocomotive) continue;
    for (const car of [vehicles[i - 1], vehicles[i + 1]]) {
      if (car?.cargoType === 'fuel' && car.cargoLoaded) {
        return {
          valid: false,
          reason: `机车 ${loco.code} 与重油罐车 ${car.code} 之间须编挂至少 1 节非危化品隔离车`,
        };
      }
    }
  }
  return { valid: true };
}

// Keep the incoming locomotive on the safe side. New orders reserve a car
// within their length budget. Existing orders keep every promised freight car.
export function prepareFreightSpecs(
  specs: ContractCarSpec[],
  source: StockContext,
  reserveSlot = false
): ContractCarSpec[] {
  const region = typeof source === 'object' ? source.map.signalSystem : source;
  if (specs[0]?.cargoType !== 'fuel' || isUnitTankTrain(specs, region)) return specs;
  const safe = specs.findIndex((s) => s.cargoType !== 'fuel' && s.count > 0);
  if (safe >= 0) return [specs[safe], ...specs.slice(0, safe), ...specs.slice(safe + 1)];
  const car = getFreightCarSpec(source, 'general');
  const buffer: ContractCarSpec = {
    modelId: car.modelId, kind: car.kind, cargoType: 'none', service: 'buffer', count: 1, targetPlatformEdgeId: specs[0].targetPlatformEdgeId,
    length: car.length, width: car.width, color: car.color, codePrefix: car.codePrefix,
  };
  const first = specs[0];
  return [buffer, reserveSlot && first.count > 1 ? { ...first, count: first.count - 1 } : first, ...specs.slice(1)];
}

export function pickupEnds(
  target: Consist,
  compiled: Record<string, CompiledEdge>,
  region?: SignalSystemId,
  power: readonly FormationCar[] = [{
    kind: 'mainline_loco', code: '本务机', isLocomotive: true, cargoType: 'none', cargoLoaded: false,
  }]
) {
  const { aEnd, bEnd } = getConsistEndpoints(target, compiled);
  const aIsEast = aEnd.pos.x > bEnd.pos.x || (aEnd.pos.x === bEnd.pos.x && aEnd.pos.y <= bEnd.pos.y);
  const check = (atA: boolean) => {
    const cars = atA ? target.vehicles : [...target.vehicles].reverse();
    return {
      atA, endpoint: atA ? aEnd : bEnd,
      ...validateHazmatFormation([...power, ...cars], region),
    };
  };
  return { east: check(aIsEast), west: check(!aIsEast) };
}

export const PICKUP_BUFFER_MESSAGE = '待提车列两端首车均为危化品，请先派调机在任一端垫入隔离车后再放行';

export function couplingClearance(map: YardMapData, end: { edgeId: string; s: number; dir: 1 | -1 }, length: number) {
  const tracks = compileMapEdges(map);
  const track = tracks[end.edgeId];
  const node = end.dir === 1 ? track.edge.toNodeId : track.edge.fromNodeId;
  const setback = getNodeEntryFoulingDistance(getFoulingTopology(map, tracks), end.edgeId, node);
  const free = (end.dir === 1 ? track.length - end.s : end.s) - setback;
  const need = length + FOULING_STOP_BUFFER_M;
  return { free, need, valid: free >= need, reason: free >= need ? undefined :
    `挂头端警冲标净空不足（可用 ${free.toFixed(1)} m，需 ${need.toFixed(1)} m）` };
}

// A shunter can take the cut away and return it with a new consist ID.
// Follow the original order's vehicles through that operation.
export function findPickupTarget(
  state: SimState,
  ref: Pick<ExternalTrainNotice, 'contractId' | 'targetConsistId' | 'pickupOrderIds'>
): Consist | undefined {
  const keys = ref.pickupOrderIds ?? (ref.contractId ? [ref.contractId] : []);
  const ids = state.contracts.filter((o) => keys.includes(o.id)).flatMap((o) => o.vehicleIds);
  const candidates = state.consists.filter((c) => !c.dispatched && !c.derailed);
  // Legacy notices can retain the cut ID after all vehicle IDs were
  // regenerated. A new manifest always requires every listed car.
  if (ref.pickupOrderIds || ids.some((id) => candidates.some((c) => c.vehicles.some((v) => v.id === id)))) {
    if (!ids.length) return;
    return candidates.find((c) => ids.every((id) => c.vehicles.some((v) => v.id === id)) &&
      (!ref.pickupOrderIds || c.vehicles.every((v) => !v.contractId || keys.includes(v.contractId))));
  }
  return candidates.find((c) => c.id === ref.targetConsistId);
}

export function pickupPrecheck(
  state: SimState,
  notice: ExternalTrainNotice,
  preference = notice.preferredCoupleEnd ?? 'auto'
): { target?: Consist; ends?: ReturnType<typeof pickupEnds>; reason?: string } {
  if (notice.kind !== 'outbound_pickup') return {};
  const target = findPickupTarget(state, notice);
  if (!target || target.vehicles.some((v) => v.isLocomotive) || Math.abs(target.speed) > 0.05) {
    return { reason: '待提车列尚未独立停稳，请先完成调车重编' };
  }
  const ends = pickupEnds(target, compileMapEdges(state.map), state.map.signalSystem);
  const hazardous = !ends.east.valid && !ends.west.valid;
  const power = state.consists.find((c) => c.id === notice.consistId);
  const length = power ? computeConsistLength(power.vehicles) : getRollingStockPreset(state).mainlineLoco.length;
  for (const end of [ends.east, ends.west]) {
    const space = couplingClearance(state.map, end.endpoint, length);
    if (end.valid && !space.valid) Object.assign(end, { valid: false, reason: space.reason });
  }
  const reason = hazardous ? PICKUP_BUFFER_MESSAGE : preference !== 'auto' ? ends[preference].reason :
    !ends.east.valid && !ends.west.valid
      ? [ends.east, ends.west].find((end) => end.reason?.includes('净空'))?.reason : undefined;
  return { target, ends, reason };
}

export function externalWorkLabel(mission: ExternalTrainMission): string {
  if (mission.platformStop) return '站台上下客';
  if (mission.kind === 'inbound_dropoff') return '摘钩作业中';
  if (mission.awaitingHazmatFix) return '待垫隔离车';
  return mission.kind === 'outbound_pickup' ? '挂钩作业中' : '过路作业中';
}
