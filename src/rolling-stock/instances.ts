import type { Vehicle } from '../core/types';
import type { RollingStockSpec } from './catalog';

export function createVehicle(spec: RollingStockSpec, id: string, code: string,
  cargoLoaded: boolean, isLocomotive: boolean): Vehicle {
  return {
    id, code, modelId: spec.modelId, kind: spec.kind,
    ...(spec.dimensions && { dimensions: spec.dimensions }),
    length: spec.length, width: spec.width, color: spec.color,
    cargoType: spec.cargoType, cargoLoaded, isLocomotive, flipped: false,
  };
}

// The original map predates model IDs. A vehicle can move to another cut.
// Never infer the model from a running number or overwrite saved geometry.
const oakridgeModels: Record<string, string> = {
  V_SW07: 'SW-07', V_402_1: 'C70', V_402_2: 'C70E', V_402_3: 'P70',
  V_402_4: 'G70K', V_P3_1: 'NX70', V_P3_2: 'NX70',
};

export function identifyLegacyVehicles(mapId: string, vehicles: Vehicle[]) {
  if (mapId !== 'oakridge_industrial_yard') return;
  for (const v of vehicles) {
    if (!v.modelId && Object.hasOwn(oakridgeModels, v.id)) v.modelId = oakridgeModels[v.id];
  }
}
