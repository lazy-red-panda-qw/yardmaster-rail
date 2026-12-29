import { bodyShape, type Appearance, type BodyShape } from '../rolling-stock/appearance';

// Presentation only. Every measurement below is local to the painted body.
export const paints = {
  ink: '#302f2b', paper: '#e5daca', ochre: '#d8ae67',
  boxes: ['#884f50', '#647e82', '#b88558', '#6d7862', '#a9a294', '#665c68',
    '#7d3b4d', '#8a4458', '#b4b5ae', '#659393'],
};

export type Stamp = {
  modelId?: string;
  shape: BodyShape | 'shortBox' | 'longBox' | 'jumboBox';
  length: number;
  width: number;
  variant: number;
  loaded: boolean;
  cab: boolean;
  shellWidth?: number;
  pantographs?: boolean;
};

export function describeCar(v: Appearance, front: boolean, rear: boolean) {
  const body = bodyShape(v);
  let hash = 2166136261;
  for (const c of v.id + '|' + v.modelId + '|' + v.cargoType) {
    hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
  }
  const unit = body === 'express' || body === 'rapid' || body === 'local';
  const boxes: Stamp[] = [];
  if (body === 'rack' && v.cargoLoaded) {
    // JR Freight lists five 12 ft, three 20 ft or two 30 ft boxes on a Koki 107.
    // Keep the small Japanese boxes off other regions' container cars.
    const count = v.modelId === 'KOKI_107' ? [5, 3, 2][hash % 3]
      : v.modelId === 'WELL_CAR' ? 1 : v.modelId === 'SGNS' ? 3 : 2;
    for (let i = 0; i < count; i++) {
      hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
      const { length, width } = boxBounds(v.length, v.width, count, i, v.modelId);
      boxes.push({
        length, width,
        shape: count === 5 ? 'shortBox' : length < 7 ? 'longBox' : 'jumboBox',
        variant: v.modelId === 'KOKI_107' ? 6 + (hash >>> 10) % 4 : (hash >>> 10) % 6,
        loaded: false, cab: false,
      });
    }
  }
  const stamp: Stamp = {
    modelId: v.modelId, shape: body, length: v.length, width: v.width,
    cab: unit && (v.unitRole ? v.unitRole !== 'intermediate' : front || rear),
    ...(v.dimensions && (unit || body === 'df7' || body === 'hxn3b') && { shellWidth: v.dimensions.shellWidth, pantographs: v.unitRole === 'motorCab' }),
    loaded: v.cargoLoaded && body === 'open' && v.modelId !== 'HOKI_1000',
    variant: body === 'twin' ? Number(v.modelId !== 'JRF_DF200')
      : body === 'open' ? Number(v.cargoType === 'ore') : 0,
  };
  return { stamp, boxes, reverse: unit && !v.unitRole ? rear && !front : v.flipped };
}

// Keep the landing points clear of end decks. The Koki's three container
// patterns share the same open frame even after unloading.
export function boxBounds(length: number, width: number, count: number, index: number, modelId?: string) {
  // The handbrake and walkway at the Koki's +x end stay uncovered.
  const platform = modelId === 'KOKI_107' ? 0.54 : 0;
  const maxPitch = (length * 0.984 - platform) / count;
  const spacing = modelId === 'WELL_CAR' ? 12.192 : modelId === 'NX70' ? 6.096
    : modelId === 'SGNS' ? 5.95 : maxPitch;
  const pitch = Math.min(maxPitch, spacing);
  const boxLength = modelId === 'WELL_CAR' ? pitch : modelId === 'SGNS' ? pitch - 0.11 : pitch * 0.988;
  const w = Math.min(count === 5 ? 2.45 : 2.438, width * 0.89);
  return { x: pitch * (index - (count - 1) / 2) - (boxLength + platform) / 2, y: -w / 2, length: boxLength, width: w };
}

// One blend for the train, even if its engine or last wagon leaves the view.
// CSS pixels govern perceived size. The atlas uses device pixels for sampling.
export function textureWeight(cars: readonly { length:number; width:number }[], zoom:number,
  viewportWidth:number, viewportHeight:number) {
  if (!cars.length) return 0;
  let area = 0, width = 0;
  for (const car of cars) {
    area += car.length * car.width;
    width += car.width;
  }
  // The square root keeps area ratios linear in zoom. The bounds ensure that
  // a shallow bottom dock cannot enable textures at icon size, and that
  // ultrawide displays keep them as soon as the roof is legible.
  const footprint = zoom * Math.sqrt(area / cars.length);
  const reference = Math.max(46, Math.min(70, .053 * Math.sqrt(viewportWidth * viewportHeight)));
  const beam = zoom * width / cars.length;
  const score = Math.min(footprint / reference, beam / 19);
  const t = Math.max(0, Math.min(1, (score - .82) / .36));
  return t * t * (3 - 2*t);
}

export function detailLevel(zoom: number) {
  return zoom < 16 ? 0 : zoom < 48 ? 1 : 2;
}
