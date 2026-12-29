import { drawKickOverlay } from './kickOverlay';
import type { KickOverlay } from '../core';
import {
  ConsistGeometrySnapshot,
  MapBounds,
  SignalSystemId,
  type Trip,
  platformLimits,
  SimState,
  Vec2,
  YardMapData,
  computeAllGeometries,
  buildMapLookups,
  getCompiledEdges,
  getContractColorTag,
  getFouledNodeMap,
  getEdgeCode,
  getShunterDisplayCode,
  sampleEdge,
  getOccupiedEdgeIds,
  getRouteLockedEdgeIds,
  getOccupiedSwitchNodeIds,
} from '../core';
import { drawAccess } from './permanentWay';
import { GroundTiles } from './groundTiles';
import { ViewportLayer } from './viewportLayer';
import { drawIsland, drawStationRoof, stationPlan } from './stationPlatform';
import { drawPortEquipment, drawPortGround, portPlan } from './harbour';
import { drawBasemap } from './basemapRenderer';
import { contains, drawHarbourNames, drawTrackLabels, placeTrackLabels, projectOnTrack, type LabelBox, type TrackLabel } from './trackLabels';
import { Camera } from './camera';
import { drawFilmOverlay } from './filmOverlay';
import { PALETTE } from './palette';
import {
  computeSignalWorldAnchor,
  getYardTrackStaticCache,
} from './switchGeometry';
import {
  HoverState,
  SelectionState,
  drawBallast,
  drawBlockCircuitAnnotations,
  drawBlockCircuitBands,
  drawContractFocusOverlay,
  drawExternalRouteBadges,
  drawFoulingPosts,
  drawPlannedRoute,
  drawScenery,
  drawSignals,
  drawSwitches,
  drawTrackSteelwork,
  drawTrackSubstructure,
} from './trackRenderer';
import { vehicleAtlasStats } from './rollingStockLayer';
import { drawConsists, drawIncidentMarkers } from './vehicleRenderer';

export interface HitResult {
  kind: SelectionState['kind'];
  id: string | null;
  edgeS?: number;
  label?: boolean;
  vehicleIndex?: number;
  worldPos: Vec2;
}

export interface ConflictHighlight {
  edgeId?: string;
  nodeId?: string;
  blockingConsistId?: string;
  worldPos: Vec2;
  expiresAtMs: number;
}

export interface ContractFocusRenderState {
  contractId: string;
  locked: boolean;
}

export class YardRenderer {
  readonly camera = new Camera();
  trackLabels: TrackLabel[] = [];
  private hud: LabelBox[] = [];
  private deskBoxes: LabelBox[] = [];
  private lastLabel?: TrackLabel;

