import type { Vehicle, VehicleKind } from '../core/types';
import { resolveVehicleSpec, type StockContext } from './catalog';

export function setFreightLoad(v: Vehicle, loaded: boolean, system?: StockContext): void {
  if (v.isLocomotive || v.kind === 'passenger_coach' || v.kind === 'shunter' || v.kind === 'mainline_loco') return;
  const spec = resolveVehicleSpec(v, system);
  const payload = v.cargoTons ?? spec.cargoTons ?? 0;
  const oldGross = v.massTons;
  const tare = v.tareMassTons ?? v.tareTons ?? (oldGross && oldGross > payload && v.cargoLoaded
    ? oldGross - payload : spec.tareTons ?? spec.massTons);
  v.tareMassTons = tare;
  v.cargoLoaded = loaded && v.cargoType !== 'none';
  v.loadState = v.cargoLoaded ? 'loaded' : 'empty';
  v.cargoMassTons = v.cargoLoaded ? payload : 0;
  v.massTons = tare + v.cargoMassTons;
}

export function getVehicleMassTons(
  vehicle: Vehicle,
  source?: StockContext
): number {
  if (typeof vehicle.massTons === 'number' && vehicle.massTons > 0 &&
      !(vehicle.cargoLoaded && vehicle.massTons === vehicle.tareTons)) {
    return vehicle.massTons;
  }
  const spec = resolveVehicleSpec(vehicle, source);
  const isFreight =
    !vehicle.isLocomotive &&
    vehicle.kind !== 'passenger_coach' &&
    vehicle.kind !== 'shunter' &&
    vehicle.kind !== 'mainline_loco';
  if (isFreight) {
    const tare =
      typeof vehicle.tareTons === 'number' && vehicle.tareTons > 0
        ? vehicle.tareTons
        : spec.tareTons ?? spec.massTons;
    const cargo = vehicle.cargoLoaded
      ? typeof vehicle.cargoTons === 'number' && vehicle.cargoTons >= 0
        ? vehicle.cargoTons
        : spec.cargoTons ?? 0
      : 0;
    return tare + cargo;
  }
  return spec.massTons;
}

export interface ConsistPhysicsProfile {
  totalMassTons: number;
  payloadTons: number;
  totalPowerKw: number;
  maxTractiveEffortKn: number;
  structuralMaxSpeedKmh: number;
  structuralMaxSpeedMps: number;
  structuralLimitingKind: VehicleKind;
  isPassengerDmu: boolean;
  isSoloLoco: boolean;
  serviceDecelMps2: number;
  emergencyDecelMps2: number;
}

