import { MapBounds, Vec2 } from '../core';

export class Camera {
  cx = 0;
  cy = 20;
  zoom = 3.2; // pixels per meter
  minZoom = 0.35;
  readonly maxZoom = 96; // four device pixels across a 42 mm flangeway at DPR 1
  worldBounds: MapBounds | null = null;

  setWorldBounds(bounds: MapBounds, width: number, height: number): void {
    this.worldBounds = bounds;
    const bw = Math.max(40, bounds.maxX - bounds.minX);
    const bh = Math.max(40, bounds.maxY - bounds.minY);
    const fitZoom = Math.min((width * 0.58) / bw, (height * 0.58) / bh);
    this.minZoom = Math.max(0.25, Math.min(1.6, fitZoom));
    this.clamp();
  }

  clamp(): void {
    this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom));
    if (!this.worldBounds) return;
    const b = this.worldBounds;
    const bw = Math.max(40, b.maxX - b.minX);
    const bh = Math.max(40, b.maxY - b.minY);
    const padX = Math.max(120, bw * 0.18);
    const padY = Math.max(120, bh * 0.18);
    this.cx = Math.max(b.minX - padX, Math.min(b.maxX + padX, this.cx));
    this.cy = Math.max(b.minY - padY, Math.min(b.maxY + padY, this.cy));
  }

  worldToScreen(wx: number, wy: number, width: number, height: number): Vec2 {
    return {
      x: (wx - this.cx) * this.zoom + width * 0.5,
      y: (wy - this.cy) * this.zoom + height * 0.5,
    };
  }

  screenToWorld(sx: number, sy: number, width: number, height: number): Vec2 {
    return {
      x: (sx - width * 0.5) / this.zoom + this.cx,
      y: (sy - height * 0.5) / this.zoom + this.cy,
    };
  }

  zoomAt(
    sx: number,
    sy: number,
    factor: number,
    width: number,
    height: number
  ): void {
    const before = this.screenToWorld(sx, sy, width, height);
    this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * factor));
    const after = this.screenToWorld(sx, sy, width, height);
    this.cx += before.x - after.x;
    this.cy += before.y - after.y;
    this.clamp();
  }

  panByScreenDelta(dx: number, dy: number): void {
    this.cx -= dx / this.zoom;
    this.cy -= dy / this.zoom;
    this.clamp();
  }

  getVisibleWorldBounds(width: number, height: number, marginM = 24): MapBounds {
    const halfW = width * 0.5 / this.zoom;
    const halfH = height * 0.5 / this.zoom;
    return {
      minX: this.cx - halfW - marginM,
      maxX: this.cx + halfW + marginM,
      minY: this.cy - halfH - marginM,
      maxY: this.cy + halfH + marginM,
    };
  }

  fitBounds(bounds: MapBounds, width: number, height: number, padding = 48): void {
    this.setWorldBounds(bounds, width, height);
    const bw = Math.max(10, bounds.maxX - bounds.minX);
    const bh = Math.max(10, bounds.maxY - bounds.minY);
    const usableW = Math.max(100, width - padding * 2);
    const usableH = Math.max(100, height - padding * 2);
    this.zoom = Math.max(
      this.minZoom,
      Math.min(this.maxZoom, Math.min(usableW / bw, usableH / bh))
    );
    this.cx = (bounds.minX + bounds.maxX) * 0.5;
    this.cy = (bounds.minY + bounds.maxY) * 0.5;
    this.clamp();
  }
}
