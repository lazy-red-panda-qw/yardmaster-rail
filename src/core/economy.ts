import { siteId } from './yokkaichi';
import { hydrateBlocks } from './blockOrder';
import type { Consist, FreightContract, SimState, Vehicle, YardMapData } from './types';
import { getVehicleMassTons, resolveVehicleSpec, setFreightLoad, type ConsistPhysicsProfile } from './rollingStock';
import { getSpottingZones } from './spotting';

export const ledgerLabels = {
  freightRevenue: '基础运杂费', onTimeBonus: '准点奖', surcharge: '危化与大宗附加费',
  reclassificationCost: '下游改编费', blockOrderBonus: '站顺成组溢价', transitFee: '过路收入', lateCost: '履约罚金',
  demurrageCost: '车时滞留费', impactDamageCost: '冲撞货损', fleetOperatingCost: '机务租油',
  wheelWearCost: '轮对与铁鞋维护', derailerRecoveryCost: '防溜复轨',
  recoveryCost: '事故处置', mainlineDelayPenalty: '客运延误',
};
export type Account = keyof typeof ledgerLabels;
interface Entry { at: number; account: Account; amount: number; label: string }
export interface Shipper {
  id: string;
  reputation: number;
  tier: 1 | 2 | 3;
  delivered: number;
  nextOfferSec: number;
}
export interface Economy {
  seed: number;
  issued: number;
  nextOfferSec: number;
  shippers: Shipper[];
  totals: Record<Account, number>;
  netIncome: number;
  entries: Entry[];
  tractionKwh: number;
  fuelCost: number;
  rentalCost: number;
}
export const TRANSFER_OWNER = '干线联运';
export const DEMURRAGE_PER_HOUR = 1500;
export const LEGACY_DEMURRAGE_PER_HOUR = 360;
export const LEDGER_LIMIT = 120;
export const SAFE_CLOSURE = 1.4;
export const MAX_CLOSURE = 4;
export const AUTOMATIC_APPROACH = 5 / 3.6;

export function getEconomy(state: SimState): Economy {
  if (state.economy) return state.economy;
  const ids = new Set([...getSpottingZones(state.map).values()].map((z) => z.shipper));
  ids.add(TRANSFER_OWNER);
  let seed = 2166136261;
  for (const ch of siteId(state.map)) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619) >>> 0;
  return state.economy = {
    seed, issued: 0, nextOfferSec: state.simTimeSec + 360, netIncome: 0, entries: [],
    totals: Object.fromEntries(Object.keys(ledgerLabels).map((k) => [k, 0])) as Record<Account, number>,
    shippers: [...ids].map((id) => ({ id, tier: 1, reputation: 60, delivered: 0, nextOfferSec: state.simTimeSec + 360 })),
    tractionKwh: 0, fuelCost: 0, rentalCost: 0,
  };
}

export function ownersFor(state: SimState, order: FreightContract): string[] {
  if (order.shipperIds?.length) return order.shipperIds;
  const zones = getSpottingZones(state.map);
  const owners = new Set<string>();
  for (const id of [order.targetPlatformEdgeId, ...order.carSpecs.map((p) => p.targetPlatformEdgeId)]) {
    const zone = zones.get(id);
    if (zone) owners.add(zone.shipper);
  }
  for (const c of state.consists) for (const v of c.vehicles) {
    if (v.contractId !== order.id) continue;
    const zone = zones.get(v.targetPlatformEdgeId ?? '') ??
      [...zones.values()].find((z) => state.map.edges.find((e) => e.id === z.edgeId)?.code === v.destinationHint);
    if (zone) owners.add(zone.shipper);
  }
  return owners.size ? [...owners] : [TRANSFER_OWNER];
}

