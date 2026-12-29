import { resolvePortalConnection } from './topology';
import { validateHazmatFormation } from './timetableBridge';
import type { FreightContract, SignalSystemId, SimState, Vehicle, YardMapData } from './types';

export type BlockGrade = 'exact_order' | 'grouped_any_order' | 'scrambled';
export const blockLabels = {
  exact_order: '精准站顺 +25%', grouped_any_order: '同向成组 +10%', scrambled: '乱序待整编',
};
export const blockColors = ['#d6ad6f', '#87aaaa', '#c98872', '#94ac82'];
export function blockDestinations(map: YardMapData, exitId?: string): readonly string[] {
  const exit = exitId && resolvePortalConnection(map, exitId);
  if (map.trafficProfile?.clockface === 'kansai') {
    if (exit && exit.edge.code === 'SH1') return ['塩浜', '石油库', '港区'];
    if (exit && exit.edge.code === 'M8') return ['南四日市', '河原田', '亀山'];
    return ['富田', '桑名', '稲沢', '南松本'];
  }
  return exit && exit.direction === 'west' ? ['西工业区', '矿区', '西编组站'] :
    ['东工业区', '北港', '干线编组站'];
}

export function blockSequence(map: YardMapData, order: FreightContract, index: number) {
  const names = blockDestinations(map, order.exitPortalNodeId);
  const multi = order.flow === 'mixed_manifest' || order.flow === 'transit_reblock';
  // Vehicle identity, independent of subsequent sorting, loading, and reversals.
  const seed = [...order.id].reduce((n, char) => (n * 31 + char.charCodeAt(0)) >>> 0, 0);
  const size = multi ? Math.min(names.length, order.carCount) : names.length;
  const sequenceIndex = (seed + (multi ? index : 0)) % Math.max(1, size);
  return { sequenceIndex, destinationBlockId: names[sequenceIndex] };
}

export function hydrateBlocks(state: SimState) {
  for (const c of state.consists) for (const v of c.vehicles) {
    if (v.isLocomotive || !v.contractId || v.destinationBlockId != null) continue;
    const order = state.contracts.find((o) => o.id === v.contractId);
    if (!order) continue;
    const index = order.vehicleIds.indexOf(v.id);
    if (index >= 0) Object.assign(v, blockSequence(state.map, order, index));
  }
}

export interface BlockEvaluation {
  grade: BlockGrade;
  rate: number;
  exemptVehicleId?: string;
  cars: Vehicle[];
  eligible: boolean;
}

/** Read from the attached power unit, including when it is at array end B.
 * Unpowered previews explicitly choose which physical end will be coupled. */
export function evaluateBlockOrder(vehicles: readonly Vehicle[], region?: SignalSystemId, fromB = false): BlockEvaluation {
  const loco = vehicles.findIndex((v) => v.isLocomotive);
  const ordered = (loco < 0 ? fromB : loco > 0) ? [...vehicles].reverse() : [...vehicles];
  const cars = ordered.filter((v) => !v.isLocomotive);
  const [first, second] = cars;
  const exempt = first && first.cargoType !== 'fuel' && second?.cargoType === 'fuel' && second.cargoLoaded &&
    (first.sequenceIndex ?? -1) > (second.sequenceIndex ?? -1);
  const used = exempt ? cars.slice(1) : cars;
  const seen = new Set<string>();
  let previous: Vehicle | undefined;
  let grade: BlockGrade = 'exact_order';
  for (const v of used) {
    if (!v.destinationBlockId || v.sequenceIndex == null) continue;
    if (v.destinationBlockId === previous?.destinationBlockId) continue;
    if (seen.has(v.destinationBlockId)) {
      grade = 'scrambled';
      break;
    }
    if (previous && previous.sequenceIndex! > v.sequenceIndex) grade = 'grouped_any_order';
    seen.add(v.destinationBlockId);
    previous = v;
  }
  const eligible = cars.every((v) => v.sequenceIndex != null && v.destinationBlockId) &&
    new Set(cars.map((v) => v.destinationBlockId)).size > 1 && validateHazmatFormation(ordered, region).valid;
  const rate = !eligible || grade === 'scrambled' ? 0 : grade === 'exact_order' ? 0.25 : 0.10;
  return { grade, rate, cars, eligible, exemptVehicleId: exempt ? first.id : undefined };
}
