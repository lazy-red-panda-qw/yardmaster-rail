import type { ViewportLayer } from './viewportLayer';
import {
  CompiledEdge,
  ConsistGeometrySnapshot,
  MapBounds,
  PlannedRoute,
  SIGNAL_LAMP_HEX,
  SceneryItem,
  SignalDef,
  SignalSystemId,
  SignalVisualDescriptor,
  SimState,
  TrackNode,
  Vec2,
  computeAllSignalAspects,
  activeIndex,
  nodeRoutes,
  routeBadge,
  facilityIndex,
  getContractLiveSummary,
  getSpottingZones,
  getFouledNodeMap,
  getFoulingTopology,
  getInterlockingStageNumber,
  getRouteLockedEdgeIds,
  resolvePortalConnection,
  resolveSignalRole,
  resolveSignalVisual,
  sampleEdge,
} from '../core';
import {
  PALETTE,
  TURNOUT_DETAIL_ZOOM,
  getLodRailWidth,
} from './palette';
import {
  StaticTurnoutGeometry,
  computeSignalWorldAnchor,
  getTrackDetail,
  getYardTrackStaticCache,
} from './switchGeometry';
import { compositeSteel, drawBearers } from './steelLayer';
import { trackDimensions } from './trackStandards';
import { drawLineBoards, drawRoadbed, drawSleepers } from './permanentWay';

export interface SelectionState {
  kind: 'switch' | 'signal' | 'consist' | 'edge' | 'facility' | null;
  id: string | null;
}