export function computeConsistPhysics(
  vehicles: Vehicle[],
  source?: StockContext
): ConsistPhysicsProfile {
  if (vehicles.length === 0) {
    return {
      totalMassTons: 20,
      payloadTons: 0,
      totalPowerKw: 0,
      maxTractiveEffortKn: 0,
      structuralMaxSpeedKmh: 75,
      structuralMaxSpeedMps: 75 / 3.6,
      structuralLimitingKind: 'shunter',
      isPassengerDmu: false,
      isSoloLoco: false,
      serviceDecelMps2: 0.9,
      emergencyDecelMps2: 0.9 * 1.35,
    };
  }

  let totalMassTons = 0, ventedTons = 0;
  let payloadTons = 0;
  let totalPowerKw = 0;
  let maxTractiveEffortKn = 0;
  let minSpeedKmh = Infinity;
  let limitingKind: VehicleKind = vehicles[0].kind;
  let hasDmu = false;
  let hasEmu = false;
  let hasFreight = false;
  let hasNonLoco = false;

  for (const v of vehicles) {
    const spec = resolveVehicleSpec(v, source);
    const mass = getVehicleMassTons(v, source);
    totalMassTons += mass;
    if (v.kickVented) ventedTons += mass;

    const vMaxKmh =
      typeof v.maxSpeedKmh === 'number' && v.maxSpeedKmh > 0
        ? v.maxSpeedKmh
        : spec.maxSpeedKmh;
    if (vMaxKmh < minSpeedKmh) {
      minSpeedKmh = vMaxKmh;
      limitingKind = v.kind;
    }

    const isPowered = v.isLocomotive || Boolean(spec.isDmu || spec.isEmu);
    if (spec.isDmu) hasDmu = true;
    if (spec.isEmu) hasEmu = true;
    if (!v.isLocomotive) hasNonLoco = true;
    if (
      !v.isLocomotive &&
      v.kind !== 'passenger_coach' &&
      v.kind !== 'shunter' &&
      v.kind !== 'mainline_loco'
    ) {
      hasFreight = true;
      if (v.cargoLoaded) payloadTons += v.cargoMassTons ?? v.cargoTons ?? spec.cargoTons ?? 0;
    }

    if (isPowered) {
      const pKw =
        typeof v.powerKw === 'number' && v.powerKw > 0
          ? v.powerKw
          : spec.powerKw ?? 0;
      const teKn =
        typeof v.maxTractiveEffortKn === 'number' && v.maxTractiveEffortKn > 0
          ? v.maxTractiveEffortKn
          : spec.maxTractiveEffortKn ?? 0;
      totalPowerKw += pKw;
      maxTractiveEffortKn += teKn;
    }
  }

  const clampedMass = Math.max(20, totalMassTons);
  const structuralMaxSpeedKmh = Number.isFinite(minSpeedKmh) ? minSpeedKmh : 75;
  const isPassengerDmu = hasDmu && !hasFreight;
  const isSoloLoco = !hasNonLoco;

  let serviceDecelMps2: number;
  if (isPassengerDmu || (hasEmu && !hasFreight)) {
    serviceDecelMps2 = 1.05;
  } else if (isSoloLoco) {
    serviceDecelMps2 = 1.0;
  } else {
    const raw = 0.92 - ((clampedMass - 120) / 630) * 0.42;
    serviceDecelMps2 = Math.max(0.48, Math.min(0.96, raw));
  }

  // Venting the cut leaves only the retained vehicles to brake the push.
  if (ventedTons > 0) serviceDecelMps2 *= Math.max(0.1, 1 - ventedTons / clampedMass);
  return {
    totalMassTons: clampedMass,
    payloadTons,
    totalPowerKw,
    maxTractiveEffortKn,
    structuralMaxSpeedKmh,
    structuralMaxSpeedMps: structuralMaxSpeedKmh / 3.6,
    structuralLimitingKind: limitingKind,
    isPassengerDmu,
    isSoloLoco,
    serviceDecelMps2,
    emergencyDecelMps2: serviceDecelMps2 * 1.35,
  };
}

/**
 * Computes instantaneous traction acceleration (m/s^2) from the power-limited tractive effort curve:
 *   F_trac(v) = min(F_max, (0.85 * P_total) / max(|v|, 2.5))
 *   a(v) = (F_trac(v) - F_res(v)) / M_total
 * Units: kN / metric ton = m/s^2.
 */
export function resistanceKn(physics: ConsistPhysicsProfile, speed: number, gradePermille = 0, radiusM = Infinity) {
  const v = Math.abs(speed);
  const curve = Number.isFinite(radiusM) && radiusM > 0 ? 600 / Math.max(50, radiusM) : 0;
  return physics.totalMassTons * (0.015 + 0.00025 * v + 0.00981 * (gradePermille + curve)) + 0.0005 * v * v;
}

export function computeTractionAccelMps2(
  physics: ConsistPhysicsProfile,
  currentSpeedMps: number,
  gradePermille = 0,
  radiusM = Infinity
): number {
  const v = Math.abs(currentSpeedMps);
  const eta = 0.85;
  const pForceKn = (eta * physics.totalPowerKw) / Math.max(v, 2.5);
  const fTracKn = Math.min(physics.maxTractiveEffortKn, pForceKn);
  const fResKn = resistanceKn(physics, v, gradePermille, radiusM);
  const rawAccel = (fTracKn - fResKn) / physics.totalMassTons;
  const adhesionLimit = 0.9 - 0.32 * physics.payloadTons / physics.totalMassTons;
  return Math.max(0.08, Math.min(adhesionLimit, rawAccel));
}
