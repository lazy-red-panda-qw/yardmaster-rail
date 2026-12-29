// Pass 0 architectural engineering basemap renderer (Kodak 5200 low-saturation warm tone).
// Precomputes world AABBs per map via WeakMap for strict viewport culling & 60 FPS pan/zoom.

import { drawPortWater, type Port } from './harbour';
import { BasemapBuilding, MapBasemapData, MapBounds, Vec2 } from '../core';

interface CachedItem<T> {
  item: T;
  bbox: MapBounds;
}

interface CachedBasemap {
  landuse: Array<CachedItem<MapBasemapData['landusePolygons'][number]>>;
  waterPolys: Array<CachedItem<MapBasemapData['waterPolygons'][number]>>;
  waterways: Array<CachedItem<MapBasemapData['waterways'][number]>>;
  roads: Array<CachedItem<MapBasemapData['roads'][number]>>;
  buildings: Array<CachedItem<MapBasemapData['buildings'][number]> & { isLarge: boolean }>;
}

const cache = new WeakMap<MapBasemapData, CachedBasemap>();

function bboxOfPts(pts: Vec2[]): MapBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function getCached(bm: MapBasemapData): CachedBasemap {
  let c = cache.get(bm);
  if (c) return c;

  c = {
    landuse: bm.landusePolygons.map((item) => ({ item, bbox: bboxOfPts(item.points) })),
    waterPolys: bm.waterPolygons.map((item) => ({ item, bbox: bboxOfPts(item.points) })),
    waterways: bm.waterways.map((item) => ({ item, bbox: bboxOfPts(item.points) })),
    roads: bm.roads.map((item) => ({ item, bbox: bboxOfPts(item.points) })),
    buildings: bm.buildings.map((item) => {
      if (item.center && item.radiusM !== undefined) {
        const r = item.radiusM;
        return {
          item,
          bbox: {
            minX: item.center.x - r,
            maxX: item.center.x + r,
            minY: item.center.y - r,
            maxY: item.center.y + r,
          },
          isLarge: true,
        };
      }
      const pts = item.points ?? [];
      const bbox = pts.length > 0 ? bboxOfPts(pts) : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
      const span = Math.max(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);
      return { item, bbox, isLarge: span >= 28 };
    }),
  };
  cache.set(bm, c);
  return c;
}

function intersects(a: MapBounds, b: MapBounds, pad = 0): boolean {
  return (
    a.maxX + pad >= b.minX &&
    a.minX - pad <= b.maxX &&
    a.maxY + pad >= b.minY &&
    a.minY - pad <= b.maxY
  );
}

function tracePoly(ctx: CanvasRenderingContext2D, pts: Vec2[]): void {
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

function traceLine(ctx: CanvasRenderingContext2D, pts: Vec2[]): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
}

export function drawBasemap(
  ctx: CanvasRenderingContext2D,
  basemap: MapBasemapData | undefined,
  zoom: number,
  viewBounds: MapBounds,
  overhead?: ReadonlySet<BasemapBuilding>,
  port?: Port
): void {
  if (!basemap) return;
  const cached = getCached(basemap);

  ctx.save();

  // 1. Landuse zones (subtle desaturated tint slightly darker/greener than base paper)
  for (const { item, bbox } of cached.landuse) {
    if (!intersects(bbox, viewBounds, 20)) continue;
    tracePoly(ctx, item.points);
    if (item.kind === 'industrial') ctx.fillStyle = 'rgba(158, 149, 134, 0.28)';
    else if (item.kind === 'port') ctx.fillStyle = 'rgba(148, 144, 135, 0.32)';
    else if (item.kind === 'green') ctx.fillStyle = 'rgba(118, 134, 108, 0.30)';
    else ctx.fillStyle = 'rgba(176, 167, 152, 0.18)';
    ctx.fill();
  }

  // 2. Water polygons (canals, docks, bay)
  if (port) drawPortWater(ctx,port,viewBounds,zoom);
  else for (const { item, bbox } of cached.waterPolys) {
    if (!intersects(bbox, viewBounds, 20)) continue;
    tracePoly(ctx, item.points);
    ctx.fillStyle = 'rgba(143, 163, 168, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(104, 122, 128, 0.75)';
    ctx.lineWidth = Math.max(0.45, Math.min(1.4, 0.8 / Math.max(0.5, zoom * 0.4)));
    ctx.stroke();
  }

  // 3. Linear waterways (rivers & canals)
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const { item, bbox } of cached.waterways) {
    if (!intersects(bbox, viewBounds, item.widthM + 10)) continue;
    traceLine(ctx, item.points);
    ctx.strokeStyle = 'rgba(104, 122, 128, 0.65)';
    ctx.lineWidth = item.widthM + 1.4;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(143, 163, 168, 0.74)';
    ctx.lineWidth = item.widthM;
    ctx.stroke();
  }

  // 4. Roads (curb casing + warm light stone deck)
  for (const { item, bbox } of cached.roads) {
    if (!intersects(bbox, viewBounds, item.widthM + 10)) continue;
    traceLine(ctx, item.points);
    ctx.strokeStyle = 'rgba(145, 136, 122, 0.55)';
    ctx.lineWidth = item.widthM + 1.2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(208, 199, 184, 0.72)';
    ctx.lineWidth = item.widthM;
    ctx.stroke();
  }

  // 5. Buildings, circular oil tanks & cement silos
  const showAllBuildings = zoom >= 1.2;
  const strokeBuildings = zoom >= 1.2;
  const outlineW = Math.max(0.25, Math.min(0.8, 0.65 / Math.max(0.8, zoom * 0.5)));

  for (const { item, bbox, isLarge } of cached.buildings) {
    if ((!showAllBuildings && !isLarge) || overhead?.has(item)) continue;
    if (!intersects(bbox, viewBounds, 10)) continue;

    if (item.kind === 'tank' || item.kind === 'silo') {
      const c = item.center;
      const r = item.radiusM ?? 6;
      if (!c) continue;
      // Subtle SE warm shadow
      ctx.fillStyle = 'rgba(48, 42, 34, 0.16)';
      ctx.beginPath();
      ctx.arc(c.x + Math.min(2.0, r * 0.18), c.y + Math.min(2.0, r * 0.18), r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = item.kind === 'tank' ? 'rgba(218, 211, 198, 0.88)' : 'rgba(198, 191, 180, 0.88)';
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(116, 108, 96, 0.72)';
      ctx.lineWidth = outlineW;
      ctx.stroke();

      if (r >= 5 && zoom >= 1.1) {
        ctx.strokeStyle = 'rgba(130, 122, 108, 0.35)';
        ctx.lineWidth = Math.max(0.18, outlineW * 0.7);
        ctx.beginPath();
        ctx.arc(c.x, c.y, r * 0.68, 0, Math.PI * 2);
        ctx.stroke();
      }
      continue;
    }

    const pts = item.points;
    if (!pts || pts.length < 3) continue;
    tracePoly(ctx, pts);
    ctx.fillStyle = 'rgba(209, 200, 186, 0.66)';
    ctx.fill();
    if (strokeBuildings) {
      ctx.strokeStyle = 'rgba(132, 122, 108, 0.50)';
      ctx.lineWidth = outlineW;
      ctx.stroke();
    }
  }

  ctx.restore();
}
