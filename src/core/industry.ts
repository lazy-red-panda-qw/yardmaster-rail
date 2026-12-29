// Pure headless data-driven local industry processing & dynamic consist limit model.
// ZERO React / DOM / Canvas imports.

import {
  CargoType,
  CompiledEdge,
  IndustryDepotConfig,
  IndustryDepotRuntime,
  IndustryRecipeConfig,
  IndustryState,
  SimState,
  UpgradeId,
  YardIndustryConfig,
  YardMapData,
} from './types';
import { compileMapEdges } from './geometry';
import { getEdgeCode } from './topology';
import { getSpottingZones } from './spotting';

export const CAR_CARGO_UNITS = 20;

function isUpgradeUnlocked(state: SimState, id?: UpgradeId): boolean {
  if (!id) return true;
  if (id === 'p3_container') return state.upgrades.p3ContainerUnlocked;
  if (id === 'p3_hazmat') return state.upgrades.p3HazmatUnlocked;
  return state.upgrades.unlocked.includes(id);
}

/**
 * Computes reasonable min/max freight cars per consist from the map's actual effective track lengths
 * unless explicitly overridden by `map.industryConfig.consistLengthLimit`.
 * Automatically scales from small branch yards (2–5 cars) up to 500m–850m+ real-world OSM stations.
 */
export function computeDynamicConsistLimits(
  map: YardMapData,
  compiledEdges?: Record<string, CompiledEdge>
): { minCars: number; maxCars: number } {
  const override = map.industryConfig?.consistLengthLimit;
  if (override) {
    const minCars = Math.max(1, Math.floor(override.minCars));
    return { minCars, maxCars: Math.max(minCars, Math.floor(override.maxCars)) };
  }

  const compiled = compiledEdges ?? compileMapEdges(map);
  const yardLens: number[] = [];
  const platformLens: number[] = [];
  const headshuntLens: number[] = [];

  for (const edge of map.edges) {
    const len = compiled[edge.id]?.length ?? 0;
    if (len <= 1) continue;
    if (edge.trackType === 'yard') yardLens.push(len);
    else if (edge.trackType === 'platform') platformLens.push(len);
    else if (edge.trackType === 'headshunt') headshuntLens.push(len);
  }

  const longestYard = yardLens.length > 0 ? Math.max(...yardLens) : 100;
  const minPlatform = platformLens.length > 0 ? Math.min(...platformLens) : longestYard;
  const maxHeadshunt = headshuntLens.length > 0 ? Math.max(...headshuntLens) : longestYard;
  const limitingLen = Math.min(longestYard, minPlatform, maxHeadshunt);

  // Subtract locomotive length + clearance margins (~36m), divide by avg car length + coupler (~15m)
  const rawMax = Math.floor(Math.max(0, limitingLen - 36) / 15);
  const maxCars = Math.max(2, rawMax);
  return { minCars: Math.min(2, maxCars), maxCars };
}

/**
 * Automatically derives a lightweight default industry config from map platform edges
 * when `map.industryConfig` is omitted (e.g., freshly imported OSM stations).
 */
export function deriveDefaultIndustryConfig(map: YardMapData): YardIndustryConfig {
  const depots: IndustryDepotConfig[] = [];
  const recipes: IndustryRecipeConfig[] = [];
  const platforms = map.edges.filter((e) => e.trackType === 'platform');

  let rawDepotId: string | null = null;
  let productDepotId: string | null = null;

  for (const p of platforms) {
    const cargos = p.platformCargoTypes ?? ['general'];
    for (const cargo of cargos) {
      const id = `depot_${p.code.toLowerCase()}_${cargo}`;
      const isRaw = cargo === 'coal' || cargo === 'ore';
      const isProduct = cargo === 'general';
      depots.push({
        id,
        label: `${p.code} ${cargo === 'coal' ? '煤炭' : cargo === 'ore' ? '矿石' : cargo === 'general' ? '百货成品' : cargo === 'container' ? '集装箱' : '油品'}`,
        platformEdgeId: p.id,
        cargoType: cargo,
        role: isRaw ? 'raw_input' : isProduct ? 'product_output' : 'logistics',
        capacity: 120,
        initialStock: isRaw ? 50 : isProduct ? 40 : 60,
        passiveRatePerSec: isRaw ? -0.05 : 0,
      });
      if (isRaw && !rawDepotId) rawDepotId = id;
      if (isProduct && !productDepotId) productDepotId = id;
    }
  }

  if (rawDepotId && productDepotId) {
    recipes.push({
      id: 'recipe_default_raw_to_goods',
      label: '原料加工成品',
      inputs: [{ depotId: rawDepotId, amount: 10 }],
      outputs: [{ depotId: productDepotId, amount: 12 }],
      cycleSec: 45,
    });
  }

  return { depots, recipes };
}

