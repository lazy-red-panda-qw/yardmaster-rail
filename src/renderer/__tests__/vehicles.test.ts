import { describe, expect, it, vi } from 'vitest';
import { EXTRA_ROLLING_STOCK_SPECS, ROLLING_STOCK_PRESETS, getFreightCarSpec } from '../../core';
import { StampAtlas, stampSpec } from '../stampAtlas';
import { boxBounds, describeCar, detailLevel } from '../vehicleMaterials';
import { drawBody } from '../rollingStockLayer';

const car = { ...getFreightCarSpec('JP', 'container'), id: 'C12', cargoLoaded: true, flipped: false };
const spec = (id: string, ppm = 96) =>
  stampSpec(describeCar({ ...car, id }, false, false).stamp, 2, ppm);

describe('rolling stock art', () => {
  it('uses a shared deck, discrete pixel buckets and a separate JR container fleet', () => {
    const counts = new Set<number>(), keys = new Set<string>();
    for (let i = 0; i < 600; i++) {
      const v = { ...car, id: 'c' + i };
      const art = describeCar(v, false, false);
      counts.add(art.boxes.length);
      expect(describeCar({ ...v }, false, false)).toEqual(art);
      expect(describeCar({ ...v, cargoLoaded: false }, false, false).stamp).toEqual(art.stamp);
      expect(describeCar({ ...v, modelId: 'NX70' }, false, false).boxes).toHaveLength(2);
      keys.add(spec(v.id, 65 + i / 20).key);
    }
    expect(counts).toEqual(new Set([2, 3, 5]));
    expect(keys.size).toBe(1);
    expect([1, 15.99, 16, 38, 48, 96].map(detailLevel)).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it('evicts by recency, immediately releases surfaces and independently enforces the byte limit', () => {
    const atlas = new StampAtlas<{width: number; height: number}>(2);
    const bake = (width: number, height: number) => ({ width, height });
    const a = spec('a', 31), b = spec('b', 48), c = spec('c', 96);
    const first = atlas.get(a, bake), second = atlas.get(b, bake);
    expect(atlas.get(a, bake)).toBe(first);
    atlas.get(c, bake);
    expect(second.width).toBe(0);
    expect(first.width).toBe(a.w);
    expect(atlas.stats).toMatchObject({ count: 2, bakes: 3, evictions: 1 });
    const budget = 4 * c.w * c.h;
    const small = new StampAtlas<ReturnType<typeof bake>>(100, budget);
    small.get(a, bake);
    small.get(c, bake);
    expect(small.stats).toMatchObject({ count: 1, bytes: budget, evictions: 1 });
    expect(() => small.get(spec('d', 192), bake)).toThrow(RangeError);
  });

  it('keeps the actual blits inside the nominal body and both closed knuckles within the 0.6 m gap', () => {
    const specs = Object.values(ROLLING_STOCK_PRESETS).flatMap(p =>
      [p.mainlineLoco, p.shunter, p.passengerCoach, ...Object.values(p.freightByCargo)]);
    specs.push(...Object.values(EXTRA_ROLLING_STOCK_SPECS));
    const end = { connected: true, pipe: true };
    for (const v of specs) {
      const { length, width } = v;
      for (const count of [2, 3, 5]) for (let i = 0; i < count; i++) {
        const box = boxBounds(length, width, count, i);
        expect(Math.abs(box.x + box.length / 2) + box.length / 2).toBeLessThanOrEqual(length / 2);
        expect(box.width).toBeLessThan(width);
      }
      const bounds: number[][] = [];
      const noop = () => {};
      const ctx = new Proxy({
        drawImage: (_img: unknown, ...rect: number[]) => bounds.push(rect),
        fillRect(x: number, y: number, w: number, h: number) {
          expect(x + w).toBeLessThanOrEqual(length / 2 + 0.300001);
          // Contact shadows extend 0.144 m from the sill. End beams stay inside.
          expect(y + h).toBeLessThanOrEqual(width / 2 + (x < 0 ? 0.145 : 1e-6));
        },
      }, { get: (obj, k) => Reflect.get(obj, k) ?? noop }) as unknown as CanvasRenderingContext2D;
      class Surface {
        constructor(public width: number, public height: number) {}
        getContext() { return new Proxy({}, { get: () => noop }); }
      }
      vi.stubGlobal('OffscreenCanvas', Surface);
      try {
        drawBody(ctx, { ...car, ...v, isLocomotive: false }, end, end, 0.3, 96, 192, false);
      } finally {
        vi.unstubAllGlobals();
      }
      expect(bounds[0]).toEqual([-length / 2, -width / 2, length, width]);
      for (const [x, y, w, h] of bounds) {
        expect(x).toBeGreaterThanOrEqual(-length / 2);
        expect(y).toBeGreaterThanOrEqual(-width / 2);
        expect(x + w).toBeLessThanOrEqual(length / 2);
        expect(y + h).toBeLessThanOrEqual(width / 2);
      }
    }
  });
});
