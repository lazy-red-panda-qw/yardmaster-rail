import { siteId } from '../core/yokkaichi';
import type { TrackNode, TrackworkDimensions, YardMapData } from '../core';

// Illustrative equipment profiles. Published dimensions and design choices
// are documented separately in tools/trackwork/README.md.
const standard: TrackworkDimensions = {
  gauge: 1.435, railHead: 0.073, guardGap: 0.042, crossingGap: 0.046,
  flareGap: 0.065, switchGap: 0.065, throw: 0.15, tipOffset: 0.012,
  heelOffset: 0.23, bearerPitch: 0.64, bearerEnd: 0.49,
};

// Independent conventional-line reference (RTRI 2023 example). Motion,
// flare and bearer data are renderer assumptions, configurable per layout.
const japan: TrackworkDimensions = {
  gauge: 1.067, railHead: 0.065, guardGap: 0.042, crossingGap: 0.042,
  flareGap: 0.065, switchGap: 0.065, throw: 0.115, tipOffset: 0.012,
  heelOffset: 0.23, bearerPitch: 0.60, bearerEnd: 0.49,
};

export const TRACK_PROFILES: Readonly<Record<string, TrackworkDimensions>> = {
  'CN-1435': standard,
  'JP-1067': japan,
  'JP-1435': { ...japan, gauge: 1.435, railHead: 0.073, throw: 0.12, bearerPitch: 0.64 },
  'GB-inclined': { ...standard, guardGap: 0.044, crossingGap: 0.044, switchGap: 0.05, throw: 0.11, bearerPitch: 0.71 },
  'GB-vertical': { ...standard, gauge: 1.432, guardGap: 0.041, crossingGap: 0.041, switchGap: 0.05, throw: 0.11, bearerPitch: 0.71 },
};

export function trackDimensions(map: YardMapData, node?: TrackNode): TrackworkDimensions {
  // Also support old embedded maps that predate the profile field.
  const { profile = siteId(map) === 'yokkaichi_jr_yard_v1' ? 'JP-1067' : 'CN-1435', ...local } = map.trackwork ?? {};
  const preset = TRACK_PROFILES[profile];
  if (!Object.hasOwn(TRACK_PROFILES, profile)) throw new Error(`未知工务型号 ${profile}`);
  const override = node?.trackwork ?? {};
  if (Object.keys(override).some((k) => ['gauge', 'railHead', 'bearerPitch', 'bearerEnd'].includes(k))) {
    throw new Error('轨距、轨头与岔枕布置应按地图统一设置');
  }
  const d = { ...preset, ...local, ...override };
  if (!Object.values(d).every((x) => Number.isFinite(x) && x > 0) ||
      d.throw <= Math.max(d.switchGap, d.crossingGap) || d.throw >= d.gauge / 2 ||
      d.flareGap < Math.max(d.guardGap, d.crossingGap) || d.flareGap + d.railHead >= d.gauge / 2 ||
      d.bearerPitch < 0.26 || d.railHead < 0.01 ||
      d.tipOffset >= d.railHead || d.heelOffset <= d.railHead + d.switchGap ||
      d.heelOffset >= d.gauge / 2) throw new Error('工务尺寸超出轨距或轮缘净空范围');
  return d;
}