export function hydrateEconomy(state: SimState) {
  hydrateBlocks(state);
  const ledger = getEconomy(state);
  ledger.totals.reclassificationCost ??= 0;
  ledger.totals.wheelWearCost ??= 0;
  ledger.totals.derailerRecoveryCost ??= 0;
  for (const c of state.consists) for (const v of c.vehicles) {
    if (c.purchaseCost && v.isLocomotive && v.leased === undefined) v.leased = true;
    if (!v.loadState) setFreightLoad(v, v.cargoLoaded, state);
  }
  for (const o of state.contracts) {
    o.shipperIds ??= ownersFor(state, o);
    o.freeTimeSec ??= o.flow === 'transit_reblock' ? 900 : 1800;
    o.demurrageCost ??= 0;
    o.demurrageRate ??= o.status === 'available' ? DEMURRAGE_PER_HOUR : LEGACY_DEMURRAGE_PER_HOUR;
    o.impactDamageCost ??= 0;
    if (o.handshakeSec === undefined && o.vehicleIds.length && o.status !== 'completed' && o.status !== 'cancelled') {
      o.handshakeSec = state.simTimeSec;
    }
  }
}

// A pre-3A embedded map may first load with individual edge names, then
// receive the published site identifiers when the built-in map is read.
export function inheritShippers(state: SimState, previous: YardMapData) {
  const before = getSpottingZones(previous);
  const ids = new Map<string, string>();
  for (const zone of getSpottingZones(state.map).values()) {
    const old = before.get(zone.edgeId);
    if (old) ids.set(old.shipper, zone.shipper);
  }
  const e = getEconomy(state);
  const owners = new Map<string, Shipper>();
  for (const o of e.shippers) {
    const id = ids.get(o.id) ?? o.id;
    const retained = owners.get(id);
    if (retained) retained.delivered += o.delivered;
    else owners.set(id, { ...o, id });
  }
  e.shippers = [...owners.values()];
  for (const o of state.contracts) {
    o.shipperIds = [...new Set(ownersFor(state, o).map((id) => ids.get(id) ?? id))];
  }
  for (const depot of Object.values(state.industry.depots)) {
    if (getSpottingZones(state.map).get(depot.platformEdgeId)?.cargos.includes('cement') && depot.cargoType === 'ore') {
      depot.cargoType = 'cement';
    }
  }
}

export function freightRandom(state: SimState) {
  const e = getEconomy(state);
  e.seed = (Math.imul(e.seed, 1664525) + 1013904223) >>> 0;
  return e.seed / 4294967296;
}

export function postLedger(state: SimState, account: Account, amount: number, label: string) {
  if (!Number.isFinite(amount)) throw new Error('账单金额无效');
  if (!amount) return;
  const e = getEconomy(state);
  state.funds += amount;
  e.netIncome += amount;
  e.totals[account] += Math.abs(amount);
  if (account === 'wheelWearCost' || account === 'fleetOperatingCost' || account === 'demurrageCost' || account === 'mainlineDelayPenalty') {
    const old = e.entries.find((v) => v.account === account && v.label === label &&
      Math.floor(v.at / 60) === Math.floor(state.simTimeSec / 60));
    if (old) {
      old.amount += amount;
      return;
    }
  }
  e.entries.unshift({ at: state.simTimeSec, account, amount, label });
  if (e.entries.length > LEDGER_LIMIT) e.entries.length = LEDGER_LIMIT;
}

export function rateShippers(state: SimState, o: FreightContract, delta: number, delivered = false) {
  const ids = ownersFor(state, o);
  for (const owner of getEconomy(state).shippers) {
    if (!ids.includes(owner.id)) continue;
    owner.reputation = Math.max(0, Math.min(100, owner.reputation + delta));
    const prior = owner.tier;
    owner.tier = owner.reputation >= 90 ? 3 : owner.reputation >= 75 ? 2 : 1;
    if (owner.tier > prior) owner.nextOfferSec = state.simTimeSec;
    if (delivered) owner.delivered++;
  }
}

export function accrueDwell(state: SimState, o: FreightContract, dt: number, cars: number) {
  if (o.handshakeSec === undefined || !cars) return;
  const paidSeconds = Math.min(dt, state.simTimeSec - o.handshakeSec - (o.freeTimeSec ?? 1800));
  if (paidSeconds > 0) {
    const amount = paidSeconds * cars * (o.demurrageRate ?? DEMURRAGE_PER_HOUR) / 3600;
    o.demurrageCost = (o.demurrageCost ?? 0) + amount;
    postLedger(state, 'demurrageCost', -amount, o.code);
  }
  if (!o.severeLate && state.simTimeSec > (o.deadlineSec ?? Infinity) + 600) {
    rateShippers(state, o, -12);
    o.severeLate = true;
  }
}

