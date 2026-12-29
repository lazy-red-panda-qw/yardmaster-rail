import type { Vehicle } from '../core/types';

export type Appearance = Pick<Vehicle, 'id' | 'kind' | 'modelId' | 'cargoType' |
  'cargoLoaded' | 'flipped' | 'length' | 'width' | 'dimensions' | 'unitRole'>;

export function bodyShape(v: Appearance) {
  switch (v.kind) {
    case 'shunter':
      switch (v.modelId) {
        case 'SW-07': return 'compact';
        case 'DF7G': return 'df7';
        case 'HXN3B': return 'hxn3b';
        default: return 'hood';
      }
    case 'mainline_loco': return v.modelId === 'GE_ES44AC' ? 'hood' : 'twin';
    case 'passenger_coach':
      switch (v.modelId) {
        case 'JRC_HC85': return 'express';
        case 'JRC_KIHA75': return 'rapid';
        case 'JRC_313_1300':
        case 'JRC_LOCAL': return 'local';
        default: return 'coach';
      }
    case 'flatcar': return v.cargoType === 'container' || v.modelId === 'KOKI_107' ? 'rack' : 'deck';
    case 'tankcar': return v.cargoType === 'cement' || v.modelId === 'TAKI_1300' ? 'cement' : 'oil';
    case 'gondola': return 'open';
    default: return 'van';
  }
}

export type BodyShape = ReturnType<typeof bodyShape>;
