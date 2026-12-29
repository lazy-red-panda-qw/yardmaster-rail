// Yardmaster 5A gameplay data (0c4ed27), in metres, tonnes, kW and kN.
// Length is the body used by the simulation, excluding the inter-car gap.
// These values do not represent measured dimensions or rated engine outputs.
import type { CargoType, SignalSystemId, VehicleKind } from '../core/types';

export interface RollingStockSpec {
  kind: VehicleKind;
  modelId: string;
  codePrefix: string;
  dimensions?: import('./scale').VehicleDimensions;
  length: number;
  width: number;
  color: string;
  cargoType: CargoType;
  maxSpeedKmh: number;
  massTons: number; // tare mass for freight cars; service weight for locos/coaches
  tareTons?: number;
  cargoTons?: number;
  powerKw?: number;
  maxTractiveEffortKn?: number;
  isDmu?: boolean;
  isEmu?: boolean;
}

export interface RegionalRollingStockPreset {
  mainlineLoco: RollingStockSpec;
  shunter: RollingStockSpec;
  passengerCoach: RollingStockSpec;
  freightByCargo: Record<Exclude<CargoType, 'none' | 'cement'>, RollingStockSpec>;
  passengerTrainPrefix: string;
  freightTrainPrefix: string;
}

export const ROLLING_STOCK_PRESETS: Record<SignalSystemId, RegionalRollingStockPreset> = {
  CN: {
    mainlineLoco: {
      kind: 'mainline_loco',
      modelId: 'DF4D-MAIN',
      codePrefix: 'DF',
      length: 17.5,
      width: 3.15,
      color: '#596B78',
      cargoType: 'none',
      maxSpeedKmh: 100,
      massTons: 138,
      powerKw: 2940,
      maxTractiveEffortKn: 340,
    },
    shunter: {
      kind: 'shunter',
      modelId: 'DF7G',
      codePrefix: 'SW',
      length: 11.5,
      width: 3.05,
      color: '#C49347',
      cargoType: 'none',
      maxSpeedKmh: 80,
      massTons: 135,
      powerKw: 1840,
      maxTractiveEffortKn: 324,
    },
    passengerCoach: {
      kind: 'passenger_coach',
      modelId: 'YZ25G',
      codePrefix: 'YZ',
      length: 17.0,
      width: 3.1,
      color: '#3F5E4B',
      cargoType: 'none',
      maxSpeedKmh: 120,
      massTons: 46,
    },
    freightByCargo: {
      coal: { kind: 'gondola', modelId: 'C70', codePrefix: 'G', length: 13.5, width: 3.0, color: '#5F6E57', cargoType: 'coal', maxSpeedKmh: 75, massTons: 24, tareTons: 24, cargoTons: 60 },
      ore: { kind: 'gondola', modelId: 'C70E', codePrefix: 'K', length: 13.5, width: 3.0, color: '#6D6557', cargoType: 'ore', maxSpeedKmh: 75, massTons: 24, tareTons: 24, cargoTons: 60 },
      general: { kind: 'boxcar', modelId: 'P70', codePrefix: 'P', length: 14.5, width: 3.1, color: '#8C6A4A', cargoType: 'general', maxSpeedKmh: 75, massTons: 23, tareTons: 23, cargoTons: 55 },
      container: { kind: 'flatcar', modelId: 'NX70', codePrefix: 'C', length: 16.5, width: 3.0, color: '#596B78', cargoType: 'container', maxSpeedKmh: 95, massTons: 23, tareTons: 23, cargoTons: 55 },
      fuel: { kind: 'tankcar', modelId: 'G70K', codePrefix: 'T', length: 13.8, width: 3.0, color: '#D9D2C5', cargoType: 'fuel', maxSpeedKmh: 75, massTons: 25, tareTons: 25, cargoTons: 58 },
    },
    passengerTrainPrefix: 'K',
    freightTrainPrefix: '',
  },
  JP: {
    mainlineLoco: {
      kind: 'mainline_loco',
      modelId: 'JRF_DF200',
      codePrefix: 'DF200',
      length: 19.6,
      width: 2.95,
      color: '#B84A39',
      cargoType: 'none',
      maxSpeedKmh: 110,
      massTons: 96,
      powerKw: 2600,
      maxTractiveEffortKn: 320,
    },
    shunter: {
      kind: 'shunter',
      modelId: 'JNR_DE10',
      codePrefix: 'DE10',
      length: 14.2,
      width: 2.95,
      color: '#C4533A',
      cargoType: 'none',
      maxSpeedKmh: 85,
      massTons: 65,
      powerKw: 1000,
      maxTractiveEffortKn: 180,
    },
    passengerCoach: {
      kind: 'passenger_coach',
      modelId: 'JRC_KIHA75',
      codePrefix: 'キハ75',
      length: 18.0,
      width: 2.95,
      color: '#C9BFA8',
      cargoType: 'none',
      maxSpeedKmh: 120,
      massTons: 38,
      powerKw: 515,
      maxTractiveEffortKn: 65,
      isDmu: true,
    },
    freightByCargo: {
      coal: { kind: 'gondola', modelId: 'HOKI_1000', codePrefix: 'ホキ', length: 13.2, width: 2.9, color: '#4E5358', cargoType: 'coal', maxSpeedKmh: 75, massTons: 23, tareTons: 23, cargoTons: 44 },
      ore: { kind: 'gondola', modelId: 'HOKI_1000', codePrefix: 'ホキ', length: 13.2, width: 2.9, color: '#4E5358', cargoType: 'ore', maxSpeedKmh: 75, massTons: 23, tareTons: 23, cargoTons: 44 },
      general: { kind: 'boxcar', modelId: 'WAMU_80000', codePrefix: 'ワム', length: 13.8, width: 2.9, color: '#855840', cargoType: 'general', maxSpeedKmh: 75, massTons: 20, tareTons: 20, cargoTons: 40 },
      container: { kind: 'flatcar', modelId: 'KOKI_107', codePrefix: 'コキ', length: 18.5, width: 2.9, color: '#4E6B82', cargoType: 'container', maxSpeedKmh: 95, massTons: 21, tareTons: 21, cargoTons: 42 },
      fuel: { kind: 'tankcar', modelId: 'TAKI_1000', codePrefix: 'タキ', length: 13.6, width: 2.9, color: '#4F7259', cargoType: 'fuel', maxSpeedKmh: 75, massTons: 16.9, tareTons: 16.9, cargoTons: 45 },
    },
    passengerTrainPrefix: '快速',
    freightTrainPrefix: '貨',
  },
  US: {
    mainlineLoco: {
      kind: 'mainline_loco',
      modelId: 'GE_ES44AC',
      codePrefix: 'ES44',
      length: 21.0,
      width: 3.15,
      color: '#B88438',
      cargoType: 'none',
      maxSpeedKmh: 110,
      massTons: 185,
      powerKw: 3280,
      maxTractiveEffortKn: 480,
    },
    shunter: {
      kind: 'shunter',
      modelId: 'EMD_GP38_2',
      codePrefix: 'GP38',
      length: 16.2,
      width: 3.05,
      color: '#4F6373',
      cargoType: 'none',
      maxSpeedKmh: 100,
      massTons: 118,
      powerKw: 1490,
      maxTractiveEffortKn: 295,
    },
    passengerCoach: {
      kind: 'passenger_coach',
      modelId: 'AMFLEET_I',
      codePrefix: 'AMF',
      length: 20.0,
      width: 3.1,
      color: '#B6B4AE',
      cargoType: 'none',
      maxSpeedKmh: 120,
      massTons: 48,
    },
    freightByCargo: {
      coal: { kind: 'gondola', modelId: 'BETHGON', codePrefix: 'HOP', length: 15.2, width: 3.1, color: '#494745', cargoType: 'coal', maxSpeedKmh: 75, massTons: 26, tareTons: 26, cargoTons: 60 },
      ore: { kind: 'gondola', modelId: 'ORE_GON', codePrefix: 'ORE', length: 14.0, width: 3.1, color: '#7D4E3B', cargoType: 'ore', maxSpeedKmh: 75, massTons: 25, tareTons: 25, cargoTons: 60 },
      general: { kind: 'boxcar', modelId: 'HICUBE_BOX', codePrefix: 'BOX', length: 16.5, width: 3.15, color: '#9E4B3B', cargoType: 'general', maxSpeedKmh: 75, massTons: 24, tareTons: 24, cargoTons: 55 },
      container: { kind: 'flatcar', modelId: 'WELL_CAR', codePrefix: 'WELL', length: 18.0, width: 3.1, color: '#C49347', cargoType: 'container', maxSpeedKmh: 95, massTons: 24, tareTons: 24, cargoTons: 58 },
      fuel: { kind: 'tankcar', modelId: 'DOT_117', codePrefix: 'TANK', length: 16.0, width: 3.05, color: '#2F3134', cargoType: 'fuel', maxSpeedKmh: 75, massTons: 26, tareTons: 26, cargoTons: 58 },
    },
    passengerTrainPrefix: 'AMT',
    freightTrainPrefix: 'UP',
  },
  EU: {
    mainlineLoco: {
      kind: 'mainline_loco',
      modelId: 'DB_BR185',
      codePrefix: 'BR185',
      length: 18.9,
      width: 3.0,
      color: '#A93F39',
      cargoType: 'none',
      maxSpeedKmh: 120,
      massTons: 84,
      powerKw: 5600,
      maxTractiveEffortKn: 300,
    },
    shunter: {
      kind: 'shunter',
      modelId: 'DB_BR294',
      codePrefix: 'BR294',
      length: 14.3,
      width: 2.95,
      color: '#B04A3B',
      cargoType: 'none',
      maxSpeedKmh: 80,
      massTons: 78,
      powerKw: 1000,
      maxTractiveEffortKn: 236,
    },
    passengerCoach: {
      kind: 'passenger_coach',
      modelId: 'DB_IC_COACH',
      codePrefix: 'IC',
      length: 19.5,
      width: 2.95,
      color: '#DBD6CC',
      cargoType: 'none',
      maxSpeedKmh: 120,
      massTons: 44,
    },
    freightByCargo: {
      coal: { kind: 'gondola', modelId: 'EAOS', codePrefix: 'Eaos', length: 14.0, width: 2.95, color: '#6E5042', cargoType: 'coal', maxSpeedKmh: 75, massTons: 23, tareTons: 23, cargoTons: 54 },
      ore: { kind: 'gondola', modelId: 'FALNS', codePrefix: 'Falns', length: 13.5, width: 2.95, color: '#5A4A42', cargoType: 'ore', maxSpeedKmh: 75, massTons: 24, tareTons: 24, cargoTons: 58 },
      general: { kind: 'boxcar', modelId: 'HBBINS', codePrefix: 'Hbbins', length: 15.5, width: 2.95, color: '#7A6F62', cargoType: 'general', maxSpeedKmh: 75, massTons: 22, tareTons: 22, cargoTons: 50 },
      container: { kind: 'flatcar', modelId: 'SGNS', codePrefix: 'Sgns', length: 18.2, width: 2.95, color: '#4E5B66', cargoType: 'container', maxSpeedKmh: 95, massTons: 21, tareTons: 21, cargoTons: 50 },
      fuel: { kind: 'tankcar', modelId: 'ZACNS', codePrefix: 'Zacns', length: 15.4, width: 2.95, color: '#4A5156', cargoType: 'fuel', maxSpeedKmh: 75, massTons: 25, tareTons: 25, cargoTons: 56 },
    },
    passengerTrainPrefix: 'IC',
    freightTrainPrefix: 'GZ',
  },
};