export function createInitialIndustryState(map: YardMapData): IndustryState {
  const cfg = map.industryConfig ?? deriveDefaultIndustryConfig(map);
  const limits = computeDynamicConsistLimits(map);
  const depots: Record<string, IndustryDepotRuntime> = {};
  for (const d of cfg.depots) {
    depots[d.id] = {
      id: d.id,
      label: d.label,
      platformEdgeId: d.platformEdgeId,
      cargoType: d.cargoType,
      role: d.role,
      capacity: Math.max(20, d.capacity),
      stock: Math.max(0, Math.min(d.capacity, d.initialStock)),
      passiveRatePerSec: d.passiveRatePerSec ?? 0,
      requiresUpgrade: d.requiresUpgrade,
    };
  }
  const recipeTimers: Record<string, number> = {};
  for (const r of cfg.recipes) {
    recipeTimers[r.id] = 0;
  }
  return {
    depots,
    recipeTimers,
    deliveredUnits: 0,
    shippedUnits: 0,
    computedMinCars: limits.minCars,
    computedMaxCars: limits.maxCars,
  };
}

/**
 * Advances passive depot consumption/production and recipe processing cycles.
 */
export function stepIndustry(state: SimState, dt: number): void {
  const industry = state.industry;
  if (!industry) return;
  const cfg = state.map.industryConfig ?? deriveDefaultIndustryConfig(state.map);

  // 1. Passive consumption / production
  for (const depot of Object.values(industry.depots)) {
    if (!isUpgradeUnlocked(state, depot.requiresUpgrade)) continue;
    if (depot.passiveRatePerSec === 0) continue;
    depot.stock = Math.max(
      0,
      Math.min(depot.capacity, depot.stock + depot.passiveRatePerSec * dt)
    );
  }

  // 2. Processing recipes (e.g. P1 coal/ore -> P2 finished goods)
  for (const recipe of cfg.recipes) {
    if (!isUpgradeUnlocked(state, recipe.requiresUpgrade)) continue;
    const canConsume = recipe.inputs.every((inp) => {
      const d = industry.depots[inp.depotId];
      return d && d.stock >= inp.amount;
    });
    const canProduce = recipe.outputs.some((out) => {
      const d = industry.depots[out.depotId];
      return d && d.stock < d.capacity;
    });
    if (!canConsume || !canProduce) continue;

    const timer = (industry.recipeTimers[recipe.id] ?? 0) + dt;
    if (timer >= recipe.cycleSec) {
      industry.recipeTimers[recipe.id] = timer - recipe.cycleSec;
      for (const inp of recipe.inputs) {
        const d = industry.depots[inp.depotId];
        if (d) d.stock = Math.max(0, d.stock - inp.amount);
      }
      for (const out of recipe.outputs) {
        const d = industry.depots[out.depotId];
        if (d) d.stock = Math.min(d.capacity, d.stock + out.amount);
      }
    } else {
      industry.recipeTimers[recipe.id] = timer;
    }
  }
}

/**
 * Updates depot stock when a freight car finishes unloading (inbound) or loading (outbound).
 */
export function recordCargoServiceInIndustry(
  state: SimState,
  platformEdgeId: string,
  cargoType: CargoType,
  kind: 'inbound' | 'outbound',
  units: number = CAR_CARGO_UNITS
): void {
  const industry = state.industry;
  if (!industry) return;
  const zones = getSpottingZones(state.map);
  const site = zones.get(platformEdgeId)?.shipper;
  const depot = Object.values(industry.depots).find((d) => d.cargoType === cargoType &&
    (d.platformEdgeId === platformEdgeId || (site && zones.get(d.platformEdgeId)?.shipper === site)));
  if (!depot) return;

  if (kind === 'inbound') {
    depot.stock = Math.min(depot.capacity, depot.stock + units);
    industry.deliveredUnits += units;
  } else {
    depot.stock = Math.max(0, depot.stock - units);
    industry.shippedUnits += units;
  }
}

const CARGO_SHORT_LABEL: Record<CargoType, string> = {
  cement: '水泥',
  coal: '煤',
  ore: '矿',
  general: '成品',
  container: '箱',
  fuel: '油',
  none: '空',
};

export interface IndustrySummaryItem {
  id: string;
  label: string;
  platformCode: string;
  displayLabel: string;
  cargoType: CargoType;
  pct: number;
  stock: number;
  capacity: number;
  role: IndustryDepotRuntime['role'];
}

export function getIndustrySummary(state: SimState): IndustrySummaryItem[] {
  const industry = state.industry;
  if (!industry) return [];
  const visible = Object.values(industry.depots).filter((d) =>
    isUpgradeUnlocked(state, d.requiresUpgrade)
  );
  const codeCounts = new Map<string, number>();
  for (const d of visible) {
    const code = getEdgeCode(state.map, d.platformEdgeId);
    codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
  }
  return visible.map((d) => {
    const platformCode = getEdgeCode(state.map, d.platformEdgeId);
    const isShared = (codeCounts.get(platformCode) ?? 0) > 1;
    return {
      id: d.id,
      label: d.label,
      platformCode,
      displayLabel: isShared
        ? `${platformCode}·${CARGO_SHORT_LABEL[d.cargoType]}`
        : platformCode,
      cargoType: d.cargoType,
      pct: Math.round((d.stock / Math.max(1, d.capacity)) * 100),
      stock: Math.round(d.stock),
      capacity: d.capacity,
      role: d.role,
    };
  });
}