  updateMapOverlays() {
    const root = this.canvas.parentElement;
    if (!root) return;
    const frame = this.canvas.getBoundingClientRect();
    this.hud = Array.from(root.querySelectorAll(
      '.ym-panel-left, .ym-collapse-fab-left, .ym-minimap-dock, .ym-minimap-box, .ym-toast-banner, .ym-pick-banner, .ym-rollaway'
    ), el => {
      const r = el.getBoundingClientRect();
      return {x:r.left-frame.left,y:r.top-frame.top,w:r.width,h:r.height};
    });
  }
  stockDetail = new Map<string,number>();
  get vehicleAtlasStats() { return vehicleAtlasStats(); }

  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 800;
  private height = 600;
  private readonly terrain = new GroundTiles();
  private lastGroundZoom?: number;
  get groundTileStats() { return this.terrain.stats; }
  private readonly ground = new ViewportLayer();
  private readonly distantRails = new ViewportLayer();
  private nativeDensity = 1;
  private enlarged = false;
  private cachedMapRef: YardMapData | null = null;
  private worldBounds: MapBounds | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法初始化 2D Canvas 上下文');
    this.ctx = ctx;
    this.resize();
  }

  private ensureWorldBounds(map: YardMapData): MapBounds {
    if (this.cachedMapRef === map && this.worldBounds) {
      return this.worldBounds;
    }
    let minX = map.bounds.minX;
    let maxX = map.bounds.maxX;
    let minY = map.bounds.minY;
    let maxY = map.bounds.maxY;
    for (const n of map.nodes) {
      if (n.pos.x < minX) minX = n.pos.x;
      if (n.pos.x > maxX) maxX = n.pos.x;
      if (n.pos.y < minY) minY = n.pos.y;
      if (n.pos.y > maxY) maxY = n.pos.y;
    }
    const compiled = getCompiledEdges(map);
    for (const c of Object.values(compiled)) {
      if (c.bbox.minX < minX) minX = c.bbox.minX;
      if (c.bbox.maxX > maxX) maxX = c.bbox.maxX;
      if (c.bbox.minY < minY) minY = c.bbox.minY;
      if (c.bbox.maxY > maxY) maxY = c.bbox.maxY;
    }
    this.cachedMapRef = map;
    this.trackLabels = [];
    this.lastLabel = undefined;
    this.lastGroundZoom = undefined;
    this.worldBounds = { minX, maxX, minY, maxY };
    this.camera.setWorldBounds(this.worldBounds, this.width, this.height);
    return this.worldBounds;
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.nativeDensity = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    if (this.worldBounds) {
      this.camera.setWorldBounds(this.worldBounds, this.width, this.height);
    }
    this.updateResolution(true);
  }

  // Give a 42 mm passage roughly three source pixels at the old 38 px/m
  // close-up on standard displays. The CSS viewport and hit tests stay in
  // logical pixels. Hysteresis avoids resizing on small wheel oscillations.
  private updateResolution(resized = false): void {
    const projected = this.camera.zoom * this.nativeDensity;
    const zoomIn = this.enlarged ? 20 : 24;
    const zoomOut = this.enlarged ? 76 : 70;
    const enlarge = this.nativeDensity < 2 && projected >= zoomIn && projected < zoomOut;
    if (!resized && enlarge === this.enlarged) return;
    this.enlarged = enlarge;
    // Limit the extra sampling budget to a 4K surface per layer.
    const budget = Math.sqrt((3840 * 2160) / (this.width * this.height));
    const dpr = enlarge ? Math.max(this.nativeDensity, Math.min(2, budget)) : this.nativeDensity;
    const targetW = Math.round(this.width * dpr);
    const targetH = Math.round(this.height * dpr);
    if (this.canvas.width !== targetW) this.canvas.width = targetW;
    if (this.canvas.height !== targetH) this.canvas.height = targetH;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  fitMap(state: SimState): void {
    this.resize();
    const bounds = this.ensureWorldBounds(state.map);
    this.camera.fitBounds(bounds, this.width, this.height, 64);
  }

  screenToWorld(sx: number, sy: number): Vec2 {
    return this.camera.screenToWorld(sx, sy, this.width, this.height);
  }

  zoomAt(sx: number, sy: number, factor: number): void {
    this.camera.zoomAt(sx, sy, factor, this.width, this.height);
  }

  panBy(dx: number, dy: number): void {
    this.camera.panByScreenDelta(dx, dy);
  }

  focusPoint(worldPos: Vec2, targetZoom?: number): void {
    this.camera.cx = worldPos.x;
    this.camera.cy = worldPos.y;
    if (targetZoom !== undefined) {
      this.camera.zoom = targetZoom;
    }
    this.camera.clamp();
  }

  followPointSmooth(worldPos: Vec2, factor = 0.14): void {
    this.camera.cx += (worldPos.x - this.camera.cx) * factor;
    this.camera.cy += (worldPos.y - this.camera.cy) * factor;
    this.camera.clamp();
  }

  focusWorldBox(bounds: MapBounds, paddingPx = 96, maxZoom = 4.2): void {
    const bw = Math.max(24, bounds.maxX - bounds.minX);
    const bh = Math.max(24, bounds.maxY - bounds.minY);
    const usableW = Math.max(120, this.width - paddingPx * 2);
    const usableH = Math.max(120, this.height - paddingPx * 2);
    this.camera.cx = (bounds.minX + bounds.maxX) * 0.5;
    this.camera.cy = (bounds.minY + bounds.maxY) * 0.5;
    this.camera.zoom = Math.max(
      this.camera.minZoom,
      Math.min(maxZoom, Math.min(usableW / bw, usableH / bh))
    );
    this.camera.clamp();
  }

  getCameraSnapshot(): { cx: number; cy: number; zoom: number; viewBounds: MapBounds } {
    return {
      cx: this.camera.cx,
      cy: this.camera.cy,
      zoom: this.camera.zoom,
      viewBounds: this.camera.getVisibleWorldBounds(this.width, this.height, 0),
    };
  }

  render(
    state: SimState,
    selection: SelectionState,
    hover: HoverState,
    selectedConsistId: string | null,
    rightSafeOffsetPx = 36,
    conflictHighlight?: ConflictHighlight | null,
    contractFocus?: ContractFocusRenderState | null,
    showBlockOverlay = false,
    signalRegionOverride?: SignalSystemId | null,
    highlightedTrip?: Trip | null,
    kickOverlay?: KickOverlay | null,
    blockingId?: string,
    destination?: {id:string; s?:number} | null,
    geos = computeAllGeometries(state),
  ): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    this.ensureWorldBounds(state.map);
    this.updateResolution();
    const compiled = getCompiledEdges(state.map);
    const station = stationPlan(state.map, compiled);
    const port = portPlan(state.map, compiled);
    const occupiedEdges = getOccupiedEdgeIds(state, geos);
    const occupiedNodes = getOccupiedSwitchNodeIds(state, geos);
    // Camera margins are in metres. Keep at least one metre of steelwork
    // overscan, and a screen-sized allowance for labels when zoomed out.
    const margin = Math.max(1, Math.min(32, 64 / this.camera.zoom));
    const viewBounds = this.camera.getVisibleWorldBounds(w, h, margin);

    // 1. Background warm low-saturation ground
    ctx.fillStyle = PALETTE.bgGrass;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    ctx.translate(-this.camera.cx, -this.camera.cy);

    // Occupancy and sectional release change the ballast highlights. No moving
    // stock, animated routes, blades, signal aspects or badges in this layer.
    // A new wheel step invalidates every tile. Rasterize the visible area
    // once during zoom motion and populate reusable tiles at the settled scale.
    const zooming = this.lastGroundZoom !== undefined && this.lastGroundZoom !== this.camera.zoom;
    this.lastGroundZoom = this.camera.zoom;
    const groundKey = JSON.stringify([
      this.camera.zoom, zooming, state.interlockingMode, [...occupiedEdges],
      state.lockedRoutes.map(getRouteLockedEdgeIds),
      selection.kind === 'edge' && selection.id, hover.kind === 'edge' && hover.id,
    ]);
    this.ground.paint(ctx, compiled, groundKey, (pen) => {
      const scenery = (tile: CanvasRenderingContext2D, bounds: MapBounds) => {
        this.drawWorldGrid(tile, bounds, this.camera.zoom);
        drawBasemap(tile, port?.base ?? state.map.basemap, this.camera.zoom, bounds, station?.excluded, port);
        const scenery = station?.scenery ?? state.map.scenery;
        drawScenery(tile, port ? scenery?.filter(o=>!['sc_suehiro_bridge','sc_cem_lbl','sc_cosmo_lbl'].includes(o.id)) : scenery, bounds);
        drawAccess(tile, state.map, compiled, this.camera.zoom, bounds);
        drawBallast(tile, state, compiled, this.camera.zoom, bounds);
        if (port) drawPortGround(tile,port,bounds,this.camera.zoom);
        if (station) drawIsland(tile, station, this.camera.zoom, bounds);
      };
      if (zooming) scenery(pen, viewBounds);
      else this.terrain.paint(pen, compiled, this.camera.zoom, scenery);
      drawTrackSubstructure(pen, state, compiled, occupiedEdges, selection, hover, this.camera.zoom, viewBounds);
    });

    // 3b. F9 debug overlay: alternating track-circuit bands strictly underneath steel rails
    if (showBlockOverlay) {
      drawBlockCircuitBands(ctx, state, compiled, this.camera.zoom, viewBounds);
    }

    // 4. Planned route predictions strictly UNDER steel rails & turnout steelwork
    // 4a. All active external mainline AI train routes (cool teal-slate, pulse when waiting)
    for (const c of state.consists) {
      if (c.dispatched || c.controlMode !== 'external_ai' || !c.activeRoute) continue;
      drawPlannedRoute(ctx, c.activeRoute, compiled, state.simTimeSec, {
        variant: 'external', viewBounds,
        zoom: this.camera.zoom,
        emphasized: selection.kind === 'consist' && selection.id === c.id,
        waiting: c.aiState === 'waiting_signal' || c.aiState === 'waiting_switch',
      });
    }

    // 4b. Selected player shunter planned A* route ribbon (warm amber / steel blue switchback)
    if (selectedConsistId) {
      const selConsist = state.consists.find(
        (c) =>
          c.id === selectedConsistId &&
          !c.dispatched &&
          c.controlMode !== 'external_ai'
      );
      if (selConsist?.activeRoute) {
        drawPlannedRoute(ctx, selConsist.activeRoute, compiled, state.simTimeSec, {
          variant: 'player', viewBounds,
          zoom: this.camera.zoom,
        });
      }
    }

    // 5. Track steelwork (smooth-LOD rails with cutouts, buffers, portals, platform bars, track badges)
    drawTrackSteelwork(ctx, state, compiled, this.camera.zoom, viewBounds,
      selection.kind === 'edge' ? selection.id : undefined, this.distantRails);

    const zoom = this.camera.zoom;
    const selectedTrip = highlightedTrip && state.externalTrains.find((n) => (n.trip?.tripId ?? n.id) === highlightedTrip.tripId);
    const target = selectedTrip?.targetYardEdgeId ?? selectedTrip?.platformEdgeId ??
      highlightedTrip?.stopTimes[1].preferredPlatformEdgeId;
    const locked = target && selectedTrip?.consistId && state.lockedRoutes.some(route =>
      route.consistId === selectedTrip.consistId && getRouteLockedEdgeIds(route).includes(target));
    if (highlightedTrip) {
      ctx.save();
      ctx.strokeStyle = '#a05a35';
      ctx.lineWidth = 2.6 / zoom;
      for (const id of [highlightedTrip.entryPortalNodeId, highlightedTrip.exitPortalNodeId]) {
        const node = buildMapLookups(state.map).nodeMap.get(id);
        if (!node) continue;
        ctx.beginPath();
        ctx.arc(node.pos.x, node.pos.y, 13 / zoom, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    // Platform end marks use the same limits as the stopping controller.
    if (zoom >= 1.4 || highlightedTrip) {
      ctx.save();
      for (const edge of state.map.edges) {
        const focused = edge.id === target;
        if (!focused && (!edge.passengerPlatform || zoom < 1.4)) continue;
        const track = compiled[edge.id];
        if (track.bbox.maxX < viewBounds.minX - 4 || track.bbox.minX > viewBounds.maxX + 4 ||
            track.bbox.maxY < viewBounds.minY - 4 || track.bbox.minY > viewBounds.maxY + 4) continue;
        const limits = platformLimits(state.map, edge.id);
        const lo = limits?.lo ?? 0, hi = limits?.hi ?? track.length;
        ctx.setLineDash(focused && !locked ? [7 / zoom, 4 / zoom] : []);
        ctx.strokeStyle = focused ? locked ? '#f4f5dc' : '#204956' : '#945a45';
        ctx.lineWidth = (focused ? 3 : 1.35) / zoom;
        const side = edge.code.startsWith('M4') ? -1 : 1;
        const point = (s: number, offset: number) => {
          const p = sampleEdge(track, s);
          return { x: p.x - side * offset * Math.sin(p.angle), y: p.y + side * offset * Math.cos(p.angle) };
        };
        const start = point(lo, 1.6), end = point(hi, 1.6);
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        for (let s = lo; s < hi; s += 4) {
          const p = point(s, 2.6);
          ctx.lineTo(p.x, p.y);
        }
        const p = point(hi, 2.6);
        ctx.lineTo(p.x, p.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 6. Switches, crossings & blades
    const switches = drawSwitches(
      ctx,
      state,
      compiled,
      occupiedNodes,
      selection,
      hover,
      this.camera.zoom,
      viewBounds
    );

    // 6b. Phase 3.2g: Kodak 5200 Clearance Posts (警冲标)
    const fouledMap = showBlockOverlay ? getFouledNodeMap(state, geos, compiled) : undefined;
    drawFoulingPosts(
      ctx,
      state,
      compiled,
      fouledMap,
      this.camera.zoom,
      viewBounds,
      showBlockOverlay
    );

    // 7. Signals (live 4-aspect linked display with optional F9 region preview override)
    drawSignals(
      ctx,
      state,
      compiled,
      selection,
      hover,
      this.camera.zoom,
      viewBounds,
      geos,
      signalRegionOverride,
      fouledMap
    );

    // 8. Rolling stock & AI badges (with contract colors & focus pulse)
    const focusColor = contractFocus
      ? getContractColorTag(contractFocus.contractId)
      : null;
    // At network scale the train is a dispatch icon, always above the roofs.
    const drawOverhead = () => {
      if (station) drawStationRoof(ctx, state, geos, viewBounds, compiled, signalRegionOverride ?? state.map.signalSystem);
      if (port) drawPortEquipment(ctx,port,viewBounds,zoom,geos);
    };
    if (zoom < 1.35) drawOverhead();
    const badges: LabelBox[] = [];
    const reserveBadge = (x:number,y:number,width:number,height:number) => {
      const p = this.camera.worldToScreen(x,y,w,h);
      badges.push({...p,w:width*zoom,h:height*zoom});
    };
    this.stockDetail = drawConsists(ctx, state.consists, geos, selection, hover, this.camera.zoom, {
      viewport: {width:w,height:h},
      reserveBadge,
      beforeLabels: (station || port) && zoom >= 1.35 ? drawOverhead : undefined,
      state,
      viewBounds,
      density: this.camera.zoom * this.canvas.width / w,
      parkedLayer: this.distantRails,
      highlightContractId: contractFocus?.contractId ?? null,
      highlightColor: focusColor,
      simTimeSec: state.simTimeSec,
    });

    if (kickOverlay) drawKickOverlay(ctx, kickOverlay, compiled, this.camera.zoom);

    // 8b. External mainline AI route destination badges
    drawExternalRouteBadges(ctx, state, compiled, selection, this.camera.zoom, reserveBadge);

    // 8b2. F9 debug overlay: insulated joints (┴┬) & active locked section labels
    if (showBlockOverlay) {
      drawBlockCircuitAnnotations(ctx, state, compiled, this.camera.zoom, viewBounds);
    }

    // 8c. Contract focus target platform highlights & locked guide arcs
    const freightLabels = new Map<string,string>();
    if (contractFocus) {
      drawContractFocusOverlay(
        ctx,
        state,
        compiled,
        geos,
        contractFocus.contractId,
        contractFocus.locked,
        this.camera.zoom,
        state.simTimeSec,
        freightLabels
      );
    }

    // 9. Active incident pulse markers
    drawIncidentMarkers(ctx, state.incidents, state.simTimeSec);

    // 9a. Phase 3.2i: Deadlock cycle pulsing terracotta dashed outlines & wait links
    if (state.activeDeadlocks && state.activeDeadlocks.length > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.009);
      const z = Math.max(0.35, this.camera.zoom);
      ctx.save();
      for (const cyc of state.activeDeadlocks) {
        const centers: Vec2[] = [];
        for (const cid of cyc.consistIds) {
          const g = geos[cid];
          if (!g || g.vehicleOBBs.length === 0) continue;
          const mid = g.vehicleOBBs[Math.floor(g.vehicleOBBs.length / 2)];
          centers.push({ x: mid.cx, y: mid.cy });
          ctx.strokeStyle = `rgba(212, 96, 78, ${0.62 + 0.35 * pulse})`;
          ctx.lineWidth = Math.max(0.55, 2.4 / z);
          ctx.setLineDash([Math.max(2, 6 / z), Math.max(1.5, 4 / z)]);
          for (const obb of g.vehicleOBBs) {
            ctx.save();
            ctx.translate(obb.cx, obb.cy);
            ctx.rotate(obb.angle);
            ctx.strokeRect(
              -obb.halfLength - 1.1,
              -obb.halfWidth - 1.1,
              (obb.halfLength + 1.1) * 2,
              (obb.halfWidth + 1.1) * 2
            );
            ctx.restore();
          }
        }
        if (centers.length >= 2) {
          ctx.strokeStyle = `rgba(212, 96, 78, ${0.42 + 0.3 * pulse})`;
          ctx.lineWidth = Math.max(0.6, 2.0 / z);
          ctx.setLineDash([Math.max(3, 8 / z), Math.max(2, 5 / z)]);
          ctx.beginPath();
          ctx.moveTo(centers[0].x, centers[0].y);
          for (let i = 1; i < centers.length; i++) {
            ctx.lineTo(centers[i].x, centers[i].y);
          }
          ctx.closePath();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 9b. Transient conflict highlight (3.2s pulsing coral beacon on manual route conflict)
    if (conflictHighlight && performance.now() < conflictHighlight.expiresAtMs) {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.012);
      const alpha = Math.min(1, (conflictHighlight.expiresAtMs - performance.now()) / 500);
      const z = Math.max(0.35, this.camera.zoom);
      ctx.save();
      ctx.globalAlpha = alpha;
      // Conflicting edge highlight band
      if (conflictHighlight.edgeId) {
        const comp = compiled[conflictHighlight.edgeId];
        if (comp && comp.samples.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(comp.samples[0].x, comp.samples[0].y);
          for (let i = 1; i < comp.samples.length; i++) {
            ctx.lineTo(comp.samples[i].x, comp.samples[i].y);
          }
          ctx.strokeStyle = `rgba(227, 87, 66, ${0.38 + 0.32 * pulse})`;
          ctx.lineWidth = Math.max(4.6, 10 / z);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
      }
      // Blocking consist OBB outlines
      if (conflictHighlight.blockingConsistId) {
        const bGeo = geos[conflictHighlight.blockingConsistId];
        if (bGeo) {
          ctx.strokeStyle = `rgba(242, 118, 92, ${0.72 + 0.28 * pulse})`;
          ctx.lineWidth = Math.max(0.55, 2.6 / z);
          for (const obb of bGeo.vehicleOBBs) {
            ctx.save();
            ctx.translate(obb.cx, obb.cy);
            ctx.rotate(obb.angle);
            ctx.strokeRect(
              -obb.halfLength - 0.8,
              -obb.halfWidth - 0.8,
              (obb.halfLength + 0.8) * 2,
              (obb.halfWidth + 0.8) * 2
            );
            ctx.restore();
          }
        }
      }
      // Conflicting node / point pulsing double beacon rings
      const p = conflictHighlight.worldPos;
      const rOuter = Math.max(6, (18 + 10 * pulse) / z);
      const rInner = Math.max(3, (9 + 4 * pulse) / z);
      ctx.strokeStyle = '#E35742';
      ctx.lineWidth = Math.max(0.6, 2.4 / z);
      ctx.beginPath();
      ctx.arc(p.x, p.y, rOuter, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#F5B89A';
      ctx.lineWidth = Math.max(0.45, 1.6 / z);
      ctx.beginPath();
      ctx.arc(p.x, p.y, rInner, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // 9. Kodak 5200 warm film grain + vignette overlay
    drawFilmOverlay(ctx, w, h);

    this.deskBoxes = [...this.hud, ...badges,
      {x:0,y:h-42,w:145,h:42}, {x:w-86,y:0,w:86,h:76}];
    for (const badge of switches) {
      const p = this.camera.worldToScreen(badge.x,badge.y,w,h);
      this.deskBoxes.push({x:p.x-badge.w/2,y:p.y+11,w:badge.w,h:18});
    }
    if (!kickOverlay && highlightedTrip && zoom < 5) {
      const shunter = state.consists.find(c => c.id === selectedConsistId && !c.dispatched);
      if (zoom >= 1.35 && shunter && shunter.id !== blockingId && w > 720 && h > 320) {
        const loco = shunter.vehicles.findIndex(v => v.isLocomotive);
        const pose = geos[shunter.id]?.vehiclePoses[loco];
        if (pose) {
          const { x, y } = this.camera.worldToScreen(pose.x, pose.y, w, h);
          if (x > 120 && x < w && y > 0 && y < h) this.drawDeskLabel(x, y, getShunterDisplayCode(shunter), '#413329', 'west');
        }
      }
      const blocker = blockingId && state.consists.find(c => c.id === blockingId && !c.dispatched);
      if (blocker) {
        const poses = geos[blocker.id]?.vehiclePoses;
        const pose = poses?.[Math.floor(poses.length / 2)];
        if (pose) {
          const { x, y } = this.camera.worldToScreen(pose.x, pose.y, w, h);
          const name = state.externalTrains.find(t => t.consistId === blocker.id)?.trainNumber ?? getShunterDisplayCode(blocker);
          const text = name + '   ' + getEdgeCode(state.map, blocker.chain[0].edgeId);
          if (x < 0 || x > w || y < 0 || y > h) {
            const degrees = Math.atan2(y - h / 2, x - w / 2) / (Math.PI / 4);
            const arrow = '→↘↓↙←↖↑↗'[(Math.round(degrees) + 8) % 8];
            this.drawDeskLabel(w, 0, text + '   ' + arrow, '#252826', 'offscreen');
          } else {
            this.drawDeskLabel(x, y, text + ' · 占用', '#57402c');
          }
        }
      }
    }

    ctx.save();
    this.trackLabels = placeTrackLabels(ctx,state,compiled,geos,{
      width:w, height:h, camera:this.camera, hover, selection, destination,
      planned: highlightedTrip && target && !kickOverlay ?
        {id:target, number:highlightedTrip.trainNumber, locked:!!locked} : undefined,
      freight:freightLabels, exclusions:this.deskBoxes, region:signalRegionOverride,
      previous: hover.kind==='edge' ? this.lastLabel : undefined,
    });
    if (port) drawHarbourNames(ctx,this.camera,w,h,this.trackLabels,this.deskBoxes);
    drawTrackLabels(ctx,this.trackLabels);
    if (destination?.s != null && compiled[destination.id]) {
      const pos = sampleEdge(compiled[destination.id], destination.s);
      const p = this.camera.worldToScreen(pos.x,pos.y,w,h);
      ctx.beginPath();
      ctx.arc(p.x,p.y,6,0,Math.PI*2);
      ctx.strokeStyle='#493927';
      ctx.lineWidth=4;
      ctx.stroke();
      ctx.strokeStyle='#ffcf82';
      ctx.lineWidth=2;
      ctx.stroke();
    }
    ctx.restore();

    // 10. Minimalist scale bar (meters)
    this.drawScaleBar(ctx, w, h);

    // 11. Blueprint North Arrow (for rotated real-world OSM maps)
    if (typeof state.map.northAngleDeg === 'number' && Number.isFinite(state.map.northAngleDeg)) {
      this.drawNorthArrow(ctx, w, state.map.northAngleDeg, rightSafeOffsetPx);
    }
  }

  private drawDeskLabel(x: number, y: number, text: string, color: string, position: 'east' | 'west' | 'offscreen' = 'east'): void {
    const west = position === 'west';
    const offscreen = position === 'offscreen';
    const ctx = this.ctx;
    ctx.save();
    ctx.font = 'bold 12px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    const width = ctx.measureText(text).width + 20;
    const top = offscreen ? 74 : y < this.height - 105 ? y + 32 : Math.max(4, y - 62);
    const margin = !offscreen && top > 44 && top < 104 ? 150 : 6;
    const left = Math.max(4, Math.min(west ? x - width - 32 : x + 32, this.width - width - margin));
    ctx.fillStyle = ctx.strokeStyle = color;
    if (!offscreen) {
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(left + (west ? width - 10 : 10), top + 14);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#eee9db';
      ctx.stroke();
    }
    ctx.beginPath();
    this.deskBoxes.push({x:left, y:top, w:width, h:28});
    ctx.roundRect(left, top, width, 28, 4);
    ctx.fill();
    ctx.fillStyle = '#f5f3e9';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, left + 10, top + 14);
    ctx.restore();
  }

  private drawWorldGrid(
    ctx: CanvasRenderingContext2D,
    viewBounds: MapBounds,
    zoom: number
  ): void {
    const step = zoom < 1.2 ? 200 : zoom < 3.5 ? 50 : 20;
    const minX = Math.floor(viewBounds.minX / step) * step;
    const maxX = Math.ceil(viewBounds.maxX / step) * step;
    const minY = Math.floor(viewBounds.minY / step) * step;
    const maxY = Math.ceil(viewBounds.maxY / step) * step;

    ctx.save();
    ctx.strokeStyle = 'rgba(82, 76, 62, 0.11)';
    ctx.lineWidth = Math.max(0.12, 0.8 / zoom);
    ctx.beginPath();
    for (let x = minX; x <= maxX; x += step) {
      ctx.moveTo(x, minY);
      ctx.lineTo(x, maxY);
    }
    for (let y = minY; y <= maxY; y += step) {
      ctx.moveTo(minX, y);
      ctx.lineTo(maxX, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawScaleBar(
    ctx: CanvasRenderingContext2D,
    _w: number,
    h: number
  ): void {
    const candidates = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    let meters = 50;
    for (const c of candidates) {
      const px = c * this.camera.zoom;
      if (px >= 56 && px <= 140) {
        meters = c;
        break;
      }
    }
    const barPx = meters * this.camera.zoom;
    const x = 18;
    const y = h - 18;

    ctx.save();
    ctx.strokeStyle = 'rgba(46, 40, 34, 0.72)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y);
    ctx.lineTo(x + barPx, y);
    ctx.lineTo(x + barPx, y - 4);
    ctx.stroke();

    ctx.fillStyle = 'rgba(46, 40, 34, 0.82)';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${meters} m`, x + barPx * 0.5, y - 7);
    ctx.restore();
  }

  private drawNorthArrow(
    ctx: CanvasRenderingContext2D,
    w: number,
    northAngleDeg: number,
    rightSafeOffsetPx: number
  ): void {
    const cx = Math.max(40, w - rightSafeOffsetPx - 30);
    const cy = 42;
    const r = 20;
    const rad = (northAngleDeg * Math.PI) / 180;

    ctx.save();
    ctx.translate(cx, cy);

    // Subtle warm blueprint compass dial
    ctx.fillStyle = 'rgba(38, 34, 29, 0.76)';
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(225, 212, 189, 0.45)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Inner crosshair ring
    ctx.rotate(rad);
    ctx.strokeStyle = 'rgba(225, 212, 189, 0.25)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(-r + 4, 0);
    ctx.lineTo(r - 4, 0);
    ctx.moveTo(0, -r + 4);
    ctx.lineTo(0, r - 4);
    ctx.stroke();

    // North blade (warm ochre-red)
    ctx.fillStyle = '#D99B3C';
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(4.2, 2);
    ctx.lineTo(0, -0.8);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#F2E7CE';
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(-4.2, 2);
    ctx.lineTo(0, -0.8);
    ctx.closePath();
    ctx.fill();

    // South blade (muted slate)
    ctx.fillStyle = 'rgba(180, 168, 148, 0.45)';
    ctx.beginPath();
    ctx.moveTo(0, 11);
    ctx.lineTo(3.2, 0.5);
    ctx.lineTo(-3.2, 0.5);
    ctx.closePath();
    ctx.fill();

    // Keep 'N' upright at north rim
    ctx.translate(0, -r + 4.5);
    ctx.rotate(-rad);
    ctx.fillStyle = '#F5EDE0';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 0, -4);

    ctx.restore();
  }

  /**
   * A visible label selects its pin, even when a parallel track runs under the text.
   * Else test hardware, consists and finally the exact foot on the rail.
   */
  hitTest(
    state: SimState,
    sx: number,
    sy: number,
    signalRegionOverride?: SignalSystemId | null
  ): HitResult {
    this.lastLabel = this.trackLabels.find(label=>contains(label,sx,sy));
    if (this.lastLabel) {
      const label=this.lastLabel;
      return {kind:'edge', label:true, id:label.id, edgeS:label.s, worldPos:this.screenToWorld(label.anchor.x,label.anchor.y)};
    }
    const wp = this.screenToWorld(sx, sy);
    const compiled = getCompiledEdges(state.map);
    const lookups = buildMapLookups(state.map);
    for (const facility of state.map.facilities ?? []) {
      if (facility.kind === 'buffer_stop') {
        const edge = lookups.nodeEdges.get(facility.nodeId)?.[0];
        if (!edge) continue;
        const comp = compiled[edge.id];
        const s = edge.fromNodeId === facility.nodeId ? facility.setbackM : comp.length - facility.setbackM;
        const point = sampleEdge(comp, s);
        if (Math.hypot(wp.x - point.x, wp.y - point.y) <= Math.max(1.6, 6 / this.camera.zoom)) {
          return { kind: 'facility', id: facility.id, worldPos: point };
        }
        continue;
      }
      const point = sampleEdge(compiled[facility.edgeId], facility.s);
      if (Math.hypot(wp.x - point.x, wp.y - point.y) <= Math.max(2, 11 / this.camera.zoom)) {
        return { kind: 'facility', id: facility.id, worldPos: point };
      }
    }

    // 1. Switches (O(1) lookup from precomputed static turnout cache)
    const staticCache = getYardTrackStaticCache(state.map, compiled);
    const switchHitRadius = Math.max(1.45, 17 / this.camera.zoom);
    let bestSwitch: { id: string; d: number } | null = null;
    for (const node of state.map.nodes) {
      if (node.kind !== 'switch') continue;
      let d = Math.hypot(wp.x - node.pos.x, wp.y - node.pos.y);
      const st = staticCache.turnouts[node.id];
      if (st) {
        const dStand = Math.hypot(
          wp.x - st.bladesStatic.standPos.x,
          wp.y - st.bladesStatic.standPos.y
        );
        const dFrog = Math.hypot(
          wp.x - st.frog.theoreticalTip.x,
          wp.y - st.frog.theoreticalTip.y
        );
        d = Math.min(d, dFrog * 1.15);
        const standRadius = Math.max(1.48 * st.bladesStatic.standScale, 12 / this.camera.zoom);
        if (dStand <= standRadius) d = Math.min(d, dStand);
      }
      if (d <= switchHitRadius && (!bestSwitch || d < bestSwitch.d)) {
        bestSwitch = { id: node.id, d };
      }
    }
    if (bestSwitch) {
      return { kind: 'switch', id: bestSwitch.id, worldPos: wp };
    }

    // 2. Signals (exact regional anchor left/right + ~16px comfortable hit radius)
    const signalHitRadius = Math.max(3.0, 16 / this.camera.zoom);
    let bestSignal: { id: string; d: number } | null = null;
    for (const sigDef of state.map.signals) {
      const anchor = computeSignalWorldAnchor(
        sigDef,
        compiled,
        signalRegionOverride ?? state.map.signalSystem
      );
      if (!anchor) continue;
      const d = Math.hypot(wp.x - anchor.mastPos.x, wp.y - anchor.mastPos.y);
      if (d <= signalHitRadius && (!bestSignal || d < bestSignal.d)) {
        bestSignal = { id: sigDef.id, d };
      }
    }
    if (bestSignal) {
      return { kind: 'signal', id: bestSignal.id, worldPos: wp };
    }

    // 3. Consists (test exact OBB distance)
    const geos: Record<string, ConsistGeometrySnapshot> = computeAllGeometries(state);
    for (const consist of state.consists) {
      if (consist.dispatched) continue;
      const geo = geos[consist.id];
      if (!geo) continue;
      for (const [vehicleIndex, obb] of geo.vehicleOBBs.entries()) {
        const dx = wp.x - obb.cx;
        const dy = wp.y - obb.cy;
        const cos = Math.cos(-obb.angle);
        const sin = Math.sin(-obb.angle);
        const lx = dx * cos - dy * sin;
        const ly = dx * sin + dy * cos;
        const pad = Math.max(0.8, 5 / this.camera.zoom);
        if (
          Math.abs(lx) <= obb.halfLength + pad &&
          Math.abs(ly) <= obb.halfWidth + pad
        ) {
          return { kind: 'consist', id: consist.id, vehicleIndex, worldPos: wp };
        }
      }
    }

    // 4. Track edges
    let bestEdge: { id: string; d: number; s: number } | null = null;
    const edgeTol = Math.max(3.0, 10 / this.camera.zoom);
    for (const edge of state.map.edges) {
      const candidate = projectOnTrack(compiled[edge.id], wp, bestEdge?.d ?? edgeTol);
      if (candidate && (!bestEdge || candidate.d < bestEdge.d)) bestEdge = candidate;
    }
    if (bestEdge) {
      return {
        kind: 'edge',
        id: bestEdge.id,
        edgeS: bestEdge.s,
        worldPos: wp,
      };
    }

    return { kind: null, id: null, worldPos: wp };
  }
}