export const EXTRA_ROLLING_STOCK_SPECS: Record<string, RollingStockSpec> = {
  // Oakridge's fictional industrial switcher had CN shunter performance in 5A.
  'SW-07': {
    kind: 'shunter', modelId: 'SW-07', codePrefix: 'SW', length: 11.5,
    width: 3.1, color: '#C49347', cargoType: 'none', maxSpeedKmh: 80, massTons: 135,
    powerKw: 1840, maxTractiveEffortKn: 324,
  },
  JRC_LOCAL: {
    kind: 'passenger_coach', modelId: 'JRC_LOCAL', codePrefix: '普通', length: 19.5,
    width: 2.95, color: '#638076', cargoType: 'none', maxSpeedKmh: 110, massTons: 36,
    powerKw: 420, maxTractiveEffortKn: 58, isDmu: true,
  },
  TAKI_1300: {
    modelId: 'TAKI_1300', kind: 'tankcar', cargoType: 'cement', codePrefix: 'タキ1300',
    length: 12.5, width: 2.9, color: '#A29781', maxSpeedKmh: 75,
    massTons: 20, tareTons: 20, cargoTons: 39,
  },
  JRC_HC85: {
    kind: 'passenger_coach',
    modelId: 'JRC_HC85',
    codePrefix: 'HC85',
    length: 20.0,
    width: 2.95,
    color: '#D8D3C8',
    cargoType: 'none',
    maxSpeedKmh: 120,
    massTons: 42,
    powerKw: 560,
    maxTractiveEffortKn: 72,
    isDmu: true,
  },
  HXN3B: {
    kind: 'shunter',
    modelId: 'HXN3B',
    codePrefix: 'HXN3B',
    length: 16.8,
    width: 3.1,
    color: '#596B78',
    cargoType: 'none',
    maxSpeedKmh: 100,
    massTons: 150,
    powerKw: 3100,
    maxTractiveEffortKn: 440,
  },
  EMD_SW1500: {
    kind: 'shunter',
    modelId: 'EMD_SW1500',
    codePrefix: 'SW15',
    length: 13.6,
    width: 3.05,
    color: '#6A7B8A',
    cargoType: 'none',
    maxSpeedKmh: 80,
    massTons: 112,
    powerKw: 1120,
    maxTractiveEffortKn: 250,
  },
};
