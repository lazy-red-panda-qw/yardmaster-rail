import type { MapBounds } from '../core';

// Cache fixed scenery in physical pixels. Neighbouring tiles share a gutter
// so a subpixel camera translation can filter across the boundary.
const SIDE = 512;
const GUTTER = 2;
const EXTENT = SIDE + GUTTER * 2;
const BYTES = EXTENT * EXTENT * 4;
const LIMIT = 64 * 1024 * 1024;

type Paint = (ctx: CanvasRenderingContext2D, bounds: MapBounds) => void;

export class GroundTiles {
  private readonly tiles = new Map<string, CanvasRenderingContext2D>();
  private source?: object;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private mapChanges = 0;

  get stats() {
    return { count: this.tiles.size, bytes: this.tiles.size * BYTES, limit: LIMIT,
      hits: this.hits, misses: this.misses, evictions: this.evictions, mapChanges: this.mapChanges };
  }

  private allocate() {
    if ((this.tiles.size + 1) * BYTES > LIMIT) {
      const [key, pen] = this.tiles.entries().next().value!;
      this.tiles.delete(key);
      this.evictions++;
      pen.resetTransform();
      pen.clearRect(0, 0, EXTENT, EXTENT);
      return pen;
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = EXTENT;
    const pen = canvas.getContext('2d');
    if (!pen) throw new Error('无法创建底图画布');
    return pen;
  }

  paint(ctx: CanvasRenderingContext2D, source: object, zoom: number, draw: Paint) {
    if (this.source !== source) {
      for (const pen of this.tiles.values()) pen.canvas.width = pen.canvas.height = 0;
      this.tiles.clear();
      if (this.source) this.mapChanges++;
      this.source = source;
    }
    const { width, height } = ctx.canvas;
    const { a: scale, e, f } = ctx.getTransform();
    const dx = Math.round(e), dy = Math.round(f);
    const revision = zoom + '/' + scale + '/';
    ctx.save();
    ctx.resetTransform();
    // Integer destination rectangles partition the backing store exactly.
    // Carry the fractional translation in the source instead of rounding the camera.
    for (let y = Math.floor(-dy / SIDE) * SIDE; y + dy < height; y += SIDE) {
      for (let x = Math.floor(-dx / SIDE) * SIDE; x + dx < width; x += SIDE) {
        const key = revision + x + '/' + y;
        let pen = this.tiles.get(key);
        if (pen) {
          this.tiles.delete(key);
          this.hits++;
        } else {
          pen = this.allocate();
          this.misses++;
          pen.save();
          pen.setTransform(scale, 0, 0, scale, GUTTER - x, GUTTER - y);
          draw(pen, {
            minX: (x - GUTTER) / scale, minY: (y - GUTTER) / scale,
            maxX: (x + SIDE + GUTTER) / scale, maxY: (y + SIDE + GUTTER) / scale,
          });
          pen.restore();
        }
        this.tiles.set(key, pen);
        ctx.drawImage(pen.canvas, GUTTER + dx - e, GUTTER + dy - f, SIDE, SIDE, x + dx, y + dy, SIDE, SIDE);
      }
    }
    ctx.restore();
  }
}