export interface HoverState {
  vehicleIndex?: number;
  kind: SelectionState['kind'];
  id: string | null;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function aabbIntersects(a: MapBounds, b: MapBounds, pad = 0): boolean {
  return (
    a.maxX + pad >= b.minX &&
    a.minX - pad <= b.maxX &&
    a.maxY + pad >= b.minY &&
    a.minY - pad <= b.maxY
  );
}

export function drawScenery(
  ctx: CanvasRenderingContext2D,
  items: SceneryItem[] | undefined,
  viewBounds?: MapBounds
): void {
  if (!items) return;
  for (const sc of items) {
    if (viewBounds) {
      const w = sc.w ?? 20;
      const h = sc.h ?? 20;
      const box: MapBounds =
        sc.kind === 'label'
          ? { minX: sc.x - 160, maxX: sc.x + 160, minY: sc.y - 30, maxY: sc.y + 30 }
          : {
              minX: sc.x - Math.max(w, h) * 0.5,
              maxX: sc.x + w + Math.max(w, h) * 0.5,
              minY: sc.y - Math.max(w, h) * 0.5,
              maxY: sc.y + h + Math.max(w, h) * 0.5,
            };
      if (!aabbIntersects(box, viewBounds, 20)) continue;
    }
    ctx.save();
    switch (sc.kind) {
      case 'ballast_pad': {
        drawRoundedRect(ctx, sc.x, sc.y, sc.w ?? 20, sc.h ?? 10, 4);
        ctx.fillStyle = 'rgba(148, 138, 123, 0.42)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(110, 102, 88, 0.3)';
        ctx.lineWidth = 0.35;
        ctx.stroke();
        break;
      }
      case 'concrete_pad':
      case 'container_pad': {
        const w = sc.w ?? 20;
        const h = sc.h ?? 10;
        // Shadow
        ctx.fillStyle = PALETTE.shadowWarm;
        ctx.fillRect(sc.x + 0.5, sc.y + 0.5, w, h);
        // Surface
        ctx.fillStyle = sc.color ?? PALETTE.concrete;
        ctx.fillRect(sc.x, sc.y, w, h);
        ctx.strokeStyle = PALETTE.concreteEdge;
        ctx.lineWidth = 0.3;
        ctx.strokeRect(sc.x, sc.y, w, h);
        // Subtle slab joints
        if (sc.kind === 'container_pad') {
          ctx.strokeStyle = 'rgba(92, 84, 73, 0.25)';
          ctx.lineWidth = 0.2;
          for (let gx = sc.x + 12; gx < sc.x + w; gx += 12) {
            ctx.beginPath();
            ctx.moveTo(gx, sc.y);
            ctx.lineTo(gx, sc.y + h);
            ctx.stroke();
          }
          // Stacked weathered containers as visual dressing
          const boxes = [
            { x: sc.x + 8, y: sc.y + 2, w: 12, h: 2.6, c: PALETTE.steelBlue },
            { x: sc.x + 22, y: sc.y + 2, w: 12, h: 2.6, c: PALETTE.rustRed },
            { x: sc.x + 44, y: sc.y + 5.5, w: 12, h: 2.6, c: PALETTE.ochreYellow },
            { x: sc.x + 58, y: sc.y + 5.5, w: 12, h: 2.6, c: PALETTE.fadedOlive },
          ];
          for (const b of boxes) {
            if (b.x + b.w < sc.x + w - 2) {
              ctx.fillStyle = PALETTE.shadowWarm;
              ctx.fillRect(b.x + 0.5, b.y + 0.5, b.w, b.h);
              ctx.fillStyle = b.c;
              ctx.fillRect(b.x, b.y, b.w, b.h);
              ctx.strokeStyle = 'rgba(40,35,30,0.45)';
              ctx.lineWidth = 0.16;
              ctx.strokeRect(b.x, b.y, b.w, b.h);
            }
          }
        }
        if (sc.text) {
          ctx.fillStyle = PALETTE.inkMuted;
          ctx.font = '600 2.6px "Inter", "Noto Sans SC", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(sc.text, sc.x + w * 0.5, sc.y + h - 2);
        }
        break;
      }
      case 'platform': {
        const w = sc.w ?? 60;
        const h = sc.h ?? 4;
        ctx.fillStyle = PALETTE.shadowWarm;
        ctx.fillRect(sc.x + 0.6, sc.y + 0.6, w, h);
        ctx.fillStyle = PALETTE.platformDeck;
        ctx.fillRect(sc.x, sc.y, w, h);
        ctx.strokeStyle = PALETTE.concreteEdge;
        ctx.lineWidth = 0.28;
        ctx.strokeRect(sc.x, sc.y, w, h);
        // Safety yellow edge stripe facing track
        ctx.fillStyle = 'rgba(196, 147, 71, 0.72)';
        ctx.fillRect(sc.x, sc.y + h - 0.55, w, 0.4);
        if (sc.text) {
          ctx.fillStyle = PALETTE.inkDark;
          ctx.font = '600 2.4px "Inter", "Noto Sans SC", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(sc.text, sc.x + w * 0.5, sc.y + h * 0.45);
        }
        break;
      }
      case 'warehouse':
      case 'signal_box': {
        const w = sc.w ?? 20;
        const h = sc.h ?? 8;
        // Angled warm drop shadow
        ctx.fillStyle = PALETTE.shadowWarm;
        ctx.fillRect(sc.x + 1.1, sc.y + 1.1, w, h);
        // Roof body
        ctx.fillStyle = sc.kind === 'signal_box' ? PALETTE.roofWarm : PALETTE.roofSlate;
        ctx.fillRect(sc.x, sc.y, w, h);
        // Roof ridge line
        ctx.strokeStyle = 'rgba(235, 226, 210, 0.22)';
        ctx.lineWidth = 0.35;
        ctx.beginPath();
        ctx.moveTo(sc.x, sc.y + h * 0.5);
        ctx.lineTo(sc.x + w, sc.y + h * 0.5);
        ctx.stroke();
        ctx.strokeStyle = PALETTE.inkDark;
        ctx.lineWidth = 0.28;
        ctx.strokeRect(sc.x, sc.y, w, h);
        if (sc.text) {
          ctx.fillStyle = '#EFE8DC';
          ctx.font = `600 ${sc.kind === 'signal_box' ? 2.4 : 2.2}px "Inter", "Noto Sans SC", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(sc.text, sc.x + w * 0.5, sc.y + h * 0.5);
        }
        break;
      }
      case 'coal_pile': {
        const w = sc.w ?? 24;
        const h = sc.h ?? 4;
        ctx.fillStyle = PALETTE.coalPile;
        ctx.beginPath();
        ctx.ellipse(sc.x + w * 0.5, sc.y + h * 0.5, w * 0.5, h * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = PALETTE.coalHighlight;
        ctx.beginPath();
        ctx.ellipse(sc.x + w * 0.42, sc.y + h * 0.38, w * 0.3, h * 0.28, -0.1, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'foliage': {
        const r = (sc.w ?? 12) * 0.5;
        ctx.fillStyle = PALETTE.shadowWarm;
        ctx.beginPath();
        ctx.arc(sc.x + r + 0.9, sc.y + r + 0.9, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#737964';
        ctx.beginPath();
        ctx.arc(sc.x + r, sc.y + r, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#858C75';
        ctx.beginPath();
        ctx.arc(sc.x + r - r * 0.22, sc.y + r - r * 0.22, r * 0.58, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'water': {
        const w = sc.w ?? 60;
        const h = sc.h ?? 18;
        ctx.translate(sc.x + w * 0.5, sc.y + h * 0.5);
        if (sc.angle) ctx.rotate(sc.angle);
        ctx.fillStyle = sc.color ?? 'rgba(122, 146, 154, 0.58)';
        ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
        ctx.strokeStyle = 'rgba(92, 108, 114, 0.65)';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(-w * 0.5, -h * 0.5);
        ctx.lineTo(w * 0.5, -h * 0.5);
        ctx.moveTo(-w * 0.5, h * 0.5);
        ctx.lineTo(w * 0.5, h * 0.5);
        ctx.stroke();
        // Subtle water ripple lines
        ctx.strokeStyle = 'rgba(220, 232, 235, 0.28)';
        ctx.lineWidth = 0.3;
        for (let ry = -h * 0.3; ry <= h * 0.32; ry += Math.max(4, h * 0.24)) {
          ctx.beginPath();
          ctx.moveTo(-w * 0.42, ry);
          ctx.lineTo(w * 0.42, ry);
          ctx.stroke();
        }
        break;
      }
      case 'bridge_deck': {
        const w = sc.w ?? 40;
        const h = sc.h ?? 6;
        ctx.translate(sc.x, sc.y);
        if (sc.angle) ctx.rotate(sc.angle);
        ctx.fillStyle = 'rgba(72, 66, 58, 0.32)';
        ctx.fillRect(-w * 0.5 + 0.8, -h * 0.5 + 0.8, w, h);
        ctx.fillStyle = sc.color ?? '#8F877B';
        ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
        // Steel truss side girders
        ctx.strokeStyle = '#534F4A';
        ctx.lineWidth = 0.55;
        ctx.strokeRect(-w * 0.5, -h * 0.5, w, h);
        ctx.strokeStyle = 'rgba(55, 50, 45, 0.4)';
        ctx.lineWidth = 0.25;
        for (let tx = -w * 0.45; tx <= w * 0.45; tx += 4.5) {
          ctx.beginPath();
          ctx.moveTo(tx, -h * 0.5);
          ctx.lineTo(tx, h * 0.5);
          ctx.stroke();
        }
        if (sc.text) {
          ctx.fillStyle = PALETTE.inkDark;
          ctx.font = `700 ${sc.fontSize ?? 3.6}px "Inter", "Noto Sans SC", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(sc.text, 0, h * 0.5 + 4.8);
        }
        break;
      }
      case 'tank': {
        const r = (sc.w ?? 14) * 0.5;
        ctx.fillStyle = PALETTE.shadowWarm;
        ctx.beginPath();
        ctx.arc(sc.x + 1.2, sc.y + 1.2, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = sc.color ?? '#D2CBC0';
        ctx.beginPath();
        ctx.arc(sc.x, sc.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#6E665C';
        ctx.lineWidth = 0.35;
        ctx.stroke();
        // Inner tank crown ring
        ctx.strokeStyle = 'rgba(92, 84, 73, 0.35)';
        ctx.lineWidth = 0.22;
        ctx.beginPath();
        ctx.arc(sc.x, sc.y, r * 0.72, 0, Math.PI * 2);
        ctx.stroke();
        if (sc.text) {
          ctx.fillStyle = PALETTE.inkMuted;
          ctx.font = `700 ${sc.fontSize ?? 2.6}px "Inter", "Noto Sans SC", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(sc.text, sc.x, sc.y);
        }
        break;
      }
      case 'label': {
        ctx.fillStyle = sc.color ?? 'rgba(47, 43, 38, 0.58)';
        ctx.font = `700 ${sc.fontSize ?? 5}px "Inter", "Noto Sans SC", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(sc.text ?? '', sc.x, sc.y);
        break;
      }
    }
    ctx.restore();
  }
}

export function drawBallast(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  zoom: number,
  viewBounds?: MapBounds
): void {
  drawRoadbed(ctx, state.map, compiled, zoom, viewBounds);
}

/** Dynamic markings and sleepers above the static ballast, below the rails. */
export function drawTrackSubstructure(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  occupiedEdges: Set<string>,
  selection: SelectionState,
  hover: HoverState,
  zoom: number,
  viewBounds?: MapBounds
): void {
  const showDetailTies = zoom >= 2.2;

  for (const edge of state.map.edges) {
    const selected = selection.kind === 'edge' && selection.id === edge.id;
    const highlighted = selected || (hover.kind === 'edge' && hover.id === edge.id);
    const occupied = state.interlockingMode !== 'stage0_manual' && occupiedEdges.has(edge.id);
    if (!highlighted && !occupied) continue;
    const comp = compiled[edge.id];
    if (viewBounds && !aabbIntersects(comp.bbox, viewBounds, 10)) continue;
    const pts = comp.samples;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    if (highlighted) {
      ctx.strokeStyle = selected ? 'rgba(242, 231, 206, 0.45)' : 'rgba(242, 231, 206, 0.25)';
      ctx.lineWidth = 5.2;
      ctx.stroke();
    }
    if (occupied) {
      ctx.strokeStyle = PALETTE.occupiedCoral;
      ctx.lineWidth = 4.6;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Pass 1.5: Stage 2 Microcomputer Interlocking white light band along STILL-LOCKED sections only
  if (state.lockedRoutes && state.lockedRoutes.length > 0) {
    ctx.save();
    ctx.strokeStyle = 'rgba(242, 238, 226, 0.44)';
    ctx.lineWidth = 2.0;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const r of state.lockedRoutes) {
      const activeIds = getRouteLockedEdgeIds(r);
      for (const eid of activeIds) {
        const comp = compiled[eid];
        if (!comp) continue;
        if (viewBounds && !aabbIntersects(comp.bbox, viewBounds, 8)) continue;
        const pts = comp.samples;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  const detail = zoom >= TURNOUT_DETAIL_ZOOM ? getTrackDetail(state.map, compiled) : undefined;
  const legacy = showDetailTies && !detail ? getYardTrackStaticCache(state.map, compiled) : undefined;

  // Pass 2: Ordinary short sleepers (skipping all turnout exclusion zones) + unified turnout timbers
  if (showDetailTies) {
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.strokeStyle = PALETTE.tieWood;
    ctx.lineWidth = 0.26;
    const exclusions = detail?.exclusions ?? legacy!.sleeperExclusions;
    for (const edge of state.map.edges) {
      const comp = compiled[edge.id];
      if (viewBounds && !aabbIntersects(comp.bbox, viewBounds, 6)) continue;
      drawSleepers(ctx, state.map, comp, exclusions, zoom, viewBounds);
    }

    if (detail) {
      drawBearers(ctx, detail, viewBounds);
    } else if (legacy) {
      ctx.strokeStyle = PALETTE.bearer;
      ctx.lineWidth = 0.29;
      ctx.beginPath();
      for (const st of Object.values(legacy.turnouts)) {
        if (viewBounds && !aabbIntersects(st.bbox, viewBounds, 4)) continue;
        for (const sl of st.timbering.timbers) {
          ctx.moveTo(sl.a.x, sl.a.y);
          ctx.lineTo(sl.b.x, sl.b.y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * Track Steelwork & Operational Labels (Pass 3..5): smooth-LOD steel rails (with cutouts),
 * buffer stops, portals and platform work limits.
 * Rendered strictly ABOVE planned route ribbons.
 */
export function drawTrackSteelwork(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  zoom: number,
  viewBounds?: MapBounds,
  focusedEdge?: string | null,
  distantRails?: ViewportLayer
): void {
  if (zoom >= TURNOUT_DETAIL_ZOOM) {
    compositeSteel(ctx, state, compiled, viewBounds);
  } else {
    const paint = (ctx: CanvasRenderingContext2D) => {
      const dims = trackDimensions(state.map);
      const halfSpacing = (dims.gauge + dims.railHead) / 2;
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = PALETTE.railSteel;
      ctx.lineWidth = getLodRailWidth(zoom);
      ctx.beginPath();
      for (const comp of Object.values(compiled)) {
        if (viewBounds && !aabbIntersects(comp.bbox, viewBounds, 6)) continue;
        for (const side of [-halfSpacing, halfSpacing]) {
          for (let i = 0; i < comp.samples.length; i++) {
            const p = comp.samples[i];
            const x = p.x - Math.sin(p.angle) * side;
            const y = p.y + Math.cos(p.angle) * side;
            if (i) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          }
        }
      }
      ctx.stroke();
      ctx.restore();
    };
    if (distantRails) distantRails.paint(ctx, compiled, String(zoom), paint);
    else paint(ctx);
  }

  // Pass 4: Buffer stops & Portal markers
  for (const node of state.map.nodes) {
    if (viewBounds && (node.pos.x < viewBounds.minX - 32 || node.pos.x > viewBounds.maxX + 32 ||
        node.pos.y < viewBounds.minY - 32 || node.pos.y > viewBounds.maxY + 32)) continue;
    if (node.kind === 'buffer') {
      drawBufferStop(ctx, node, state, compiled);
    } else if (node.kind === 'portal') {
      drawPortalMarker(ctx, node);
    }
  }

  // Only the surveyed working interval gets a platform-side alignment mark.
  for (const zone of getSpottingZones(state.map).values()) {
    const comp = compiled[zone.edgeId];
    const highlight = focusedEdge === zone.edgeId;
    if (zoom < 1.6 && !highlight || viewBounds && !aabbIntersects(comp.bbox, viewBounds, 12)) continue;
    ctx.save();
    const lo = zone.spotMinS, hi = zone.spotMaxS;
    const side = comp.edge.code.endsWith('2') ? -1 : 1;
    const point = (s: number, offset = 2.4) => {
      const p = sampleEdge(comp, s);
      return { x: p.x - Math.sin(p.angle) * offset * side, y: p.y + Math.cos(p.angle) * offset * side };
    };
    ctx.strokeStyle = highlight ? '#ffcc7e' : '#765731';
    ctx.lineWidth = Math.max(0.11, (highlight ? 2.8 : 1.4) / zoom);
    ctx.beginPath();
    const a = point(lo);
    ctx.moveTo(a.x, a.y);
    for (let d = lo + 3; d < hi; d += 3) {
      const p = point(d);
      ctx.lineTo(p.x, p.y);
    }
    const b = point(hi);
    ctx.lineTo(b.x, b.y);
    for (let i = 0; i <= zone.parallelCars; i++) {
      const s = lo + (hi - lo) * i / zone.parallelCars;
      const start = point(s, 1.7), end = point(s, i && i !== zone.parallelCars ? 2.65 : 3.35);
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
    }
    ctx.stroke();
    ctx.restore();
  }
  // Skates and gradients are physical markers at their track positions.
  for (const [edgeId, distance] of Object.entries(state.skates ?? {})) {
    const p = sampleEdge(compiled[edgeId], distance);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(1 / zoom, 1 / zoom);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 14);
    ctx.lineTo(12, 14);
    ctx.lineTo(0, 5);
    ctx.fillStyle = '#d3a055';
    ctx.strokeStyle = '#544231';
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  drawLineBoards(ctx,state.map,compiled,zoom,viewBounds);
  // Small downhill arrow, centred on the graded portion of an approach.
  if (zoom >= 2.5 && zoom < 12) for (const edge of state.map.edges) {
    if (!edge.gradePermille) continue;
    const comp = compiled[edge.id];
    if (viewBounds && !aabbIntersects(comp.bbox, viewBounds, 12)) continue;
    const p = sampleEdge(comp, ((edge.gradeStartS ?? 0) + (edge.gradeEndS ?? comp.length)) / 2);
    const flip = Math.cos(p.angle) < 0;
    const left = (edge.gradePermille > 0) !== flip;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle + (flip ? Math.PI : 0));
    ctx.translate(0, 4.2);
    ctx.scale(1 / zoom, 1 / zoom);
    ctx.fillStyle = '#604732';
    ctx.font = '600 11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText((left ? '← ' : '') + Math.abs(edge.gradePermille) + '‰' + (left ? '' : ' →'), 0, 6);
    ctx.restore();
  }
}

export function drawTracks(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  occupiedEdges: Set<string>,
  selection: SelectionState,
  hover: HoverState,
  zoom: number
): void {
  drawBallast(ctx, state, compiled, zoom);
  drawTrackSubstructure(ctx, state, compiled, occupiedEdges, selection, hover, zoom);
  drawTrackSteelwork(ctx, state, compiled, zoom);
}

function drawBufferStop(
  ctx: CanvasRenderingContext2D,
  node: TrackNode,
  state: SimState,
  compiled: Record<string, CompiledEdge>
): void {
  const edge = state.map.edges.find(
    (e) => e.fromNodeId === node.id || e.toNodeId === node.id
  );
  if (!edge) return;
  const stop = facilityIndex(state.map).stops.get(node.id);
  const comp = compiled[edge.id];
  const from = edge.fromNodeId === node.id;
  const p = sampleEdge(comp, from ? stop?.setbackM ?? 0 : comp.length - (stop?.setbackM ?? 0));
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.angle + (from ? Math.PI : 0));
  const px = Math.hypot(ctx.getTransform().a, ctx.getTransform().b);
  const scale = Math.max(1, 2.2 / px);
  ctx.scale(scale, scale);
  if (stop?.type === 'friction_hydraulic') {
    ctx.fillStyle = '#674736';
    for (const y of [-0.8, 0.8]) ctx.fillRect(0, y - 0.24, 3.6, 0.48);
    ctx.fillStyle = '#cd9b52';
    ctx.fillRect(3.1, -1.2, 0.6, 2.4);
  }
  ctx.fillStyle = PALETTE.bufferFrame;
  ctx.fillRect(-0.9, -1.5, 1.8, 3.0);
  ctx.fillStyle = PALETTE.bufferRed;
  ctx.fillRect(-0.4, -1.35, 0.8, 2.7);
  ctx.fillStyle = '#fbdfad';
  ctx.fillRect(-0.44, -0.34, 0.88, 0.68);
  ctx.restore();
}

function drawPortalMarker(
  ctx: CanvasRenderingContext2D,
  node: TrackNode
): void {
  const isWest = node.portalConfig?.direction === 'west';
  ctx.save();
  ctx.translate(node.pos.x, node.pos.y);
  ctx.fillStyle = 'rgba(60, 52, 43, 0.85)';
  const label = node.portalConfig?.label ?? node.name ?? node.id;
  ctx.font = '700 2.9px "Inter", "Noto Sans SC", sans-serif';
  const tw = ctx.measureText(label).width + 5;
  const xOff = isWest ? 2 : -tw - 2;
  drawRoundedRect(ctx, xOff, -7.8, tw, 4.8, 1.2);
  ctx.fill();
  ctx.strokeStyle = PALETTE.routeAmber;
  ctx.lineWidth = 0.25;
  ctx.stroke();
  ctx.fillStyle = PALETTE.labelText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, xOff + tw * 0.5, -5.3);

  // Direction chevron on track
  ctx.strokeStyle = PALETTE.routeAmber;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  if (isWest) {
    ctx.moveTo(2, -1.8);
    ctx.lineTo(-1, 0);
    ctx.lineTo(2, 1.8);
  } else {
    ctx.moveTo(-2, -1.8);
    ctx.lineTo(1, 0);
    ctx.lineTo(-2, 1.8);
  }
  ctx.stroke();
  ctx.restore();
}

export interface PlannedRouteRenderOptions {
  viewBounds?: MapBounds;
  variant?: 'player' | 'external';
  zoom?: number;
  emphasized?: boolean;
  waiting?: boolean;
}

function sampleTrimmedStepPoints(
  comp: CompiledEdge,
  dir: 1 | -1,
  stopS?: number
): Vec2[] {
  const sEnd =
    stopS === undefined
      ? dir === 1
        ? comp.length
        : 0
      : Math.max(0, Math.min(comp.length, stopS));
  const pts: Vec2[] = [];
  if (dir === 1) {
    for (let i = 0; i < comp.samples.length; i++) {
      const sp = comp.samples[i];
      if (sp.s >= sEnd - 1e-4) break;
      pts.push({ x: sp.x, y: sp.y });
    }
    const last = sampleEdge(comp, sEnd);
    pts.push({ x: last.x, y: last.y });
  } else {
    for (let i = comp.samples.length - 1; i >= 0; i--) {
      const sp = comp.samples[i];
      if (sp.s <= sEnd + 1e-4) break;
      pts.push({ x: sp.x, y: sp.y });
    }
    const last = sampleEdge(comp, sEnd);
    pts.push({ x: last.x, y: last.y });
  }
  return pts;
}

function drawFlowChevronsOnEdge(
  ctx: CanvasRenderingContext2D,
  comp: CompiledEdge,
  dir: 1 | -1,
  maxS: number,
  spacing: number,
  phase: number,
  halfSize: number,
  lineWidth: number,
  color: string,
  alpha: number
): void {
  const span = dir === 1 ? Math.max(0, maxS) : Math.max(0, comp.length - maxS);
  if (span < 1.2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const startOffset = Math.max(0.8, phase);
  for (let d = startOffset; d < span - 0.8; d += spacing) {
    const s = dir === 1 ? d : comp.length - d;
    const p = sampleEdge(comp, s);
    const travelAngle = dir === 1 ? p.angle : p.angle + Math.PI;
    const cos = Math.cos(travelAngle);
    const sin = Math.sin(travelAngle);
    const tipX = p.x + cos * halfSize * 0.65;
    const tipY = p.y + sin * halfSize * 0.65;
    const backX = p.x - cos * halfSize * 0.55;
    const backY = p.y - sin * halfSize * 0.55;
    const wingX = -sin * halfSize * 0.72;
    const wingY = cos * halfSize * 0.72;
    ctx.moveTo(backX + wingX, backY + wingY);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(backX - wingX, backY - wingY);
  }
  ctx.stroke();
  ctx.restore();
}

export function drawPlannedRoute(
  ctx: CanvasRenderingContext2D,
  route: PlannedRoute | null,
  compiled: Record<string, CompiledEdge>,
  simTimeSec: number,
  options?: PlannedRouteRenderOptions
): void {
  if (!route) return;
  const variant = options?.variant ?? 'player';
  const zoom = Math.max(0.5, options?.zoom ?? 4.0);
  const emphasized = Boolean(options?.emphasized);
  const waiting = Boolean(options?.waiting);

  const pulse = waiting ? 0.5 + 0.5 * Math.sin(simTimeSec * 4.2) : 0;
  const bandW = Math.max(0.62, Math.min(1.12, 2.4 / zoom));
  const guideW = Math.max(0.08, Math.min(0.22, 1.2 / zoom));
  const spacing = Math.max(4.5, Math.min(18, 28 / zoom));
  const flowSpeed = Math.max(3.0, Math.min(9.0, 14 / zoom));
  const chevSize = Math.max(0.22, Math.min(0.54, 3.6 / zoom));
  const chevLineW = Math.max(0.07, Math.min(0.20, 1.35 / zoom));
  const pinR = Math.max(0.42, Math.min(1.35, 6.2 / zoom));
  const pinLineW = Math.max(0.09, Math.min(0.28, 1.5 / zoom));

  ctx.save();
  for (let li = route.currentLegIndex; li < route.legs.length; li++) {
    const leg = route.legs[li];
    const isActiveLeg = li === route.currentLegIndex;
    const isFinalLeg = li === route.legs.length - 1;

    const color =
      variant === 'external'
        ? waiting || emphasized
          ? PALETTE.routeExternalBright
          : PALETTE.routeExternal
        : leg.isSwitchbackLeg
          ? PALETTE.routeReverse
          : PALETTE.routeAmber;

    const bandAlpha = !isActiveLeg
      ? 0.12
      : variant === 'external'
        ? waiting
          ? 0.24 + 0.14 * pulse
          : emphasized
            ? 0.30
            : 0.22
        : 0.24;

    const guideAlpha = !isActiveLeg
      ? 0.32
      : variant === 'external' && (waiting || emphasized)
        ? 0.72 + (waiting ? 0.16 * pulse : 0.12)
        : 0.68;

    const chevAlpha = !isActiveLeg
      ? 0.42
      : variant === 'external' && (waiting || emphasized)
        ? 0.85 + (waiting ? 0.15 * pulse : 0.08)
        : 0.86;

    const phase =
      (simTimeSec * (isActiveLeg ? flowSpeed : flowSpeed * 0.5)) % spacing;

    for (let si = 0; si < leg.steps.length; si++) {
      const st = leg.steps[si];
      const comp = compiled[st.edgeId];
      if (!comp || (options?.viewBounds && !aabbIntersects(comp.bbox, options.viewBounds, 6))) continue;
      const isStopStep = si === leg.steps.length - 1 && st.edgeId === leg.stopEdgeId;
      const pts = sampleTrimmedStepPoints(
        comp,
        st.dir,
        isStopStep ? leg.stopS : undefined
      );
      if (pts.length < 2) continue;

      // Sub-layer 1: Inner-gauge translucent solid band (flat butt caps, strictly inside rails)
      ctx.save();
      ctx.globalAlpha = bandAlpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = bandW;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();

      // Sub-layer 2: Slim centerline guide line
      ctx.globalAlpha = guideAlpha;
      ctx.lineWidth = guideW;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.restore();

      // Sub-layer 3: Animated micro direction chevrons (›)
      const maxS = isStopStep
        ? leg.stopS
        : st.dir === 1
          ? comp.length
          : 0;
      drawFlowChevronsOnEdge(
        ctx,
        comp,
        st.dir,
        maxS,
        spacing,
        phase,
        chevSize,
        chevLineW,
        color,
        chevAlpha
      );
    }

    // Sub-layer 4: Minimalist geometric switchback diamond / final double-ring target pin
    const stopComp = compiled[leg.stopEdgeId];
    if (stopComp) {
      const p = sampleEdge(stopComp, leg.stopS);
      ctx.save();
      ctx.globalAlpha = isActiveLeg ? 0.94 : 0.65;
      if (!isFinalLeg) {
        // Hollow rotated diamond (switchback reversal point)
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - pinR);
        ctx.lineTo(p.x + pinR, p.y);
        ctx.lineTo(p.x, p.y + pinR);
        ctx.lineTo(p.x - pinR, p.y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(34, 30, 26, 0.72)';
        ctx.fill();
        ctx.strokeStyle = PALETTE.routeReverse;
        ctx.lineWidth = pinLineW;
        ctx.stroke();

        ctx.fillStyle = PALETTE.routeReverse;
        ctx.beginPath();
        ctx.arc(p.x, p.y, pinR * 0.24, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Double concentric target ring (final stop)
        ctx.beginPath();
        ctx.arc(p.x, p.y, pinR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(34, 30, 26, 0.70)';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = pinLineW;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(p.x, p.y, pinR * 0.46, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = pinLineW * 0.85;
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  ctx.restore();
}

/**
 * Compact destination badges anchored at the end of active external mainline AI routes.
 */
export function drawExternalRouteBadges(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  selection: SelectionState,
  zoom: number,
  reserve: (x:number,y:number,width:number,height:number) => void
): void {
  const safeZoom = Math.max(0.5, zoom);
  const fontSize = 11 / safeZoom;
  const yOff = Math.max(3.2, 13 / safeZoom);
  const padX = fontSize * 0.55;
  const boxH = fontSize * 1.48;
  const radius = boxH * 0.28;

  ctx.save();
  ctx.font = `700 ${fontSize}px "Inter", "Noto Sans SC", "JetBrains Mono", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const c of state.consists) {
    if (c.dispatched || c.controlMode !== 'external_ai') continue;
    const mission = c.externalMission;
    const route = c.activeRoute;
    if (!mission || !route) continue;
    const lastLeg = route.legs[route.legs.length - 1];
    if (!lastLeg) continue;
    const stopComp = compiled[lastLeg.stopEdgeId];
    if (!stopComp) continue;
    const p = sampleEdge(stopComp, lastLeg.stopS);

    const exitLabel =
      resolvePortalConnection(state.map, mission.exitPortalNodeId)?.label ??
      mission.exitPortalNodeId;
    let label = `出站 → ${exitLabel}`;
    if (mission.kind === 'through_pass') {
      label = `直通 → ${exitLabel}`;
    } else if (mission.phase !== 'departing') {
      if (mission.kind === 'inbound_dropoff') {
        const edgeObj = state.map.edges.find(
          (e) => e.id === (mission.targetYardEdgeId ?? lastLeg.stopEdgeId)
        );
        label = `甩车 → ${edgeObj?.code ?? 'Y2'}`;
      } else if (mission.kind === 'outbound_pickup') {
        const contract = mission.contractId
          ? state.contracts.find((k) => k.id === mission.contractId)
          : undefined;
        label = contract ? `提货 ${contract.code}` : '提货';
      }
    }

    const isHighlighted =
      (selection.kind === 'consist' && selection.id === c.id) ||
      c.aiState === 'waiting_signal' ||
      c.aiState === 'waiting_switch';

    const tw = ctx.measureText(label).width + padX * 2;
    const bx = p.x - tw * 0.5;
    const by = p.y - yOff - boxH * 0.5;
    reserve(bx,by,tw,boxH);

    ctx.fillStyle = 'rgba(34, 31, 27, 0.86)';
    drawRoundedRect(ctx, bx, by, tw, boxH, radius);
    ctx.fill();
    ctx.strokeStyle = isHighlighted ? PALETTE.routeExternalBright : PALETTE.routeExternal;
    ctx.lineWidth = Math.max(0.12, Math.min(0.32, 1.15 / safeZoom));
    ctx.stroke();

    ctx.fillStyle = '#E8F0EE';
    ctx.fillText(label, p.x, by + boxH * 0.52);
  }
  ctx.restore();
}

function strokePolyline(
  ctx: CanvasRenderingContext2D,
  pts: Vec2[],
  color?: string,
  width?: number
): void {
  if (pts.length < 2) return;
  if (color) ctx.strokeStyle = color;
  if (width !== undefined) ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}

export function drawSwitches(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  occupiedNodes: Set<string>,
  selection: SelectionState,
  hover: HoverState,
  zoom: number,
  viewBounds?: MapBounds
) {
  const staticCache = getYardTrackStaticCache(state.map, compiled);

  for (const node of state.map.nodes) {
    if (node.kind !== 'switch') continue;
    const sw = state.switches[node.id];
    const staticGeo = staticCache.turnouts[node.id];
    if (!sw) continue;
    if (!staticGeo) {
      if (zoom >= TURNOUT_DETAIL_ZOOM) continue;
      const { x, y } = node.pos;
      if (viewBounds && (x < viewBounds.minX || x > viewBounds.maxX || y < viewBounds.minY || y > viewBounds.maxY)) continue;
      ctx.save();
      ctx.fillStyle = sw.moving ? PALETTE.switchMoving : '#433c31';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.5, 5 / zoom), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#f3d290';
      ctx.lineWidth = 1.5 / zoom;
      ctx.stroke();
      ctx.restore();
      continue;
    }
    if (viewBounds && !aabbIntersects(staticGeo.bbox, viewBounds, 8)) continue;
    const guide = sw.position === 'straight' ? staticGeo.guideLineStraight : staticGeo.guideLineDiverging;

    const isSelected = selection.kind === 'switch' && selection.id === node.id;
    const isHovered = hover.kind === 'switch' && hover.id === node.id;
    const isOccupied = occupiedNodes.has(node.id);
    const accent = sw.moving
      ? PALETTE.switchMoving
      : sw.position === 'straight'
        ? PALETTE.switchStraight
        : PALETTE.switchDiverging;

    const targetBlade = sw.targetPosition === 'straight' ? 0 : 1;
    const curBlade = typeof sw.bladePos === 'number' ? sw.bladePos : (sw.position === 'straight' ? 0 : 1);
    const travelProgress = Math.max(0, Math.min(1, 1 - Math.abs(targetBlade - curBlade)));

    drawTurnoutMechanics(
      ctx,
      staticGeo,
      curBlade,
      guide,
      sw.moving,
      travelProgress,
      accent,
      isSelected,
      isHovered,
      isOccupied && state.interlockingMode !== 'stage0_manual',
      Boolean(state.upgrades?.electricSwitches),
      zoom
    );
  }
  const badges = drawPortGuides(ctx, state, compiled, selection, hover, zoom, viewBounds);
  drawTrackFacilities(ctx, state, compiled, selection, hover, zoom, viewBounds);
  return badges;
}

function drawPortGuides(
  ctx: CanvasRenderingContext2D, state: SimState, compiled: Record<string, CompiledEdge>,
  selection: SelectionState, hover: HoverState, zoom: number, view?: MapBounds
) {
  const badges: { x:number; y:number; w:number }[] = [];
  const proving = state.map.id === 'trackwork_proving_ground';
  for (const node of state.map.nodes) {
    const sw = state.switches[node.id];
    if (!sw || node.kind !== 'switch') continue;
    const { x, y } = node.pos;
    if (view && (x < view.minX - 24 || x > view.maxX + 24 || y < view.minY - 24 || y > view.maxY + 24)) continue;
    const focus = (selection.kind === 'switch' && selection.id === node.id) ||
      (hover.kind === 'switch' && hover.id === node.id);
    const routes = nodeRoutes(node);
    const active = routes[activeIndex(sw)];
    if (!active) continue;
    if (!focus && !sw.moving && node.switchConfig && zoom < 9 && !proving) continue;
    ctx.save();
    if (!sw.moving && (focus || (!node.switchConfig && zoom < TURNOUT_DETAIL_ZOOM))) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      const curvedGuide = zoom >= TURNOUT_DETAIL_ZOOM
        ? getTrackDetail(state.map, compiled).guides[node.id]?.[active.index] : undefined;
      if (curvedGuide) {
        ctx.moveTo(curvedGuide[0].x, curvedGuide[0].y);
        for (const p of curvedGuide) ctx.lineTo(p.x, p.y);
      } else for (const id of active.edgePair) {
        const c = compiled[id];
        const reach = Math.min(c.length, focus ? 42 : 23);
        ctx.moveTo(x, y);
        for (let i = 1; i <= 16; i++) {
          const d = reach * i / 16;
          const p = sampleEdge(c, c.edge.fromNodeId === node.id ? d : c.length - d);
          ctx.lineTo(p.x, p.y);
        }
      }
      ctx.strokeStyle = focus ? 'rgba(247,178,73,.46)' : 'rgba(91,66,33,.45)';
      ctx.lineWidth = zoom >= TURNOUT_DETAIL_ZOOM ? 7 / zoom : Math.max(1.6, 7 / zoom);
      ctx.stroke();
      ctx.strokeStyle = focus ? '#ffca65' : '#efb558';
      ctx.lineWidth = zoom >= TURNOUT_DETAIL_ZOOM ? 2.2 / zoom : Math.max(0.29, 2.2 / zoom);
      ctx.stroke();
    }
    if (focus || sw.moving || zoom >= 9 || (!node.switchConfig && zoom > 0.75) || proving) {
      const label = (node.name ? node.name + ' · ' : '') + routeBadge(node, sw);
      const badgeY = y + (zoom >= TURNOUT_DETAIL_ZOOM ? 1.55 : 0);
      ctx.translate(x, badgeY);
      ctx.scale(1 / zoom, 1 / zoom);
      ctx.font = '600 11px "JetBrains Mono", monospace';
      const w = Math.ceil(ctx.measureText(label).width) + 12;
      badges.push({x,y:badgeY,w});
      ctx.fillStyle = focus ? '#513717' : 'rgba(42,36,28,.90)';
      drawRoundedRect(ctx, -w / 2, 11, w, 17, 3);
      ctx.fill();
      ctx.strokeStyle = sw.moving ? '#bc553b' : '#c79b58';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#ffdda0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, 20);
    }
    ctx.restore();
  }
  return badges;
}

function drawTrackFacilities(
  ctx: CanvasRenderingContext2D, state: SimState, compiled: Record<string, CompiledEdge>,
  selection: SelectionState, hover: HoverState, zoom: number, view?: MapBounds
): void {
  for (const f of state.map.facilities ?? []) {
    if (f.kind === 'buffer_stop') continue;
    const p = sampleEdge(compiled[f.edgeId], f.s);
    const pad = Math.max(5, 24 / zoom);
    if (view && (p.x < view.minX - pad || p.x > view.maxX + pad ||
        p.y < view.minY - pad || p.y > view.maxY + pad)) continue;
    const focus = hover.id === f.id || selection.id === f.id;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle + (f.direction < 0 ? Math.PI : 0));
    const scale = Math.max(0.22, 1 / zoom);
    ctx.scale(scale, scale);
    ctx.lineJoin = 'round';
    if (focus) {
      ctx.strokeStyle = '#ffdc8c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 13, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (f.kind === 'expansion_joint') {
      ctx.fillStyle = '#433f36';
      ctx.fillRect(-6, -7, 12, 14);
      ctx.strokeStyle = '#f3d9a3';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (const dx of [-2, 2]) {
        ctx.moveTo(dx - 1.5, -6);
        ctx.lineTo(dx - 1.5, -2);
        ctx.lineTo(dx + 1.5, 2);
        ctx.lineTo(dx + 1.5, 6);
      }
      ctx.stroke();
    } else {
      const engaged = state.derailers[f.id].position === 'engaged';
      ctx.fillStyle = engaged ? '#ad4936' : '#326952';
      ctx.strokeStyle = engaged ? '#ffce7e' : '#b7dfc2';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(10, 0);
      ctx.lineTo(0, -9);
      ctx.lineTo(-10, 0);
      ctx.lineTo(0, 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#fff1ce';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(0, 0);
      ctx.lineTo(4, engaged ? -4 : 0);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawTurnoutMechanics(
  ctx: CanvasRenderingContext2D,
  staticGeo: StaticTurnoutGeometry,
  throwT: number,
  activeGuideLine: Vec2[],
  isMoving: boolean,
  moveProgress: number,
  accent: string,
  isSelected: boolean,
  isHovered: boolean,
  isLockedRed: boolean,
  electricMachine: boolean,
  zoom: number
): void {
  const { frog, bladesStatic, toePos } = staticGeo;
  const { standPos, standAngle, standSide, standScale, standAttachment } = bladesStatic;

  // Adapt minimal shim for existing stand/label code below
  const geo = {
    toePos,
    standPos,
    standAngle,
    throwT,
    frogDistStraight: frog.frogDistA,
    activeGuideLine,
  };

  ctx.save();

  // Soft warm hover / selection halo spanning toe & ground stand
  if (isHovered || isSelected) {
    const mx = (geo.toePos.x + geo.standPos.x) * 0.5;
    const my = (geo.toePos.y + geo.standPos.y) * 0.5;
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(geo.standAngle);
    ctx.fillStyle = isSelected
      ? 'rgba(242, 231, 206, 0.20)'
      : 'rgba(242, 231, 206, 0.12)';
    ctx.strokeStyle = isSelected
      ? 'rgba(242, 231, 206, 0.65)'
      : 'rgba(242, 231, 206, 0.35)';
    ctx.lineWidth = 0.22;
    drawRoundedRect(ctx, -3.2, -3.1, Math.min(13, geo.frogDistStraight + 2.5), 6.2, 1.8);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 6. Crisp restrained panoramic directional indicator (screen-clamped ~2.4px line + 9px chevron)
  // Smoothly fades out between zoom 6.2 and 8.5 as 1:1 steelwork takes over at TURNOUT_DETAIL_ZOOM (7.0).
  if (zoom < 8.5 && geo.activeGuideLine.length >= 2) {
    const lodAlpha =
      zoom <= 6.2 ? 0.92 : Math.max(0, ((8.5 - zoom) / 2.3) * 0.92);
    const lineW = Math.max(0.24, Math.min(1.5, 2.4 / zoom));
    const outlineExtra = Math.max(0.16, Math.min(1.1, 2.0 / zoom));
    const wing = Math.max(0.95, Math.min(5.0, 9.0 / zoom));

    const tip = geo.activeGuideLine[geo.activeGuideLine.length - 1];
    const prev = geo.activeGuideLine[geo.activeGuideLine.length - 2];
    const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);

    const drawChevron = () => {
      ctx.beginPath();
      ctx.moveTo(tip.x + cos * wing * 0.65, tip.y + sin * wing * 0.65);
      ctx.lineTo(
        tip.x - cos * wing * 0.45 - sin * wing * 0.52,
        tip.y - sin * wing * 0.45 + cos * wing * 0.52
      );
      ctx.lineTo(
        tip.x - cos * wing * 0.45 + sin * wing * 0.52,
        tip.y - sin * wing * 0.45 - cos * wing * 0.52
      );
      ctx.closePath();
    };

    ctx.save();
    ctx.globalAlpha = lodAlpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Thin dark warm-charcoal backing outline for crisp contrast against light ballast
    ctx.strokeStyle = '#2B2825';
    ctx.lineWidth = lineW + outlineExtra;
    strokePolyline(ctx, geo.activeGuideLine);
    drawChevron();
    ctx.fillStyle = '#2B2825';
    ctx.strokeStyle = '#2B2825';
    ctx.lineWidth = outlineExtra * 0.7;
    ctx.fill();
    ctx.stroke();

    // Inner route-colored guide line & chevron
    ctx.strokeStyle = accent;
    ctx.lineWidth = lineW;
    strokePolyline(ctx, geo.activeGuideLine);
    drawChevron();
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.restore();
  }

  if (!standScale) {
    // In-bearer drive. Keep the moving slide and indicator between the running rails.
    ctx.translate(standPos.x, standPos.y);
    ctx.rotate(standAngle);
    ctx.fillStyle = '#443e34';
    ctx.fillRect(-0.21, -0.55, 0.42, 1.1);
    ctx.fillStyle = '#958d7c';
    ctx.fillRect(-0.12, -0.5, 0.24, 1);
    ctx.fillStyle = isLockedRed ? PALETTE.signalRed : accent;
    ctx.fillRect(-0.15, -0.42 + 0.56 * throwT, 0.3, 0.28);
    ctx.restore();
    return;
  }

  if (zoom < 1.35 && !isMoving && !isHovered && !isSelected) {
    ctx.fillStyle = isLockedRed ? PALETTE.signalRed : accent;
    ctx.beginPath();
    ctx.arc(standPos.x, standPos.y, standScale * 0.7, 0, 2 * Math.PI);
    ctx.fill();
    ctx.restore();
    return;
  }

  // 7. Ground switch drive: hand-throw weighted lever (default) OR electric point machine (upgraded)
  ctx.save();
  ctx.strokeStyle = '#4B4842';
  ctx.lineWidth = 0.12;
  ctx.beginPath();
  ctx.moveTo(standAttachment.x, standAttachment.y);
  ctx.lineTo(standPos.x, standPos.y);
  ctx.stroke();
  ctx.translate(standPos.x, standPos.y);
  ctx.rotate(standAngle);
  ctx.scale(standScale, standScale);

  if (electricMachine) {
    // Compact industrial-gray electric switch machine box
    ctx.fillStyle = PALETTE.shadowWarm;
    drawRoundedRect(ctx, -1.05 + 0.24, -0.62 + 0.26, 2.1, 1.24, 0.16);
    ctx.fill();

    ctx.fillStyle = '#6F7375';
    drawRoundedRect(ctx, -1.05, -0.62, 2.1, 1.24, 0.16);
    ctx.fill();
    ctx.strokeStyle = isLockedRed
      ? PALETTE.signalRed
      : isSelected
        ? PALETTE.selectionCream
        : '#3C3E3F';
    ctx.lineWidth = isSelected || isLockedRed ? 0.22 : 0.12;
    ctx.stroke();

    // Cover lid seam & cable conduit stub
    ctx.strokeStyle = 'rgba(225, 222, 214, 0.28)';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.moveTo(-0.85, 0);
    ctx.lineTo(0.85, 0);
    ctx.stroke();
    ctx.fillStyle = '#4B4E50';
    ctx.fillRect(1.02, -0.18, 0.34, 0.36);

    // Compact alignment indicator LED
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(-0.55, -0.25, 0.22, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Drop shadow
    ctx.fillStyle = PALETTE.shadowWarm;
    drawRoundedRect(ctx, -0.78 + 0.25, -0.58 + 0.28, 1.56, 1.16, 0.2);
    ctx.fill();

    // Cast baseplate / sleeper mount
    ctx.fillStyle = '#4B453E';
    drawRoundedRect(ctx, -0.78, -0.58, 1.56, 1.16, 0.2);
    ctx.fill();
    ctx.strokeStyle = isLockedRed
      ? PALETTE.signalRed
      : isSelected
        ? PALETTE.selectionCream
        : 'rgba(210, 198, 178, 0.35)';
    ctx.lineWidth = isSelected || isLockedRed ? 0.24 : 0.14;
    ctx.stroke();

    // Pivoting weighted hand-throw lever handle
    const leverAngle = (geo.throwT - 0.5) * 1.15;
    ctx.save();
    ctx.rotate(leverAngle);
    ctx.strokeStyle = '#D5CFC3';
    ctx.lineWidth = 0.2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, standSide * 0.92);
    ctx.stroke();
    // Weighted cast ball painted with route tone
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(0, standSide * 0.98, 0.36, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#2B2722';
    ctx.lineWidth = 0.1;
    ctx.stroke();
    ctx.restore();

    // Tiny directional target vane
    ctx.fillStyle = accent;
    ctx.fillRect(-0.28, -0.22, 0.56, 0.44);
  }
  ctx.restore();

  // 8. Manual throw 2.5s progress ring around the ground stand ONLY while moving
  if (isMoving) {
    ctx.strokeStyle = PALETTE.routeAmber;
    ctx.lineWidth = 0.42;
    ctx.beginPath();
    ctx.arc(
      geo.standPos.x,
      geo.standPos.y,
      1.75 * standScale,
      -Math.PI * 0.5,
      -Math.PI * 0.5 + Math.PI * 2 * Math.min(1, moveProgress)
    );
    ctx.stroke();
  }

  ctx.restore();
}

export function drawSignals(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  selection: SelectionState,
  hover: HoverState,
  zoom: number,
  viewBounds?: MapBounds,
  geos?: Record<string, ConsistGeometrySnapshot>,
  signalRegionOverride?: SignalSystemId | null,
  fouledMap?: ReturnType<typeof getFouledNodeMap>
): void {
  const nowMs =
    typeof performance !== 'undefined' ? performance.now() : state.simTimeSec * 1000;
  const region: SignalSystemId = signalRegionOverride ?? state.map.signalSystem ?? 'CN';
  const interlockingStage = getInterlockingStageNumber(state.interlockingMode);
  let aspectsById: ReturnType<typeof computeAllSignalAspects> | undefined;
  for (const sigDef of state.map.signals) {
    const sigState = state.signals[sigDef.id];
    if (!sigState) continue;
    if (viewBounds) {
      const comp = compiled[sigDef.edgeId];
      if (!comp || !aabbIntersects(comp.bbox, viewBounds, 18)) continue;
    }
    const anchor = computeSignalWorldAnchor(sigDef, compiled, region);
    if (!anchor) continue;
    const { x, y } = anchor.mastPos;
    if (viewBounds && (x < viewBounds.minX - 16 || x > viewBounds.maxX + 16 ||
        y < viewBounds.minY - 16 || y > viewBounds.maxY + 16)) continue;
    aspectsById ??= computeAllSignalAspects(state, geos, fouledMap);
    const effectiveAspect = aspectsById[sigDef.id] ?? sigState.aspect;
    const role = resolveSignalRole(state.map, sigDef);
    const visual = resolveSignalVisual({
      region,
      role,
      aspect: effectiveAspect,
      divergingSpeedKmh: sigState.divergingSpeedKmh,
      interlockingStage,
    });
    drawSingleSignal(
      ctx,
      sigDef,
      visual,
      compiled,
      selection,
      hover,
      zoom,
      nowMs,
      anchor
    );
  }
}

function drawSingleSignal(
  ctx: CanvasRenderingContext2D,
  sigDef: SignalDef,
  visual: SignalVisualDescriptor,
  compiled: Record<string, CompiledEdge>,
  selection: SelectionState,
  hover: HoverState,
  zoom: number,
  nowMs: number,
  anchor: NonNullable<ReturnType<typeof computeSignalWorldAnchor>>
): void {
  const { trackPos, mastPos, travelAngle, facingAngle } = anchor;
  const isHigh = visual.role !== 'shunting';
  const coneHex = visual.coneColor;
  // Unified 1.0 Hz clock phase for flashing lenses & cone pulse
  const flashFactor = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(nowMs * Math.PI * 2 * 0.001));
  const coneAlpha = visual.conePulse ? flashFactor : 1.0;

  const isSelected = selection.kind === 'signal' && selection.id === sigDef.id;
  const isHovered = hover.kind === 'signal' && hover.id === sigDef.id;
  const showDetailHousing = zoom >= 2.2;
  const litLamps = visual.lamps.filter((l) => l.state !== 'off');

  ctx.save();

  // At station scale the cabinet and lens highlights are subpixel. Retain
  // the facing direction, lit lamp pair and flashing phase at the actual mast.
  if (zoom < 1.35 && !isHovered && !isSelected) {
    ctx.translate(mastPos.x, mastPos.y);
    ctx.rotate(facingAngle);
    ctx.globalAlpha = coneAlpha * 0.45;
    ctx.fillStyle = coneHex;
    const reach = isHigh ? 10 : 6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(reach, -2.1);
    ctx.lineTo(reach, 2.1);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#272622';
    const size = Math.min(2.8, (isHigh ? 1.65 : 1.15) / zoom);
    const count = Math.max(litLamps.length, 1);
    ctx.fillRect(-size * 0.7, -size * (count / 2 + 0.2), size * 1.4, size * (count + 0.4));
    for (let i = 0; i < litLamps.length; i++) {
      const lamp = litLamps[i];
      ctx.globalAlpha = lamp.state === 'flashing' ? flashFactor : 1;
      ctx.fillStyle = SIGNAL_LAMP_HEX[lamp.lampColor];
      ctx.fillRect(-size / 2, (i - count / 2) * size, size, size * 0.94);
    }
    ctx.restore();
    return;
  }

  // 1. Hover / Selected governed-track highlight strip (restrained translucent band, no arrow)
  if (isHovered || isSelected) {
    const comp = compiled[sigDef.edgeId];
    if (comp) {
      const sStart = sigDef.direction === 1 ? sigDef.s - 2.0 : sigDef.s + 2.0;
      const sEnd = sigDef.direction === 1 ? sigDef.s + 8.0 : sigDef.s - 8.0;
      const lo = Math.max(0, Math.min(comp.length, Math.min(sStart, sEnd)));
      const hi = Math.max(0, Math.min(comp.length, Math.max(sStart, sEnd)));

      const nx = -Math.sin(travelAngle);
      const ny = Math.cos(travelAngle);
      const highlightColor = isSelected ? PALETTE.selectionCream : coneHex;

      ctx.save();
      ctx.strokeStyle = highlightColor;
      ctx.globalAlpha = 0.62;
      ctx.lineWidth = Math.max(0.18, 0.9 / Math.max(2, zoom));
      ctx.beginPath();
      ctx.moveTo(mastPos.x, mastPos.y);
      ctx.lineTo(trackPos.x, trackPos.y);
      ctx.stroke();

      ctx.beginPath();
      let started = false;
      for (let d = lo; d <= hi; d += 0.6) {
        const sp = sampleEdge(comp, d);
        if (!started) {
          ctx.moveTo(sp.x, sp.y);
          started = true;
        } else {
          ctx.lineTo(sp.x, sp.y);
        }
      }
      const endPt = sampleEdge(comp, hi);
      if (started) ctx.lineTo(endPt.x, endPt.y);

      ctx.strokeStyle = highlightColor;
      ctx.globalAlpha = isSelected ? 0.36 : 0.28;
      ctx.lineWidth = 2.05;
      ctx.lineCap = 'butt';
      ctx.stroke();

      ctx.globalAlpha = 0.85;
      ctx.lineWidth = Math.max(0.22, 1.3 / Math.max(2, zoom));
      ctx.beginPath();
      ctx.moveTo(trackPos.x - nx * 1.25, trackPos.y - ny * 1.25);
      ctx.lineTo(trackPos.x + nx * 1.25, trackPos.y + ny * 1.25);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Soft Directional Light Cone using Kodak 5200 descriptor `coneColor`
  const coneLen = isHigh ? 13.5 : 8.2;
  const coneSpread = isHigh ? 0.34 : 0.42;
  ctx.save();
  ctx.translate(mastPos.x, mastPos.y);
  ctx.rotate(facingAngle);
  ctx.globalAlpha = coneAlpha;
  const grad = ctx.createRadialGradient(0.4, 0, 0.25, 0.4, 0, coneLen);
  grad.addColorStop(0, `${coneHex}AA`);
  grad.addColorStop(0.32, `${coneHex}46`);
  grad.addColorStop(1, `${coneHex}00`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0.4, 0);
  ctx.arc(0.4, 0, coneLen, -coneSpread, coneSpread);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 3. Angled Kodak warm shadow cast by mast / dwarf box
  ctx.save();
  ctx.translate(mastPos.x, mastPos.y);
  ctx.fillStyle = PALETTE.shadowWarm;
  if (isHigh) {
    ctx.strokeStyle = PALETTE.shadowWarm;
    ctx.lineWidth = 0.42;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(2.1, 2.3);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(2.2, 2.4, 0.8, 0.55, 0.7, 0, Math.PI * 2);
    ctx.fill();
  } else {
    drawRoundedRect(ctx, -0.5 + 0.32, -0.45 + 0.35, 1.18, 0.95, 0.2);
    ctx.fill();
  }
  ctx.restore();

  // 4. Signal hardware body (oriented strictly facing oncoming trains)
  ctx.save();
  ctx.translate(mastPos.x, mastPos.y);
  ctx.rotate(facingAngle);

  // Concrete plinth base right beside sleepers
  const plinthW = isHigh ? 1.5 : 1.08;
  const plinthH = isHigh ? 1.5 : 1.04;
  if (zoom>=6) {
    const lowJP = !isHigh && visual.region === 'JP';
    // Concrete footings below the equipment, service side opposite the lenses.
    ctx.fillStyle = '#514a3f70';
    ctx.fillRect(-plinthW/2-.16,-plinthH/2+.06,plinthW+.42,plinthH+.23);
    ctx.fillStyle='#78766c';
    ctx.fillRect(-plinthW/2-.17,-plinthH/2-.12,plinthW+.28,plinthH+.33);
    ctx.fillStyle='#cec8b8';
    ctx.fillRect(-plinthW/2-.17,-plinthH/2-.12,plinthW+.28,plinthH+.22);
    if (lowJP) {
      ctx.fillStyle='#534f47';
      ctx.fillRect(-.97,-.63,.4,1.26);
      ctx.fillStyle='#8e948c';
      for(let j=0;j<7;j++) ctx.fillRect(-.93,-.55+.16*j,.3,.075);
    }
  }
  ctx.fillStyle = '#B8AF9F';
  drawRoundedRect(ctx, -plinthW * 0.5, -plinthH * 0.5, plinthW, plinthH, 0.22);
  ctx.fill();
  ctx.strokeStyle = isSelected
    ? PALETTE.selectionCream
    : isHovered
      ? '#EFE6D6'
      : '#766E62';
  ctx.lineWidth = isSelected || isHovered ? 0.28 : 0.14;
  ctx.stroke();

  if (zoom>=9) {
    const x=plinthW/2-.1, y=plinthH/2-.1;
    ctx.fillStyle='#777369';
    ctx.fillRect(-x,-y,2*x,2*y);
    ctx.fillStyle='#a5a091';
    ctx.fillRect(-x+.045,-y+.04,2*x-.09,2*y-.08);
    for (const dx of [-x,x]) for (const dy of [-y,y]) {
      ctx.fillStyle='#49453c';
      ctx.fillRect(dx-.064,dy-.064,.128,.128);
      ctx.fillStyle='#ded8c9';
      ctx.fillRect(dx-.041,dy-.043,.07,.07);
    }
  }

  const drawApertureDot = (
    lx: number,
    ly: number,
    r: number,
    colorHex: string,
    alpha: number
  ) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colorHex;
    ctx.beginPath();
    ctx.arc(lx, ly, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.globalAlpha = 0.52 * alpha;
    ctx.beginPath();
    ctx.arc(lx + r * 0.12, ly - r * 0.16, r * 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  // Far/Mid LOD: concise high-contrast primary dot(s) so shunting dwarves stay visually smaller than mainlines
  if (!showDetailHousing) {
    if (isHigh) {
      ctx.fillStyle = '#24221F';
      drawRoundedRect(ctx, -0.25, -0.82, 0.78, 1.64, 0.2);
      ctx.fill();
      if (litLamps.length >= 2) {
        const l0 = litLamps[0];
        const l1 = litLamps[1];
        drawApertureDot(0.45, -0.34, 0.28, SIGNAL_LAMP_HEX[l0.lampColor], l0.state === 'flashing' ? flashFactor : 1);
        drawApertureDot(0.45, 0.34, 0.28, SIGNAL_LAMP_HEX[l1.lampColor], l1.state === 'flashing' ? flashFactor : 1);
      } else {
        const l0 = litLamps[0];
        drawApertureDot(0.45, 0, 0.36, l0 ? SIGNAL_LAMP_HEX[l0.lampColor] : coneHex, l0?.state === 'flashing' ? flashFactor : 1);
      }
    } else {
      ctx.fillStyle = '#2B2825';
      drawRoundedRect(ctx, -0.4, -0.46, 0.88, 0.92, 0.18);
      ctx.fill();
      drawApertureDot(0.36, 0, 0.26, coneHex, coneAlpha);
    }
    ctx.restore();
    ctx.restore();
    return;
  }

  // Close-up LOD (zoom >= 2.2): housing-differentiated miniature engineering silhouettes
  if (visual.housing === 'dual_head_us') {
    ctx.fillStyle = '#4B4742';
    ctx.beginPath();
    ctx.arc(0, 0, 0.38, 0, Math.PI * 2);
    ctx.fill();
    // Staggered dual round-hooded heads
    for (const oy of [-0.56, 0.56]) {
      ctx.fillStyle = '#1E1C19';
      ctx.beginPath();
      ctx.arc(0.38, oy, 0.48, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#524D46';
      ctx.lineWidth = 0.08;
      ctx.stroke();
    }
    const upper = litLamps.find((l) => l.ny < 0.5);
    const lower = litLamps.find((l) => l.ny >= 0.5);
    if (upper) {
      drawApertureDot(0.56, -0.56, 0.25, SIGNAL_LAMP_HEX[upper.lampColor], upper.state === 'flashing' ? flashFactor : 1);
    }
    if (lower) {
      drawApertureDot(0.56, 0.56, 0.25, SIGNAL_LAMP_HEX[lower.lampColor], lower.state === 'flashing' ? flashFactor : 1);
    }
  } else if (visual.housing === 'board_ks_eu') {
    // DB Ks white-red-white mast collar stripe
    if (visual.mastPlate === 'white_red_white') {
      ctx.fillStyle = '#E8E3D9';
      ctx.fillRect(-0.56, -0.18, 0.42, 0.36);
      ctx.fillStyle = '#C94D46';
      ctx.fillRect(-0.42, -0.18, 0.14, 0.36);
    }
    // White-bordered rectangular Ks board
    ctx.fillStyle = '#1C1A18';
    drawRoundedRect(ctx, -0.16, -0.96, 0.72, 1.92, 0.12);
    ctx.fill();
    ctx.strokeStyle = '#E5DFD2';
    ctx.lineWidth = 0.12;
    ctx.stroke();
    for (const l of litLamps) {
      const ly = (l.nx - 0.5) * 1.45;
      drawApertureDot(0.5, ly, 0.27, SIGNAL_LAMP_HEX[l.lampColor], l.state === 'flashing' ? flashFactor : 1);
    }
    // Small amber indicator pip when Zs 3 / Zs 3v route indicator is active
    if (visual.routeIndicator) {
      ctx.fillStyle = '#E5A93B';
      ctx.fillRect(0.62, -0.26, 0.22, 0.52);
    }
  } else if (visual.housing === 'position_light_jp') {
    // Circular JR position-light disc showing horizontal vs 45° diagonal white dots + mini violet dot
    ctx.fillStyle = '#262422';
    ctx.beginPath();
    ctx.arc(0.08, 0, 0.64, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6E6860';
    ctx.lineWidth = 0.09;
    ctx.stroke();
    const violetLamp = visual.lamps.find((l) => l.lampColor === 'violet');
    const whiteLamps = visual.lamps.filter((l) => l.lampColor === 'lunar' && l.state !== 'off');
    for (const wl of whiteLamps) {
      const py = (wl.nx - 0.5) * 0.9;
      const px = 0.28 + (0.5 - wl.ny) * 0.58;
      drawApertureDot(px, py, 0.18, SIGNAL_LAMP_HEX.lunar, 1);
    }
    if (violetLamp && violetLamp.state === 'on') {
      drawApertureDot(-0.18, -0.34, 0.13, SIGNAL_LAMP_HEX.violet, 1);
    }
  } else if (visual.housing === 'dwarf_sh_eu') {
    // DB Sperrsignal white-bordered rectangular dwarf plate (horizontal dual red or 45° diagonal dual white)
    ctx.fillStyle = '#22201E';
    drawRoundedRect(ctx, -0.36, -0.64, 0.88, 1.28, 0.1);
    ctx.fill();
    ctx.strokeStyle = '#E5DFD2';
    ctx.lineWidth = 0.1;
    ctx.stroke();
    for (const l of litLamps) {
      const py = (l.nx - 0.5) * 0.98;
      const px = 0.26 + (0.5 - l.ny) * 0.5;
      drawApertureDot(px, py, 0.19, SIGNAL_LAMP_HEX[l.lampColor], 1);
    }
  } else if (visual.housing === 'dwarf_2_cn' || visual.housing === 'dwarf_2_us') {
    // Compact ground dwarf box (CN blue/lunar or US red/lunar)
    ctx.fillStyle = '#2E2B28';
    drawRoundedRect(ctx, -0.44, -0.5, 0.96, 1.0, 0.18);
    ctx.fill();
    ctx.fillStyle = '#181715';
    ctx.fillRect(0.3, -0.32, 0.3, 0.64);
    const active = litLamps[0];
    drawApertureDot(0.46, 0, 0.27, active ? SIGNAL_LAMP_HEX[active.lampColor] : coneHex, 1);
  } else {
    // vertical_3 / vertical_4 / vertical_5 mainline high-mast head plate
    ctx.fillStyle = '#4B4742';
    ctx.beginPath();
    ctx.arc(0, 0, 0.42, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#24221F';
    drawRoundedRect(ctx, -0.2, -0.95, 0.72, 1.9, 0.2);
    ctx.fill();
    if (visual.region === 'CN') {
      ctx.strokeStyle = '#DDD7CC';
      ctx.lineWidth = 0.1;
      ctx.stroke();
    }
    ctx.fillStyle = '#1B1917';
    ctx.fillRect(0.42, -0.52, 0.45, 1.04);

    if (litLamps.length >= 2) {
      const span = Math.min(0.4, 0.68 / Math.max(1, litLamps.length - 1));
      litLamps.slice(0, 2).forEach((l, idx) => {
        const ly = idx === 0 ? -span * 0.85 : span * 0.85;
        drawApertureDot(
          0.56,
          ly,
          0.26,
          SIGNAL_LAMP_HEX[l.lampColor],
          l.state === 'flashing' ? flashFactor : 1
        );
      });
    } else {
      const active = litLamps[0];
      drawApertureDot(
        0.56,
        0,
        0.33,
        active ? SIGNAL_LAMP_HEX[active.lampColor] : coneHex,
        active?.state === 'flashing' ? flashFactor : 1
      );
    }
  }

  ctx.restore();
  ctx.restore();
}

export function drawContractFocusOverlay(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  geos: Record<string, ConsistGeometrySnapshot>,
  contractId: string,
  isFocusLocked: boolean,
  zoom: number,
  simTimeSec: number,
  labels: Map<string,string>
): void {
  const summary = getContractLiveSummary(state, contractId);
  if (!summary) return;
  const contract = state.contracts.find((c) => c.id === contractId);
  const isOutbound = contract?.kind === 'outbound';
  const color = summary.colorHex;
  const z = Math.max(0.35, zoom);
  const pulse = 0.5 + 0.5 * Math.sin(simTimeSec * 4.5);

  ctx.save();

  // 1. Highlight unfinished target platform tracks with dashed contract border & target badge
  for (const target of summary.unfinishedTargets) {
    const comp = compiled[target.platformEdgeId];
    if (!comp || comp.samples.length < 2) continue;

    ctx.save();
    ctx.beginPath();
    const zone = getSpottingZones(state.map).get(target.platformEdgeId);
    const lo = zone?.spotMinS ?? 0, hi = zone?.spotMaxS ?? comp.length;
    const first = sampleEdge(comp, lo), last = sampleEdge(comp, hi);
    ctx.moveTo(first.x, first.y);
    for (const p of comp.samples) if (p.s > lo && p.s < hi) ctx.lineTo(p.x, p.y);
    ctx.lineTo(last.x, last.y);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Soft glowing backing halo
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3.4, 9.5 / z);
    ctx.globalAlpha = 0.16 + 0.12 * pulse;
    ctx.stroke();

    // Crisp marching dashed line
    ctx.globalAlpha = 0.78 + 0.2 * pulse;
    ctx.lineWidth = Math.max(1.2, 3.8 / z);
    ctx.setLineDash([Math.max(2.6, 8 / z), Math.max(1.8, 5 / z)]);
    ctx.lineDashOffset = -simTimeSec * (6 / Math.sqrt(z));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    labels.set(target.platformEdgeId, (isOutbound && contract?.flow !== 'mixed_manifest'
      ? '装货 ' : '待作业 ') + target.remainingCount + ' 节');
  }

  // 2. When focus is locked (clicked), draw subtle thin dashed guide arcs from consists to unfinished targets
  if (isFocusLocked) {
    for (const loc of summary.locatedConsists) {
      if (loc.allDelivered) continue;
      const geo = geos[loc.consistId];
      if (!geo || geo.vehiclePoses.length === 0) continue;
      const src = geo.vehiclePoses[Math.floor(geo.vehiclePoses.length / 2)];
      if (!src) continue;

      for (const platEdgeId of Object.keys(loc.remainingTargetEdges)) {
        const comp = compiled[platEdgeId];
        if (!comp || comp.samples.length < 2) continue;
        const dst = sampleEdge(comp, comp.length * 0.5);
        const dx = dst.x - src.x;
        const dy = dst.y - src.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 6) continue;

        // Subtle perpendicular bow for visual separation from straight tracks
        const nx = -dy / dist;
        const ny = dx / dist;
        const bowSign = ny <= 0 ? 1 : -1;
        const bow = Math.min(48, dist * 0.16) * bowSign;
        const cpx = (src.x + dst.x) * 0.5 + nx * bow;
        const cpy = (src.y + dst.y) * 0.5 + ny * bow;

        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.58;
        ctx.lineWidth = Math.max(0.45, 1.55 / z);
        ctx.setLineDash([Math.max(2.2, 6 / z), Math.max(1.8, 5 / z)]);
        ctx.lineDashOffset = -simTimeSec * (8 / Math.sqrt(z));
        ctx.beginPath();
        ctx.moveTo(src.x, src.y);
        ctx.quadraticCurveTo(cpx, cpy, dst.x, dst.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Arrival chevron arrowhead at target midpoint
        const tx = dst.x - cpx;
        const ty = dst.y - cpy;
        const tLen = Math.hypot(tx, ty) || 1;
        const ux = tx / tLen;
        const uy = ty / tLen;
        const arrowLen = Math.max(2.4, 8.5 / z);
        const arrowW = arrowLen * 0.52;
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(dst.x, dst.y);
        ctx.lineTo(dst.x - ux * arrowLen - uy * arrowW, dst.y - uy * arrowLen + ux * arrowW);
        ctx.lineTo(dst.x - ux * arrowLen + uy * arrowW, dst.y - uy * arrowLen - ux * arrowW);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  }

  ctx.restore();
}

const BLOCK_BAND_COLORS = [
  'rgba(217, 155, 67, 0.25)',
  'rgba(104, 152, 120, 0.25)',
  'rgba(92, 148, 168, 0.25)',
  'rgba(196, 114, 92, 0.25)',
] as const;

/**
 * F9 Debug Layer A: Alternating Kodak-5200 low-saturation track-circuit bands drawn under rails.
 */
export function drawBlockCircuitBands(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  zoom: number,
  viewBounds?: MapBounds
): void {
  const z = Math.max(0.4, zoom);
  const bandW = Math.max(3.4, 6.2 / z);
  ctx.save();
  ctx.lineWidth = bandW;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (let i = 0; i < state.map.edges.length; i++) {
    const edge = state.map.edges[i];
    const comp = compiled[edge.id];
    if (!comp || comp.samples.length < 2) continue;
    if (viewBounds && !aabbIntersects(comp.bbox, viewBounds, 10)) continue;
    ctx.strokeStyle = BLOCK_BAND_COLORS[i % BLOCK_BAND_COLORS.length];
    ctx.beginPath();
    ctx.moveTo(comp.samples[0].x, comp.samples[0].y);
    for (let k = 1; k < comp.samples.length; k++) {
      ctx.lineTo(comp.samples[k].x, comp.samples[k].y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * F9 Debug Layer B: Insulated-joint ticks (┴┬) at block boundaries & active lock badges ([code] ← owner).
 */
export function drawBlockCircuitAnnotations(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  zoom: number,
  viewBounds?: MapBounds
): void {
  const z = Math.max(0.35, zoom);

  const nodeAngle = new Map<string, number>();
  for (const edge of state.map.edges) {
    const comp = compiled[edge.id];
    if (!comp || comp.samples.length < 2) continue;
    if (!nodeAngle.has(edge.fromNodeId)) {
      nodeAngle.set(edge.fromNodeId, comp.samples[0].angle);
    }
    if (!nodeAngle.has(edge.toNodeId)) {
      nodeAngle.set(edge.toNodeId, comp.samples[comp.samples.length - 1].angle);
    }
  }

  // 1. Insulated-joint symbols (┴┬) at junction, switch, and crossing boundaries
  const barHalf = Math.max(2.2, 6.5 / z);
  const capHalf = Math.max(0.9, 2.4 / z);
  const offset = Math.max(0.7, 1.8 / z);
  ctx.save();
  for (const node of state.map.nodes) {
    if (node.kind !== 'junction' && node.kind !== 'switch' && node.kind !== 'crossing') {
      continue;
    }
    if (
      viewBounds &&
      (node.pos.x < viewBounds.minX - 12 ||
        node.pos.x > viewBounds.maxX + 12 ||
        node.pos.y < viewBounds.minY - 12 ||
        node.pos.y > viewBounds.maxY + 12)
    ) {
      continue;
    }
    const ang = nodeAngle.get(node.id) ?? 0;
    const isAutoBlockJoint = node.kind === 'junction';
    ctx.save();
    ctx.translate(node.pos.x, node.pos.y);
    ctx.rotate(ang);

    ctx.strokeStyle = 'rgba(24, 20, 16, 0.78)';
    ctx.lineWidth = Math.max(0.6, (isAutoBlockJoint ? 2.6 : 1.9) / z);
    ctx.beginPath();
    ctx.moveTo(0, -barHalf);
    ctx.lineTo(0, barHalf);
    ctx.stroke();

    ctx.strokeStyle = isAutoBlockJoint ? '#F3D295' : 'rgba(239, 229, 210, 0.85)';
    ctx.lineWidth = Math.max(0.35, (isAutoBlockJoint ? 1.5 : 1.0) / z);
    ctx.beginPath();
    ctx.moveTo(0, -barHalf);
    ctx.lineTo(0, barHalf);
    ctx.moveTo(-capHalf, -offset);
    ctx.lineTo(capHalf, -offset);
    ctx.moveTo(-capHalf, offset);
    ctx.lineTo(capHalf, offset);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  // 2. Active locked section badges (`[code] ← owner`)
  if (!state.lockedRoutes || state.lockedRoutes.length === 0) return;
  const lockedOwnerByEdge = new Map<string, string>();
  for (const r of state.lockedRoutes) {
    const ownerConsist = r.consistId
      ? state.consists.find((c) => c.id === r.consistId)
      : undefined;
    const ownerName = ownerConsist ? ownerConsist.name.split(' ')[0] : r.label.split(' ')[0];
    for (const eid of getRouteLockedEdgeIds(r)) {
      if (!lockedOwnerByEdge.has(eid)) {
        lockedOwnerByEdge.set(eid, ownerName);
      }
    }
  }

  const fontWorld = Math.max(2.3, 9.5 / z);
  const padX = Math.max(1.4, 5 / z);
  const boxH = Math.max(3.4, 14 / z);
  ctx.save();
  ctx.font = `700 ${fontWorld}px "JetBrains Mono", "Inter", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const [eid, ownerName] of lockedOwnerByEdge.entries()) {
    const comp = compiled[eid];
    if (!comp || comp.samples.length < 2) continue;
    if (viewBounds && !aabbIntersects(comp.bbox, viewBounds, 12)) continue;
    const mid = sampleEdge(comp, comp.length * 0.5);
    const label = `${comp.edge.code} ← ${ownerName}`;
    const tw = ctx.measureText(label).width + padX * 2;
    const bx = mid.x - tw * 0.5;
    const by = mid.y + Math.max(2.8, 9 / z) - boxH * 0.5;
    drawRoundedRect(ctx, bx, by, tw, boxH, boxH * 0.3);
    ctx.fillStyle = 'rgba(28, 25, 22, 0.88)';
    ctx.fill();
    ctx.strokeStyle = '#D99B43';
    ctx.lineWidth = Math.max(0.24, 1.1 / z);
    ctx.stroke();
    ctx.fillStyle = '#F5EDE0';
    ctx.fillText(label, mid.x, by + boxH * 0.52);
  }
  ctx.restore();
}

/**
 * Phase 3.2g: Minimalist Kodak 5200 railway Clearance Post (警冲标) renderer.
 * Visible at close-up zoom >= 2.2 or whenever F9 block boundary overlay is active.
 */
export function drawFoulingPosts(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  compiled: Record<string, CompiledEdge>,
  fouledMap: ReturnType<typeof getFouledNodeMap> | undefined,
  zoom: number,
  viewBounds?: MapBounds,
  showBlockOverlay = false
): void {
  if (zoom < 2.2 && !showBlockOverlay) return;
  const topo = getFoulingTopology(state.map, compiled);
  const z = Math.max(0.4, zoom);
  const jp = trackDimensions(state.map).gauge === 1.067;
  const postRadius = showBlockOverlay ? Math.max(0.36, 2.2 / z) : Math.max(.1,Math.min(.34,2.4/z));

  ctx.save();
  for (const post of Object.values(topo.switchPosts)) {
    if (
      viewBounds &&
      (post.pos.x < viewBounds.minX - 10 ||
        post.pos.x > viewBounds.maxX + 10 ||
        post.pos.y < viewBounds.minY - 10 ||
        post.pos.y > viewBounds.maxY + 10)
    ) {
      continue;
    }

    const isFouled = Boolean(fouledMap?.has(post.nodeId));

    // In F9 debug overlay, draw muted amber/terracotta dashed fouling bar when occupied
    if (showBlockOverlay && isFouled) {
      ctx.save();
      ctx.strokeStyle = 'rgba(217, 130, 67, 0.85)';
      ctx.lineWidth = Math.max(0.35, 1.8 / z);
      ctx.setLineDash([Math.max(0.8, 3.2 / z), Math.max(0.6, 2.4 / z)]);
      ctx.beginPath();
      ctx.moveTo(post.straightPt.x, post.straightPt.y);
      ctx.lineTo(post.divergingPt.x, post.divergingPt.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = 'rgba(227, 108, 66, 0.82)';
      ctx.lineWidth = Math.max(0.3, 1.4 / z);
      ctx.beginPath();
      ctx.arc(post.pos.x, post.pos.y, postRadius * 2.1, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Subtle warm ground shadow
    ctx.fillStyle = 'rgba(36, 30, 24, 0.25)';
    ctx.beginPath();
    ctx.arc(post.pos.x + 0.14, post.pos.y + 0.16, postRadius * 1.05, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(post.pos.x, post.pos.y);
    ctx.rotate(post.angle);
    const r=postRadius;
    ctx.lineWidth=.14*r;
    ctx.strokeStyle='#544e46';
    if (jp) {
      ctx.fillStyle='#d4d4cd';
      ctx.beginPath();
      ctx.roundRect(-r,-r,2*r,2*r,.28*r);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle='#fffdf3';
      ctx.fillRect(-.52*r,-.52*r,1.04*r,1.04*r);
    } else {
      ctx.fillStyle='#f4edda';
      ctx.beginPath();
      ctx.arc(0,0,r,0,Math.PI*2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle='#b43a2c';
      ctx.beginPath();
      ctx.arc(0,-.2*r,.75*r,0,Math.PI*2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}
