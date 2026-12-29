import type { Vehicle, YardMapData } from '../core/types';
import { catalogFor, savedVehicleRules, type VehicleRulesVersion } from './catalog';

// Map identity also keys the fouling and berth caches. Share track data, but
// never reuse those caches across different maximum vehicle widths.
const variants = new WeakMap<YardMapData, Map<VehicleRulesVersion, YardMapData>>();

export function mapForVehicleRules(map: YardMapData, version: VehicleRulesVersion) {
  const current = savedVehicleRules(map.vehicleRulesVersion);
  if (current === version) return map;
  const views = variants.get(map) ?? new Map([[current, map]]);
  const cached = views.get(version);
  if (cached) return cached;
  const view = { ...map, vehicleRulesVersion: version };
  views.set(version, view);
  variants.set(map, views);
  variants.set(view, views);
  return view;
}

// Apply the catalog only to a fresh game. Explicit custom bodies and all
// vehicles restored from a save retain their own dimensions.
export function fitInitialVehicle(map: YardMapData, v: Vehicle) {
  if (!v.modelId || v.dimensions || !map.vehicleRulesVersion) return;
  const spec = catalogFor({ map, vehicleRulesVersion: map.vehicleRulesVersion }).find(v.modelId);
  if (!spec?.dimensions) return;
  const old = catalogFor(map.signalSystem).find(v.modelId);
  if (v.length === old?.length && v.width === old.width) {
    v.length = spec.length;
    v.width = spec.width;
  }
  if (v.length === spec.length && v.width === spec.width) v.dimensions = spec.dimensions;
}
