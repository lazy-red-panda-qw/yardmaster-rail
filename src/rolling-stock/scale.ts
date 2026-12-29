import { ROLLING_STOCK_PRESETS as base, EXTRA_ROLLING_STOCK_SPECS as other,
  type RollingStockSpec } from './legacy5a';

// Measurements and estimates: tools/vehicle-review/models.json.
// Keep the 5A traction and brake calibration independent of body geometry.
export interface VehicleDimensions {
  overCouplers: number;
  bogieCenters: number;
  shellWidth: number;
}

function scaled(source: RollingStockSpec, length: number, width: number,
  overCouplers: number, bogieCenters: number, shellWidth = width): RollingStockSpec {
  if (!(overCouplers > length && length > bogieCenters && bogieCenters > 0 && width >= shellWidth && shellWidth > 0)) {
    throw new Error('无效的车辆几何 ' + source.modelId);
  }
  return { ...source, length, width, dimensions: Object.freeze({ overCouplers, bogieCenters, shellWidth }) };
}

export const scaleRegions = {
  ...base,
  CN: { ...base.CN, shunter: {
    ...scaled(base.CN.shunter, 18.4, 3.285, 19.4, 11.2), color: '#b13c39',
  } },
  JP: { ...base.JP, passengerCoach: {
    ...scaled(base.JP.passengerCoach, 20.8, 2.943, 21.3, 14.4, 2.9), color: '#c9c7bc',
  } },
};

export const scaleExtras = {
  ...other,
  HXN3B: { ...scaled(other.HXN3B, 21.25, 3.2, 22.25, 13.9), color: '#db702e' },
  JRC_HC85: { ...scaled(other.JRC_HC85, 20.8, 2.918, 21.3, 14.4, 2.9), color: '#eeeae2' },
  JRC_313_1300: {
    ...scaled(other.JRC_LOCAL, 19.67, 2.978, 20.1, 13.8, 2.93),
    modelId: 'JRC_313_1300', codePrefix: '313', color: '#bcc2bf', isDmu: false, isEmu: true,
  },
};
