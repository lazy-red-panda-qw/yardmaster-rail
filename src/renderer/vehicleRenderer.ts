import { connectionGeometry } from '../rolling-stock/connections';
import { bogieInset, couplerReach } from '../rolling-stock/geometry';
import {
  Consist, type MapBounds,
  ConsistContractBadge,
  ConsistGeometrySnapshot,
  IncidentRecord,
  SimState,
  Vehicle,
  blockColors, resolveVehicleSpec, getConsistContractBadges, isRollingAway, PIPE_KPA, AIR_HOLD_SEC, CUT_SEC,
} from '../core';
import { drawBody } from './rollingStockLayer';
import { describeCar, textureWeight } from './vehicleMaterials';
import type { ViewportLayer } from './viewportLayer';
import { PALETTE, TURNOUT_DETAIL_ZOOM } from './palette';
import { HoverState, SelectionState } from './trackRenderer';

function roundRectPath(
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

export interface DrawConsistsOptions {
  beforeLabels?: () => void;
  reserveBadge?: (x:number,y:number,width:number,height:number) => void;
  state?: SimState;
  viewBounds?: MapBounds;
  parkedLayer?: ViewportLayer;
  density?: number;
  viewport?: { width:number; height:number };
  highlightContractId?: string | null;
  highlightColor?: string | null;
  simTimeSec?: number;
}

function formatOrdShortTag(badges: ConsistContractBadge[]): string | null {
  if (badges.length === 0) return null;
  return badges.length > 1 ? `${badges[0].code}+${badges.length - 1}` : badges[0].code;
}

// The vehicle's long axis can be nearly parallel to a viewport edge. Testing
// a radius of half the length would include several neighbouring tracks.
function inView(v: Vehicle, p: { x: number; y: number; angle: number }, view: MapBounds, zoom: number) {
  const cos = Math.abs(Math.cos(p.angle)), sin = Math.abs(Math.sin(p.angle));
  const margin = Math.max(0.9, 18 / zoom);
  const dx = (v.length * cos + v.width * sin) / 2 + margin;
  const dy = (v.length * sin + v.width * cos) / 2 + margin;
  return p.x + dx >= view.minX && p.x - dx <= view.maxX && p.y + dy >= view.minY && p.y - dy <= view.maxY;
}

// Very old saves predate model IDs and per-car cab ends. Obtain the model
// from the same regional catalog as the physics, without editing the save.
export function vehicleForPainting(c: Consist, i: number, state?: SimState) {
  let v = c.vehicles[i];
  if (!v.modelId && state) {
    const spec = resolveVehicleSpec(v, state);
    if (spec.kind === v.kind) v = { ...v, modelId: spec.modelId };
  }
  if (!v.unitRole && v.modelId === 'JRC_KIHA75' && c.vehicles.length % 2 === 0 &&
      c.vehicles.every(car => car.modelId === v.modelId)) {
    return { ...v, unitRole: 'cab' as const, flipped: i % 2 === 1 };
  }
  return v;
}

// At close range the distant rail surface is idle. Reuse it for stationary
// bodies only. Live shoes, warnings, hover, progress and consists stay separate.
function paintParked(
  ctx: CanvasRenderingContext2D, consists: Consist[], geos: Record<string, ConsistGeometrySnapshot>,
  zoom: number, options: DrawConsistsOptions, selection: SelectionState, hover: HoverState,
  weights: Map<string,number>
) {
  const { parkedLayer, viewBounds, state, density } = options;
  if (!parkedLayer || !viewBounds || !state || !density || options.highlightContractId) return;
  const visible = new Map<Consist, number[]>();
  const revision: unknown[] = ['stock', zoom];
  for (const c of consists) {
    if ((selection.kind === 'consist' && selection.id === c.id) ||
        (hover.kind === 'consist' && hover.id === c.id)) continue;
    if (weights.get(c.id) !== 1 || c.dispatched || c.speed || c.activeRoute || c.portalExit || c.charging || c.pendingCut ||
        c.kick || c.derailed || !geos[c.id]) continue;
    const poses = geos[c.id].vehiclePoses;
    for (let i = 0; i < poses.length; i++) {
      const v = vehicleForPainting(c, i, state), p = poses[i];
      if (v.servicing || v.loadingProgress || v.kickVented || !inView(v, p, viewBounds, zoom) ||
          geos[c.id].vehicleOutDistM[i] > 0) continue;
      if (!visible.has(c)) visible.set(c, []);
      visible.get(c)!.push(i);
      revision.push([p.x, p.y, p.angle, v.length, v.width, v.code, v.loadState, v.massTons, v.cargoLoaded,
        v.destinationBlockId, v.sequenceIndex, v.destinationHint, i === 0, i === poses.length - 1,
        poses[i - 1], poses[i + 1], c.vehicles[i - 1]?.kickVented, c.vehicles[i + 1]?.kickVented, describeCar(v, i === 0, i === poses.length - 1)]);
    }
  }
  if (!visible.size) return;
  parkedLayer.paint(ctx, state.map, JSON.stringify(revision), (pen) => {
    for (const [c, indices] of visible) for (const i of indices) {
      drawSingleVehicle(pen, vehicleForPainting(c, i, state), geos[c.id].vehiclePoses, false, false, false, c, i, density, zoom);
    }
  });
  return visible;
}

export function drawConsists(
  ctx: CanvasRenderingContext2D,
  consists: Consist[],
  geos: Record<string, ConsistGeometrySnapshot>,
  selection: SelectionState,
  hover: HoverState,
  zoom: number,
  options?: DrawConsistsOptions
): Map<string,number> {
  const beforeLabels = options?.beforeLabels;
  const labels: (() => void)[] | undefined = beforeLabels ? [] : undefined;
  const simTimeSec = options?.simTimeSec ?? 0;
  const pulse = 0.5 + 0.5 * Math.sin(simTimeSec * 4.8);
  const hlContractId = options?.highlightContractId ?? null;
  const hlColor = options?.highlightColor ?? null;
  const weights = new Map<string,number>();
  const width = options?.viewport?.width ?? ctx.canvas.clientWidth;
  const height = options?.viewport?.height ?? ctx.canvas.clientHeight;
  for (const c of consists) {
    if (!c.dispatched) weights.set(c.id, textureWeight(c.vehicles,zoom,width,height));
  }
  const parked = zoom >= TURNOUT_DETAIL_ZOOM && options
    ? paintParked(ctx, consists, geos, zoom, options, selection, hover, weights) : undefined;

  for (const consist of consists) {
    if (consist.dispatched) continue;
    const geo = geos[consist.id];
    if (!geo) continue;

    const isSelected = selection.kind === 'consist' && selection.id === consist.id;
    const isHovered = hover.kind === 'consist' && hover.id === consist.id;
    const badges = options?.state ? getConsistContractBadges(options.state, consist.id) : [];
    const isContractMatch = Boolean(
      hlContractId && badges.some((b) => b.contractId === hlContractId)
    );

    // Panoramic dispatch capsule LOD for wide-area maps (zoom < 1.35)
    if (zoom < 1.35) {
      drawDistantConsistCapsule(
        ctx,
        consist,
        geo,
        isSelected,
        isHovered,
        zoom,
        badges,
        isContractMatch ? hlColor : null,
        pulse,
        options?.reserveBadge
      );
      continue;
    }

    // Draw each vehicle body (with smooth 0..18m alpha fade past virtual portal boundaries)
    for (let i = 0; i < consist.vehicles.length; i++) {
      const v = vehicleForPainting(consist, i, options?.state);
      const pose = geo.vehiclePoses[i];
      const view = options?.viewBounds;
      if (view && !isHovered && !inView(v, pose, view, zoom)) continue;
      const outDist = geo.vehicleOutDistM[i] ?? 0;
      if (outDist >= 18) continue;
      const alpha = outDist <= 0 ? 1 : Math.max(0, 1 - outDist / 18);
      const carHighlight =
        hlColor &&
        (v.contractId === hlContractId ||
          (consist.controlMode === 'external_ai' && isContractMatch && v.isLocomotive))
          ? hlColor
          : null;
      ctx.save();
      ctx.globalAlpha = alpha;
      if (!parked?.get(consist)?.includes(i)) drawSingleVehicle(
        ctx,
        v,
        geo.vehiclePoses,
        isSelected,
        isHovered,
        consist.derailed,
        consist, i, options?.density ?? zoom,
        zoom,
        carHighlight,
        pulse,
        weights.get(consist.id)
      );
      if (isHovered && hover.vehicleIndex === i && v.destinationBlockId) {
        ctx.save();
        ctx.translate(pose.x, pose.y + v.width);
        ctx.scale(1 / zoom, 1 / zoom);
        const hint = v.code + ' · ' + ((v.sequenceIndex ?? 0) + 1) + ' ' + v.destinationBlockId;
        ctx.font = '600 12px monospace';
        const width = ctx.measureText(hint).width + 14;
        ctx.fillStyle = '#3b332c';
        ctx.fillRect(-width / 2, 9, width, 21);
        ctx.fillStyle = '#f2e1c4';
        ctx.textAlign = 'center';
        ctx.fillText(hint, 0, 24);
        ctx.restore();
      }
      if (!v.isLocomotive && consist.securementState === 'chocked' && zoom >= 2.5) {
        const front = i === 0 || consist.vehicles[i - 1].isLocomotive;
        const back = i === consist.vehicles.length - 1 || consist.vehicles[i + 1].isLocomotive;
        ctx.translate(pose.x, pose.y);
        ctx.rotate(pose.angle);
        const size = Math.max(0.62, 5.5 / zoom);
        for (const sign of [1, -1]) {
          if (!(sign > 0 ? front : back)) continue;
          const x = sign * (v.length / 2 - bogieInset(v));
          for (const side of [1, -1]) {
            const y = side * v.width / 2;
            ctx.fillStyle = '#dfa452';
            ctx.strokeStyle = '#503e30';
            ctx.lineWidth = 1.2 / zoom;
            ctx.beginPath();
            ctx.moveTo(x, y - side * size * 0.22);
            ctx.lineTo(x + sign * size * 1.25, y + side * size * 0.68);
            ctx.lineTo(x, y + side * size * 0.68);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // Floating status badge above consist centroid (fade out as entire train leaves portal)
    if (geo.vehiclePoses.length) {
      const midIdx = Math.floor(geo.vehiclePoses.length / 2);
      const anchor = geo.vehiclePoses[midIdx];
      const midOut = geo.vehicleOutDistM[midIdx] ?? 0;
      const view = options?.viewBounds;
      const pad = 6 + 180 / zoom;
      if (anchor && view && (anchor.x < view.minX - pad || anchor.x > view.maxX + pad ||
          anchor.y < view.minY - pad || anchor.y > view.maxY + pad)) continue;
      if (anchor && midOut < 16) {
        const label = () => {
          ctx.save();
          ctx.globalAlpha = midOut <= 0 ? 1 : Math.max(0, 1 - midOut / 16);
          // Keep the consist caption off the car-level load and service strips.
          const scale = Math.min(1, 5.5 / zoom);
          const y = anchor.y - (consist.vehicles.some((car) => car.servicing) ? 6 : 3) * (1 - scale);
          ctx.translate(anchor.x, y);
          ctx.scale(scale, scale);
          drawConsistBadge(
            ctx,
            consist,
            0,
            0,
            isSelected,
            badges,
            isContractMatch ? hlColor : null,
            simTimeSec,
            (x0,y0,w,h) => options?.reserveBadge?.(anchor.x+x0*scale,y+y0*scale,w*scale,h*scale)
          );
          ctx.restore();
        };
        if (labels) labels.push(label);
        else label();
      }
    }
  }
  if (labels && beforeLabels) {
    beforeLabels();
    for (const paint of labels) paint();
  }
  return weights;
}

function drawSingleVehicle(
  ctx: CanvasRenderingContext2D,
  v: Vehicle,
  poses: ConsistGeometrySnapshot['vehiclePoses'],
  isSelected: boolean,
  isHovered: boolean,
  isDerailed: boolean,
  consist: Consist, index: number, density: number,
  zoom: number,
  contractHighlightColor?: string | null,
  pulse = 0.5,
  weight = 1
): void {
  const { x, y, angle } = poses[index];
  const hl = v.length * 0.5;
  const hw = v.width * 0.5;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  // Soft pulsing contract focus outline (Kodak 5200 drafting color)
  if (contractHighlightColor) {
    ctx.save();
    roundRectPath(ctx, -hl - 0.58, -hw - 0.58, v.length + 1.16, v.width + 1.16, 0.55);
    ctx.strokeStyle = contractHighlightColor;
    ctx.lineWidth = Math.max(0.58, 2.2 / Math.max(0.5, zoom));
    ctx.globalAlpha = 0.58 + 0.36 * pulse;
    ctx.stroke();
    ctx.restore();
  }

  function end(step: -1 | 1) {
    const neighbor = consist.vehicles[index + step];
    const cutting = consist.pendingCut;
    const separating = cutting && (step === 1 ? cutting.left : cutting.right) === v.id;
    const joint = neighbor && weight > 0
      ? connectionGeometry(v, poses[index], neighbor, poses[index + step], step) : undefined;
    return { joint, connected: !!neighbor, pipe: !!neighbor && !v.kickVented && !neighbor.kickVented && !separating };
  }
  drawBody(ctx, v, end(-1), end(1), couplerReach(v), zoom, density, !!consist.charging, weight);

  if (isDerailed || isSelected || isHovered) {
    ctx.strokeStyle = isDerailed ? PALETTE.signalRed : isSelected ? PALETTE.selectionCream : '#EAE2D0';
    ctx.lineWidth = Math.max(0.04, 1.6 / zoom);
    const inset = ctx.lineWidth / 2;
    roundRectPath(ctx, -hl + inset, -hw + inset, v.length - inset * 2, v.width - inset * 2, 0.28);
    ctx.stroke();
  }
  if (Math.cos(angle) < 0) ctx.rotate(Math.PI);
  const block = v.sequenceIndex;
  if (block != null) {
    const depth = Math.max(0.12, 2.1 / zoom);
    ctx.fillStyle = '#292623';
    ctx.fillRect(-hl + 0.32, -hw, v.length - 0.64, depth + 1 / zoom);
    ctx.fillStyle = blockColors[block % blockColors.length];
    ctx.fillRect(-hl + 0.39, -hw, v.length - 0.78, depth);
  }
  const compact = v.width * zoom < 32 && !isHovered;
  // A single shunter already has an overhead nameplate. Keep the roof free.
  if (zoom >= 4.2 && !(compact && consist.vehicles.length === 1 && v.isLocomotive)) {
    const destination = v.destinationBlockId ? ((block ?? 0) + 1) + ' ' + v.destinationBlockId : '';
    const label = compact ? destination || v.destinationHint || v.code
      : destination ? v.code + ' · ' + destination
      : v.destinationHint ? v.code + ' → ' + v.destinationHint : v.code;
    const px = Math.min(17, Math.max(10, zoom * 0.36)) / zoom;
    const ly = weight * Math.max(0,hw - px * 0.76);
    ctx.font = 'bold ' + px + 'px Consolas, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = Math.min(v.length - 0.8, ctx.measureText(label).width + px * 1.5);
    ctx.fillStyle = '#292623';
    ctx.fillRect(-w / 2, ly - px * 0.76, w, px * 1.52);
    ctx.fillStyle = '#faf0d9';
    ctx.fillText(label, 0, ly, w * 0.94);
    if (v.loadState && zoom >= 6 && !compact) {
      const tag = v.loadState.toUpperCase() + (v.massTons == null ? '' : '  ' + v.massTons.toFixed(1) + 't');
      const labelW = Math.min(v.length - 0.6, ctx.measureText(tag).width + px * 1.4);
      ctx.fillStyle = v.cargoLoaded ? '#385348' : '#534c42';
      ctx.fillRect(-labelW / 2, hw, labelW, px * 1.45);
      ctx.fillStyle = '#fff3dc';
      ctx.fillText(tag, 0, hw + px * 0.72, labelW * 0.94);
    }
  }
  if (v.contractId && (v.loadingProgress ?? 0) > 0 && v.loadingProgress! < 1) {
    const width = v.length * 0.86;
    const height = Math.max(0.11, 4 / zoom);
    ctx.fillStyle = '#382f25';
    ctx.fillRect(-width / 2 - 1 / zoom, -hw - height * 1.5 - 1 / zoom, width + 2 / zoom, height + 2 / zoom);
    ctx.fillStyle = v.servicing ? v.service === 'load' ? '#86b291' : '#e3ac5f' : '#af9c80';
    ctx.fillRect(-width / 2, -hw - height * 1.5, width * v.loadingProgress!, height);
  }
  ctx.restore();
}

function drawDistantConsistCapsule(
  ctx: CanvasRenderingContext2D,
  consist: Consist,
  geo: ConsistGeometrySnapshot,
  isSelected: boolean,
  isHovered: boolean,
  zoom: number,
  badges: ConsistContractBadge[],
  highlightColor: string | null,
  pulse: number,
  reserve?: DrawConsistsOptions['reserveBadge']
): void {
  const poses = geo.vehiclePoses;
  if (poses.length === 0) return;

  const isExternal = consist.controlMode === 'external_ai';
  const hasLoco = consist.vehicles.some((v) => v.isLocomotive);
  const isWaiting =
    consist.aiState === 'waiting_signal' ||
    consist.aiState === 'waiting_switch' ||
    consist.aiState === 'waiting_obstacle' ||
    Boolean(consist.holdSignal);
  const bodyColor = consist.derailed
    ? PALETTE.signalRed
    : isExternal
      ? '#5FA3A0'
      : '#D99B3C';
  const capW = Math.max(4.5, 7.5 / Math.max(0.25, zoom));
  const outlineW = Math.max(0.8, 1.5 / Math.max(0.25, zoom));

  const visiblePts = poses.filter((_, i) => (geo.vehicleOutDistM[i] ?? 0) < 18);
  if (visiblePts.length === 0) return;
  const first = visiblePts[0];
  const last = visiblePts[visiblePts.length - 1];
  const mid = visiblePts[Math.floor(visiblePts.length / 2)];
  const spanDist = Math.hypot(last.x - first.x, last.y - first.y);
  const minHalfSpan = Math.max(5.5, 9.5 / Math.max(0.25, zoom));

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawSpine = () => {
    ctx.beginPath();
    if (spanDist >= minHalfSpan) {
      ctx.moveTo(visiblePts[0].x, visiblePts[0].y);
      for (let i = 1; i < visiblePts.length; i++) {
        ctx.lineTo(visiblePts[i].x, visiblePts[i].y);
      }
    } else {
      const ang = mid.angle;
      ctx.moveTo(mid.x - Math.cos(ang) * minHalfSpan, mid.y - Math.sin(ang) * minHalfSpan);
      ctx.lineTo(mid.x + Math.cos(ang) * minHalfSpan, mid.y + Math.sin(ang) * minHalfSpan);
    }
  };

  if (highlightColor) {
    ctx.save();
    drawSpine();
    ctx.strokeStyle = highlightColor;
    ctx.lineWidth = capW + outlineW * 5.2;
    ctx.globalAlpha = 0.45 + 0.35 * pulse;
    ctx.stroke();
    ctx.restore();
  }

  drawSpine();
  ctx.strokeStyle = isSelected ? PALETTE.selectionCream : isHovered ? '#EFE8D8' : '#24201C';
  ctx.lineWidth = capW + outlineW * 2;
  ctx.stroke();

  drawSpine();
  ctx.strokeStyle = bodyColor;
  ctx.lineWidth = capW;
  ctx.stroke();

  for (let i = 0; i < poses.length; i++) {
    const v = consist.vehicles[i];
    if ((geo.vehicleOutDistM[i] ?? 0) >= 18) continue;
    if (v.sequenceIndex == null && !v.isLocomotive && !v.servicing) continue;
    const pose = poses[i];
    ctx.save();
    ctx.translate(pose.x, pose.y);
    ctx.rotate(pose.angle);
    if (v.sequenceIndex != null) {
      ctx.fillStyle = blockColors[v.sequenceIndex % blockColors.length];
      ctx.fillRect(-v.length / 2, -capW / 2, v.length, capW * 0.38);
    }
    if (v.isLocomotive) {
      ctx.fillStyle = '#3d372d';
      ctx.fillRect((v.flipped ? -1 : 1) * v.length * 0.31 - outlineW / 2, -capW / 2, outlineW, capW);
    }
    if (v.servicing) {
      ctx.fillStyle = '#37322b';
      ctx.fillRect(-v.length / 2, capW / 2, v.length, outlineW * 2);
      ctx.fillStyle = '#c9ddac';
      ctx.fillRect(-v.length / 2, capW / 2, v.length * (v.loadingProgress ?? 0), outlineW * 2);
    }
    ctx.restore();
  }
  // Status indicator dot on capsule centroid
  const dotR = Math.max(2.6, 4.4 / Math.max(0.25, zoom));
  if (isWaiting || consist.derailed || isSelected) {
    ctx.fillStyle = consist.holdSignal
      ? '#E0A44E'
      : isWaiting || consist.derailed
        ? '#E35742'
        : PALETTE.selectionCream;
    ctx.beginPath();
    ctx.arc(mid.x, mid.y, dotR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1E1A16';
    ctx.lineWidth = Math.max(0.5, 1.0 / Math.max(0.25, zoom));
    ctx.stroke();
  }

  // Crisp screen-scaled short label above active, selected, or contract-linked consists
  const showLabel =
    isRollingAway(consist) ||
    isSelected ||
    isHovered ||
    isWaiting ||
    consist.derailed ||
    isExternal ||
    hasLoco ||
    badges.length > 0 ||
    Boolean(highlightColor);
  if (showLabel) {
    const zEff = Math.max(0.25, zoom);
    const fontPx = 10;
    const fontWorld = fontPx / zEff;
    ctx.font = `700 ${fontWorld}px "Inter", "Noto Sans SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const shortName = consist.name.split(' ')[0];
    const ordTag = formatOrdShortTag(badges);
    let text = consist.holdSignal ? `扣·${shortName}` : shortName;
    if (ordTag) {
      if (isExternal) {
        text = `${consist.holdSignal ? '扣·' : ''}干线·${shortName} [${ordTag}]`;
      } else if (!hasLoco) {
        text = `[${ordTag}] ${shortName}·${consist.vehicles.length}节`;
      } else {
        text = `${consist.holdSignal ? '扣·' : ''}${shortName} [${ordTag}]`;
      }
    }
    if (consist.charging) text += ' · 试风 ' + Math.floor(consist.pipePressureKpa ?? 0);
    if (consist.airUntilSec != null) text += ' · 余风';
    if (consist.securementState === 'chocked') text += ' · 鞋';
    if (isRollingAway(consist)) text = '溜逸告警 · ' + shortName;
    const padX = 4.5 / zEff;
    const dotGap = badges.length > 0 ? 7.5 / zEff : 0;
    const boxH = 14 / zEff;
    const tw = ctx.measureText(text).width + padX * 2 + dotGap;
    const ly = mid.y - capW * 0.9 - boxH * 0.72;
    const bx = mid.x - tw * 0.5;
    reserve?.(bx,ly-boxH*.5,tw,boxH);
    roundRectPath(ctx, bx, ly - boxH * 0.5, tw, boxH, boxH * 0.35);
    ctx.fillStyle = isRollingAway(consist) ? (pulse > 0.5 ? '#9c5137' : '#72412d') : isWaiting || consist.derailed ? 'rgba(148, 52, 42, 0.92)' : 'rgba(34, 30, 26, 0.88)';
    ctx.fill();
    ctx.strokeStyle = highlightColor ?? (isSelected ? PALETTE.selectionCream : bodyColor);
    ctx.lineWidth = Math.max(0.45, (highlightColor ? 1.5 : 0.9) / zEff);
    ctx.stroke();

    if (badges.length > 0) {
      ctx.fillStyle = badges[0].colorHex;
      ctx.beginPath();
      ctx.arc(bx + padX + 2.4 / zEff, ly, 2.5 / zEff, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#F5EDE0';
    ctx.fillText(text, mid.x + dotGap * 0.5, ly + fontWorld * 0.05);
  }

  ctx.restore();
}

function drawConsistBadge(
  ctx: CanvasRenderingContext2D,
  consist: Consist,
  x: number,
  y: number,
  isSelected: boolean,
  badges: ConsistContractBadge[],
  highlightColor: string | null,
  now: number,
  reserve: NonNullable<DrawConsistsOptions['reserveBadge']>
): void {
  const isExternal = consist.controlMode === 'external_ai';
  const hasLoco = consist.vehicles.some((v) => v.isLocomotive);
  const ordTag = formatOrdShortTag(badges);
  const coreName = ordTag
    ? isExternal
      ? `干线·${consist.name} [${ordTag}]`
      : !hasLoco
        ? `[${ordTag}] ${consist.name} · ${consist.vehicles.length}节`
        : `${consist.name} [${ordTag}]`
    : isExternal
      ? `干线 · ${consist.name}`
      : consist.name;

  let badgeText = coreName;
  let badgeBg = isExternal ? 'rgba(52, 74, 92, 0.84)' : 'rgba(46, 41, 35, 0.78)';
  let border = highlightColor
    ? highlightColor
    : isSelected
      ? PALETTE.selectionCream
      : isExternal
        ? 'rgba(130, 168, 198, 0.72)'
        : 'rgba(180, 168, 150, 0.45)';

  if (consist.derailed) {
    badgeText = `⚠ ${coreName} · 脱轨`;
    badgeBg = 'rgba(166, 52, 38, 0.92)';
    border = '#F2C1B8';
  } else if (consist.holdSignal) {
    badgeText = `⛔ 扣车 · ${coreName}`;
    badgeBg = 'rgba(142, 74, 32, 0.92)';
    border = PALETTE.routeAmber;
  } else if (consist.aiState === 'waiting_signal') {
    badgeText = `● 等待信号 · ${coreName}`;
    badgeBg = 'rgba(148, 52, 42, 0.9)';
    border = highlightColor ?? PALETTE.signalRed;
  } else if (consist.aiState === 'waiting_switch') {
    badgeText = `⑂ 等待道岔 · ${coreName}`;
    badgeBg = 'rgba(156, 108, 42, 0.9)';
    border = highlightColor ?? PALETTE.routeAmber;
  } else if (consist.aiState === 'waiting_obstacle') {
    badgeText = `■ 瞭望停车 · ${coreName}`;
    badgeBg = 'rgba(156, 78, 46, 0.92)';
    border = highlightColor ?? '#E2A26E';
  } else if (consist.aiState === 'reversing') {
    badgeText = `↺ 换向中 · ${coreName}`;
    badgeBg = 'rgba(68, 104, 124, 0.9)';
    border = highlightColor ?? PALETTE.routeReverse;
  } else if (consist.aiState === 'coupling') {
    badgeText = `⇆ 连挂接近 · ${coreName}`;
    badgeBg = 'rgba(72, 108, 76, 0.9)';
  } else if (!isSelected && !highlightColor && consist.aiState === 'idle') {
    // Keep idle un-selected cuts visually quiet
    badgeBg = 'rgba(46, 41, 35, 0.56)';
  }

  let progress = 0;
  if (!consist.derailed) {
    const remaining = (until: number) => Math.max(0, until - now);
    if (isRollingAway(consist)) {
      badgeText = '溜逸告警 · ' + (Math.abs(consist.speed) * 3.6).toFixed(1) + ' km/h';
      badgeBg = Math.sin(now * 5) > 0 ? '#935039' : '#6f3c31';
      border = '#ecb363';
    } else if (consist.pendingCut) {
      progress = 1 - remaining(consist.pendingCut.finish) / CUT_SEC;
      badgeText = '关塞门 · 摘钩 ' + remaining(consist.pendingCut.finish).toFixed(1) + ' s';
    } else if (consist.charging) {
      progress = (consist.pipePressureKpa ?? 0) / PIPE_KPA;
      badgeText = '试风 ' + Math.floor(progress * PIPE_KPA) + '/500 kPa';
    } else if (consist.airUntilSec != null) {
      progress = remaining(consist.airUntilSec) / AIR_HOLD_SEC;
      badgeText = '余风 ' + Math.ceil(remaining(consist.airUntilSec)) + ' s · 未打鞋';
    } else if (consist.securementState === 'unsecured') badgeText = coreName + ' · 未防溜';
    if (consist.dragWarning) badgeText = '强拖擦伤 · ' + badgeText;
  }
  ctx.save();
  ctx.font = '600 2.35px "Inter", "Noto Sans SC", sans-serif';
  const dotGap = badges.length > 0 ? 2.2 : 0;
  const tw = ctx.measureText(badgeText).width + 3.2 + dotGap;
  const bx = x - tw * 0.5;
  const by = y - 6.3;
  reserve(bx,by,tw,3.8);

  roundRectPath(ctx, bx, by, tw, 3.8, 1.0);
  ctx.fillStyle = badgeBg;
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = highlightColor ? 0.38 : isSelected ? 0.35 : 0.2;
  ctx.stroke();

  if (badges.length > 0) {
    ctx.fillStyle = badges[0].colorHex;
    ctx.beginPath();
    ctx.arc(bx + 1.9, by + 1.9, 0.72, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#F3ECE0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, x + dotGap * 0.5, by + 1.95);
  if (progress > 0) {
    ctx.fillStyle = '#d7a45a';
    ctx.fillRect(bx + 0.8, by + 3.5, (tw - 1.6) * progress, 0.38);
  }
  ctx.restore();
}

export function drawIncidentMarkers(
  ctx: CanvasRenderingContext2D,
  incidents: IncidentRecord[],
  simTimeSec: number
): void {
  for (const inc of incidents) {
    if (inc.resolved) continue;
    const pulse = 0.5 + 0.5 * Math.sin(simTimeSec * 6);
    ctx.save();
    ctx.translate(inc.pos.x, inc.pos.y);
    ctx.strokeStyle = PALETTE.signalRed;
    ctx.lineWidth = 0.65;
    ctx.globalAlpha = 0.35 + pulse * 0.55;
    ctx.beginPath();
    ctx.arc(0, 0, 5 + pulse * 3.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 1;
    ctx.fillStyle = PALETTE.signalRed;
    ctx.beginPath();
    ctx.arc(0, 0, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFF';
    ctx.font = '700 2.8px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', 0, 0.15);
    ctx.restore();
  }
}
