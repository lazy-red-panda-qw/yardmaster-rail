import type { Stamp } from './vehicleMaterials';

// Every 5A body dimension is a multiple of 5 cm. With these densities both
// axes land on whole pixels, including e.g. 3.05 m and 2.95 m widths.
const buckets = [20, 40, 60, 100, 140, 200];
export function stampSpec(stamp: Stamp, lod: 1 | 2, pixelsPerMeter: number) {
  const scale = buckets.find((p) => p >= pixelsPerMeter) ?? 200;
  const { length, width } = stamp;
  const key = [stamp.modelId, stamp.shape, length, width, stamp.shellWidth, stamp.pantographs, +stamp.loaded,
    stamp.variant, +stamp.cab, lod, scale].join('/');
  const round = stamp.shellWidth ? Math.ceil : Math.round;
  return { key, length, width, scale, w: round(length * scale), h: round(width * scale) };
}

type Surface = { width: number; height: number; close?: () => void };
export class StampAtlas<T extends Surface> {
  private readonly entries = new Map<string, T>();
  private bytes = 0;
  private bakes = 0;
  private evictions = 0;

  constructor(private readonly maxCount = 48, private readonly maxBytes = 64 * 1024 ** 2) {}

  get stats() {
    return { count: this.entries.size, bytes: this.bytes, bakes: this.bakes, evictions: this.evictions };
  }

  get(spec: ReturnType<typeof stampSpec>, bake: (width: number, height: number) => T) {
    const { key, w, h } = spec;
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit;
    }
    const cost = w * h * 4;
    if (cost > this.maxBytes || this.maxCount < 1) throw new RangeError('车辆印章超出缓存预算');
    while (this.bytes + cost > this.maxBytes || this.entries.size >= this.maxCount) {
      const [old, surface] = this.entries.entries().next().value!;
      this.entries.delete(old);
      this.bytes -= surface.width * surface.height * 4;
      if (surface.close) surface.close();
      else surface.width = surface.height = 0;
      this.evictions++;
    }
    const surface = bake(w, h);
    this.entries.set(key, surface);
    this.bakes++;
    this.bytes += cost;
    return surface;
  }
}