export function dailyRent(powerKw: number) {
  return 9600 + powerKw * 12;
}

export function accrueRent(state: SimState, dt: number) {
  for (const c of state.consists) {
    if (c.dispatched || c.controlMode === 'external_ai') continue;
    for (const v of c.vehicles) {
      if (!v.leased || !v.isLocomotive) continue;
      const payment = dailyRent(v.powerKw ?? resolveVehicleSpec(v, state).powerKw ?? 0) * dt / 86400;
      getEconomy(state).rentalCost += payment;
      postLedger(state, 'fleetOperatingCost', -payment, v.code + ' 日租');
    }
  }
}

/** Wheel power = speed × (observed acceleration force + running resistance). */
export function accrueTraction(state: SimState, c: Consist, p: ConsistPhysicsProfile,
  before: number, speed: number, resistance: number, dt: number) {
  if (c.controlMode === 'external_ai' || !dt || speed < before || !speed) return;
  const force = Math.min(p.maxTractiveEffortKn, Math.max(0, p.totalMassTons * (speed - before) / dt + resistance));
  const output = Math.min(p.totalPowerKw, force * (speed + before) / 2 / 0.85);
  const kwh = output * dt / 3600;
  // Game currency, calibrated against the 3A refinery round trip.
  const fuel = kwh * (0.22 + p.totalPowerKw / 25000) * 420;
  const e = getEconomy(state);
  e.tractionKwh += kwh;
  e.fuelCost += fuel;
  postLedger(state, 'fleetOperatingCost', -fuel, c.name + ' 牵引');
}

export function closureSpeed(a: Consist, b: Consist, ends: 'AA' | 'AB' | 'BA' | 'BB') {
  // Signed speeds point towards each consist's A end.
  return Math.max(0, (ends[0] === 'A' ? a.speed : -a.speed) + (ends[1] === 'A' ? b.speed : -b.speed));
}

function vulnerability(v: Vehicle) {
  if (!v.cargoLoaded) return 0.12;
  if (v.cargoType === 'fuel') return 4;
  if (v.cargoType === 'container') return 2.5;
  if (v.cargoType === 'general') return 1.5;
  return 1;
}

/** Excess impact energy in kJ, using the reduced mass of both cuts. */
export function chargeImpact(state: SimState, a: Consist, b: Consist, deltaV: number) {
  if (deltaV <= SAFE_CLOSURE || deltaV > MAX_CLOSURE) return 0;
  const mass = (v: Vehicle) => getVehicleMassTons(v, state);
  const gross = (c: Consist) => c.vehicles.reduce((sum, v) => sum + mass(v), 0);
  const ma = gross(a), mb = gross(b);
  const energy = 0.5 * ma * mb / (ma + mb) * (deltaV ** 2 - SAFE_CLOSURE ** 2);
  const weights = new Map<string, number>();
  let exposed = 0, total = 0;
  for (const v of [...a.vehicles, ...b.vehicles]) {
    if (v.isLocomotive) continue;
    const weight = mass(v) * vulnerability(v);
    exposed += weight;
    total += mass(v);
    if (v.contractId) weights.set(v.contractId, (weights.get(v.contractId) ?? 0) + weight);
  }
  if (!total) return 0;
  const charge = Math.max(1, Math.round(energy * 9 * exposed / total));
  for (const [id, weight] of weights) {
    const o = state.contracts.find((item) => item.id === id);
    if (!o || o.status === 'completed' || o.status === 'cancelled') continue;
    const amount = charge * weight / exposed;
    const old = o.impactDamageCost ?? 0;
    o.impactDamageCost = old + amount;
    if (old < 1500 && o.impactDamageCost >= 1500) rateShippers(state, o, -12);
  }
  postLedger(state, 'impactDamageCost', -charge, a.name + ' × ' + b.name);
  return charge;
}
