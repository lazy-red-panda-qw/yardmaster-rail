import { scaleExtras, scaleRegions } from './scale';
import type { CargoType, SignalSystemId, SimState, Vehicle } from '../core/types';
import {
  EXTRA_ROLLING_STOCK_SPECS, ROLLING_STOCK_PRESETS, type RollingStockSpec,
} from './legacy5a';

export type { RegionalRollingStockPreset, RollingStockSpec } from './legacy5a';
// The original public data exports always describe the 5A rules.
export { EXTRA_ROLLING_STOCK_SPECS, ROLLING_STOCK_PRESETS };

function buildCatalog(regions: typeof ROLLING_STOCK_PRESETS, extras: typeof EXTRA_ROLLING_STOCK_SPECS,
  localModel: string) {
  const models = new Map<string, RollingStockSpec[]>();
  function register(spec: RollingStockSpec) {
    const variants = models.get(spec.modelId) ?? [];
    variants.push(Object.freeze(spec));
    models.set(spec.modelId, variants);
  }
  for (const preset of Object.values(regions)) {
    register(preset.mainlineLoco);
    register(preset.shunter);
    register(preset.passengerCoach);
    Object.values(preset.freightByCargo).forEach(register);
    Object.freeze(preset.freightByCargo);
    Object.freeze(preset);
  }
  Object.values(extras).forEach(register);
  return {
    localCoach: extras[localModel],
    regions: Object.freeze(regions),
    extras: Object.freeze(extras),
    find(modelId: string, cargo?: CargoType) {
      const variants = models.get(modelId);
      // A HOKI_1000 can haul coal or ore. Keep both definitions.
      return variants?.find(s => s.cargoType === cargo) ?? variants?.[0];
    },
  };
}

const catalogs = {
  '5A': buildCatalog(ROLLING_STOCK_PRESETS, EXTRA_ROLLING_STOCK_SPECS, 'JRC_LOCAL'),
  '5A.1b': buildCatalog(scaleRegions, scaleExtras, 'JRC_313_1300'),
};
export type VehicleRulesVersion = keyof typeof catalogs;
export const NEW_GAME_VEHICLE_RULES: VehicleRulesVersion = '5A.1b';

export function savedVehicleRules(value: unknown): VehicleRulesVersion {
  if (value === undefined) return '5A';
  if (typeof value === 'string' && Object.hasOwn(catalogs, value)) return value as VehicleRulesVersion;
  throw new Error('无法读取车辆规则版本 ' + String(value));
}

// Simulation calls carry the session. Region-only calls preserve the original map author's 5A data.
export type StockContext = Pick<SimState, 'map' | 'vehicleRulesVersion'> | SignalSystemId | undefined;

export function catalogFor(source: StockContext) {
  return catalogs[typeof source === 'object' ? source.vehicleRulesVersion : '5A'];
}

export function getRollingStockPreset(source?: StockContext) {
  const region = typeof source === 'object' ? source.map.signalSystem : source;
  const { regions } = catalogFor(source);
  return regions[region ?? 'CN'] ?? regions.CN;
}

export function getFreightCarSpec(source: StockContext, cargoType: Exclude<CargoType, 'none'>): RollingStockSpec {
  if (cargoType === 'cement') return catalogFor(source).extras.TAKI_1300;
  const preset = getRollingStockPreset(source);
  return preset.freightByCargo[cargoType] ?? preset.freightByCargo.general;
}

export function getVehiclePresetByKind(
  source: StockContext,
  kind: Vehicle['kind']
): RollingStockSpec {
  const preset = getRollingStockPreset(source);
  switch (kind) {
    case 'shunter':
      return preset.shunter;
    case 'mainline_loco':
      return preset.mainlineLoco;
    case 'passenger_coach':
      return preset.passengerCoach;
    case 'gondola':
      return preset.freightByCargo.coal;
    case 'boxcar':
      return preset.freightByCargo.general;
    case 'tankcar':
      return preset.freightByCargo.fuel;
    case 'flatcar':
      return preset.freightByCargo.container;
  }
}

export function resolveVehicleSpec(vehicle: Vehicle, source?: StockContext): RollingStockSpec {
  if (vehicle.modelId) {
    const byModel = catalogFor(source).find(vehicle.modelId, vehicle.cargoType);
    if (byModel) return byModel;
  }
  if (!vehicle.isLocomotive && vehicle.kind !== 'passenger_coach' && vehicle.cargoType !== 'none') {
    return getFreightCarSpec(source, vehicle.cargoType);
  }
  return getVehiclePresetByKind(source, vehicle.kind);
}
