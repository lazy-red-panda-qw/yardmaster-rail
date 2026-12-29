import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CameraBookmark,
  MapBounds,
  SimState,
  Vec2,
  computeAllGeometries,
  getCompiledEdges,
} from '../core';

import { harbourBookmarks } from '../renderer/harbour';
import type { ConflictHighlight } from '../renderer/yardRenderer';

interface MinimapWidgetProps {
  state: SimState;
  viewBounds: MapBounds;
  conflictHighlight?: ConflictHighlight | null;
  onJumpToWorld: (pos: Vec2) => void;
  onSelectBookmark: (bm: CameraBookmark) => void;
}

const MAP_W = 240;
const MAP_H = 122;

export const MinimapWidget: React.FC<MinimapWidgetProps> = ({
  state,
  viewBounds,
  conflictHighlight,
  onJumpToWorld,
  onSelectBookmark,
}) => {
  const proving = state.map.id === 'trackwork_proving_ground';
  const [collapsed, setCollapsed] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef(false);

  const compiled = useMemo(() => getCompiledEdges(state.map), [state.map]);
  const mapBounds = useMemo(() => {
    let minX = state.map.bounds.minX;
    let maxX = state.map.bounds.maxX;
    let minY = state.map.bounds.minY;
    let maxY = state.map.bounds.maxY;
    for (const c of Object.values(compiled)) {
      if (c.bbox.minX < minX) minX = c.bbox.minX;
      if (c.bbox.maxX > maxX) maxX = c.bbox.maxX;
      if (c.bbox.minY < minY) minY = c.bbox.minY;
      if (c.bbox.maxY > maxY) maxY = c.bbox.maxY;
    }
    return { minX, maxX, minY, maxY };
  }, [state.map, compiled]);

  const transform = useMemo(() => {
    const bw = Math.max(40, mapBounds.maxX - mapBounds.minX);
    const bh = Math.max(40, mapBounds.maxY - mapBounds.minY);
    const pad = 8;
    const scale = Math.min((MAP_W - pad * 2) / bw, (MAP_H - pad * 2) / bh);
    const offX = (MAP_W - bw * scale) * 0.5 - mapBounds.minX * scale;
    const offY = (MAP_H - bh * scale) * 0.5 - mapBounds.minY * scale;
    return { scale, offX, offY };
  }, [mapBounds]);

  useEffect(() => {
    if (collapsed || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    if (canvas.width !== MAP_W * dpr || canvas.height !== MAP_H * dpr) {
      canvas.width = MAP_W * dpr;
      canvas.height = MAP_H * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { scale, offX, offY } = transform;
    const tx = (wx: number) => wx * scale + offX;
    const ty = (wy: number) => wy * scale + offY;

    // Background blueprint plate
    ctx.fillStyle = 'rgba(30, 27, 23, 0.90)';
    ctx.fillRect(0, 0, MAP_W, MAP_H);

    // Subtle water context from basemap
    const bm = state.map.basemap;
    if (bm) {
      ctx.fillStyle = 'rgba(116, 144, 152, 0.42)';
      for (const wp of bm.waterPolygons) {
        if (wp.points.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(tx(wp.points[0].x), ty(wp.points[0].y));
        for (let i = 1; i < wp.points.length; i++) {
          ctx.lineTo(tx(wp.points[i].x), ty(wp.points[i].y));
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(116, 144, 152, 0.48)';
      ctx.lineWidth = 1.6;
      for (const ww of bm.waterways) {
        if (ww.points.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(tx(ww.points[0].x), ty(ww.points[0].y));
        for (let i = 1; i < ww.points.length; i++) {
          ctx.lineTo(tx(ww.points[i].x), ty(ww.points[i].y));
        }
        ctx.stroke();
      }
    }

    // Track skeleton
    for (const edge of state.map.edges) {
      const comp = compiled[edge.id];
      if (!comp || comp.samples.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(tx(comp.samples[0].x), ty(comp.samples[0].y));
      for (let i = 1; i < comp.samples.length; i++) {
        ctx.lineTo(tx(comp.samples[i].x), ty(comp.samples[i].y));
      }
      if (edge.trackType === 'mainline') {
        ctx.strokeStyle = 'rgba(225, 212, 189, 0.72)';
        ctx.lineWidth = 1.5;
      } else if (edge.trackType === 'platform') {
        ctx.strokeStyle = 'rgba(217, 155, 60, 0.72)';
        ctx.lineWidth = 1.1;
      } else {
        ctx.strokeStyle = 'rgba(170, 158, 138, 0.48)';
        ctx.lineWidth = 0.85;
      }
      ctx.stroke();
    }

    // Active consists as high-contrast radar dots
    const geos = computeAllGeometries(state);
    const pulse = 0.5 + 0.5 * Math.sin(state.simTimeSec * 5.2);
    for (const c of state.consists) {
      if (c.dispatched) continue;
      const geo = geos[c.id];
      if (!geo || geo.vehiclePoses.length === 0) continue;
      const mid = geo.vehiclePoses[Math.floor(geo.vehiclePoses.length / 2)];
      const px = tx(mid.x);
      const py = ty(mid.y);
      const isExternal = c.controlMode === 'external_ai';
      const isWaiting =
        c.aiState === 'waiting_signal' ||
        c.aiState === 'waiting_switch' ||
        c.aiState === 'waiting_obstacle' ||
        Boolean(c.holdSignal) ||
        c.derailed;

      ctx.fillStyle = isWaiting
        ? pulse > 0.45
          ? '#E35742'
          : '#E0A44E'
        : isExternal
          ? '#65B2AD'
          : '#E6B255';
      ctx.beginPath();
      ctx.arc(px, py, isWaiting ? 3.3 : 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#181512';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // Active transient conflict beacon on radar
    if (conflictHighlight && performance.now() < conflictHighlight.expiresAtMs) {
      const cx = tx(conflictHighlight.worldPos.x);
      const cy = ty(conflictHighlight.worldPos.y);
      ctx.strokeStyle = pulse > 0.45 ? '#E35742' : '#F5C19E';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, 5.5 + pulse * 3.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#E35742';
      ctx.beginPath();
      ctx.arc(cx, cy, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // White camera viewport rectangle
    const rx = tx(viewBounds.minX);
    const ry = ty(viewBounds.minY);
    const rw = Math.max(8, tx(viewBounds.maxX) - rx);
    const rh = Math.max(6, ty(viewBounds.maxY) - ry);
    ctx.strokeStyle = 'rgba(245, 240, 228, 0.90)';
    ctx.lineWidth = 1.25;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.fillStyle = 'rgba(245, 240, 228, 0.08)';
    ctx.fillRect(rx, ry, rw, rh);
  });

  const jumpFromPointer = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const wx = (sx - transform.offX) / transform.scale;
    const wy = (sy - transform.offY) / transform.scale;
    onJumpToWorld({ x: wx, y: wy });
  };

  const bookmarks = useMemo(() => harbourBookmarks(state.map), [state.map]);

  return (
    <div className={`ym-minimap-dock${proving && collapsed ? ' ym-proving-dock' : ''}`}>
      {proving ? (
        <select className="ym-proving-select" aria-label="定位试验位" value=""
          onChange={(event) => {
            const bm = bookmarks.find((b) => b.id === event.target.value);
            if (bm) onSelectBookmark(bm);
          }}>
          <option value="" disabled>定位试验位 · T01–T18</option>
          {bookmarks.map((bm) => <option key={bm.id} value={bm.id}>{bm.label}</option>)}
        </select>
      ) : bookmarks.length > 0 && (
        <div className="ym-bookmark-bar">
          {bookmarks.map((bm) => (
            <button
              key={bm.id}
              type="button"
              className="ym-bookmark-pill"
              onClick={() => onSelectBookmark(bm)}
            >
              {bm.label}
            </button>
          ))}
        </div>
      )}

      {collapsed ? (
        <button
          type="button"
          className="ym-minimap-toggle"
          onClick={() => setCollapsed(false)}
        >
          雷达 ▴
        </button>
      ) : (
        <div className="ym-minimap-box">
          <div className="ym-minimap-head">
            <span>全景态势雷达</span>
            <button
              type="button"
              className="ym-minimap-minbtn"
              onClick={() => setCollapsed(true)}
              title="收起雷达"
            >
              —
            </button>
          </div>
          <canvas
            ref={canvasRef}
            className="ym-minimap-canvas"
            style={{ width: MAP_W, height: MAP_H }}
            onMouseDown={(e) => {
              e.preventDefault();
              draggingRef.current = true;
              jumpFromPointer(e.clientX, e.clientY);
            }}
            onMouseMove={(e) => {
              if (!draggingRef.current) return;
              jumpFromPointer(e.clientX, e.clientY);
            }}
            onMouseUp={() => {
              draggingRef.current = false;
            }}
            onMouseLeave={() => {
              draggingRef.current = false;
            }}
          />
          {bookmarks.some(b=>b.id==='suehiro') && (
            <div className="ym-map-credit">
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
              <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">国土地理院「全国最新写真」を加工</a>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
