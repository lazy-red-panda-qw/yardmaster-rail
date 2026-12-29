import type { CompiledEdge, MapBounds, SimState, Vec2 } from '../core';
import { activeIndex, routeWeight } from '../core/trackwork';
import { PALETTE } from './palette';
import { bladeThrow, getTrackDetail, heartPose, type Channel, type SteelLine, type TrackDetail } from './trackworkGeometry';

function visible(box: MapBounds, view?: MapBounds) {
  return !view || (box.minX <= view.maxX && box.maxX >= view.minX &&
    box.minY <= view.maxY && box.maxY >= view.minY);
}

function append(ctx: CanvasRenderingContext2D, pts: Vec2[]) {
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
}

export function drawBearers(ctx: CanvasRenderingContext2D, detail: TrackDetail, view?: MapBounds) {
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.beginPath();
  for (const cluster of detail.clusters) {
    if (!visible(cluster.bbox, view)) continue;
    for (const {a, b} of cluster.bearers) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
  }
  ctx.lineWidth = 0.30;
  ctx.strokeStyle = PALETTE.tieShadow;
  ctx.stroke();
  ctx.lineWidth = 0.255;
  ctx.strokeStyle = PALETTE.bearer;
  ctx.stroke();
  ctx.lineWidth = 0.14;
  ctx.strokeStyle = 'rgba(200,165,120,0.14)';
  ctx.stroke();
  ctx.fillStyle = PALETTE.chair;
  for (const cluster of detail.clusters) {
    if (!visible(cluster.bbox, view)) continue;
    for (const p of cluster.seats) ctx.fillRect(p.x - 0.10, p.y - 0.12, 0.20, 0.24);
    // Slide chairs and connecting rods sit below the running faces.
    for (const pair of cluster.blades) {
      const left = pair.straight.sections;
      const right = pair.diverging.sections;
      const pitch = Math.max(1, Math.round(pair.dimensions.bearerPitch * (left.length - 1) /
        (pair.bladeEnd - pair.bladeStart)));
      ctx.lineWidth = 0.16;
      ctx.strokeStyle = '#847969';
      ctx.beginPath();
      for (let i = 1; i < left.length; i += pitch) {
        for (const p of [left[i], right[i]]) {
          const k = 0.29 / p.width;
          ctx.moveTo(p.stock.x, p.stock.y);
          ctx.lineTo(p.stock.x + (p.inner.x - p.outer.x) * k, p.stock.y + (p.inner.y - p.outer.y) * k);
        }
      }
      ctx.stroke();
      ctx.lineWidth = 0.055;
      ctx.strokeStyle = '#3a3934';
      ctx.beginPath();
      ctx.moveTo(left[2].outer.x, left[2].outer.y);
      ctx.lineTo(right[2].outer.x, right[2].outer.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Only the visible channel is widened for subpixel rendering. Move the
// screen-space cut inward as needed, leaving the rail centre untouched.
function mill(ctx: CanvasRenderingContext2D, band: Channel, px: number) {
  const width = Math.max(band.gap, Math.min(2.6, 1 + band.gap * px) / px);
  const protectedRadius = 0.8 / px;
  ctx.beginPath();
  for (let i = 0; i < band.points.length; i++) {
    const p = band.points[i];
    const h = band.head[i];
    const distance = Math.hypot(p.x - h.x, p.y - h.y);
    const k = Math.max(0, width / 2 + protectedRadius - distance) / distance;
    const x = p.x + (p.x - h.x) * k;
    const y = p.y + (p.y - h.y) * k;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.lineWidth = width;
  ctx.stroke();
}

export function drawSteelLayer(
  ctx: CanvasRenderingContext2D, state: SimState, detail: TrackDetail, px: number, view?: MapBounds
) {
  const width = Math.max(detail.dimensions.railHead, 1.15 / px);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  function metal() {
    ctx.strokeStyle = PALETTE.railWeb;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.strokeStyle = PALETTE.railCap;
    ctx.lineWidth = width * 0.62;
    ctx.stroke();
    if (px >= 18) {
      ctx.strokeStyle = PALETTE.machinedFace;
      ctx.lineWidth = width * 0.21;
      ctx.stroke();
    }
  }
  function lines(items: SteelLine[]) {
    for (const item of items) if (visible(item.bbox, view)) append(ctx, item.points);
  }
  // Cast bodies sit under the running faces. Both wheel channels are milled
  // through the entire stack together, independently of the highlighted route.
  for (const cluster of detail.clusters) for (const cross of cluster.crossings) {
    if (!cross.casting || !visible(cluster.bbox, view)) continue;
    ctx.beginPath();
    append(ctx, cross.casting.outline);
    ctx.closePath();
    ctx.fillStyle = '#575f63';
    ctx.fill();
    ctx.lineWidth = .018;
    ctx.strokeStyle = '#9da5a7';
    ctx.stroke();
    for (const p of cross.casting.bolts) {
      ctx.beginPath(); ctx.arc(p.x,p.y,.031,0,2*Math.PI);
      ctx.fillStyle = '#242e32'; ctx.fill();
      ctx.beginPath(); ctx.arc(p.x,p.y,.019,0,2*Math.PI);
      ctx.fillStyle = '#bec5c2'; ctx.fill();
    }
  }
  ctx.beginPath();
  lines(detail.rails);
  for (const cluster of detail.clusters) {
    if (!visible(cluster.bbox, view)) continue;
    lines(cluster.guards);
    lines(cluster.wings);

  }
  metal();

  for (const cluster of detail.clusters) {
    if (!visible(cluster.bbox, view)) continue;
    for (const heart of cluster.hearts) {
      const pose = heartPose(heart, state.switches[heart.nodeId]);
      ctx.beginPath();
      append(ctx, pose.face);
      for (const p of pose.back.reverse()) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.fillStyle = PALETTE.railWeb;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.beginPath();
      append(ctx, pose.center);
      ctx.strokeStyle = PALETTE.tongue;
      ctx.lineWidth = width * .72;
      ctx.stroke();
      ctx.restore();
    }
    ctx.fillStyle = PALETTE.railCap;
    ctx.beginPath();
    for (const cross of cluster.crossings) {
      if (cross.nose.length < 3) continue;
      append(ctx, cross.nose);
      ctx.closePath();
    }
    ctx.fill();
    for (const pair of cluster.blades) {
      const sw = state.switches[pair.nodeId];
      const t = bladeThrow(pair, sw);
      const support = pair.supportRoute === undefined ? 0 : routeWeight(sw, pair.supportRoute);
      for (const leaf of [pair.straight, pair.diverging]) {
        const open = leaf === pair.straight ? t : 1 - t;
        const sections = leaf.sections;
        ctx.beginPath();
        for (const p of sections) {
          ctx.lineTo(p.outer.x + open * p.shift.x + support * (p.supportShift?.x ?? 0),
                     p.outer.y + open * p.shift.y + support * (p.supportShift?.y ?? 0));
        }
        for (let i = sections.length - 1; i >= 0; i--) {
          const p = sections[i];
          ctx.lineTo(p.inner.x + open * p.shift.x + support * (p.supportShift?.x ?? 0),
                     p.inner.y + open * p.shift.y + support * (p.supportShift?.y ?? 0));
        }
        ctx.closePath();
        ctx.fillStyle = PALETTE.railWeb;
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.beginPath();
        for (const p of sections) {
          ctx.lineTo((p.inner.x + p.outer.x) / 2 + open * p.shift.x + support * (p.supportShift?.x ?? 0),
                     (p.inner.y + p.outer.y) / 2 + open * p.shift.y + support * (p.supportShift?.y ?? 0));
        }
        ctx.lineWidth = width * 0.45;
        ctx.strokeStyle = PALETTE.tongue;
        ctx.stroke();
        ctx.restore();
        // At the planed tip a 1 mm edge can vanish during rasterisation.
        // Paint a single hairline before milling, leaving the model intact.
        ctx.strokeStyle = PALETTE.tongue;
        ctx.lineWidth = 1 / px;
        ctx.stroke();
      }
    }
  }
  ctx.globalCompositeOperation = 'destination-out';
  ctx.strokeStyle = '#000';
  ctx.lineCap = 'round';
  for (const cluster of detail.clusters) {
    if (!visible(cluster.bbox, view)) continue;
    for (const band of cluster.channels) {
      if (!visible(band.bbox, view)) continue;
      if (band.kind === 'movingK' && band.nodeId && state.switches[band.nodeId].moving) continue;
      if (band.route !== undefined && band.nodeId && activeIndex(state.switches[band.nodeId]) !== band.route) continue;
      mill(ctx, band, px);
    }
    for (const pair of cluster.blades) {
      const sw = state.switches[pair.nodeId];
      if (sw.moving) continue; // both physical toes are free while in transit
      const route = activeIndex(sw);
      if (pair.branchRoutes.includes(route)) mill(ctx, pair.channels[1], px);
      else if (pair.straightRoutes.includes(route)) mill(ctx, pair.channels[0], px);
    }
  }
  ctx.restore();
}

interface Pool {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  detail?: WeakRef<TrackDetail>;
  key?: string;
}

const pools = new WeakMap<HTMLCanvasElement, Pool>();

export function compositeSteel(
  ctx: CanvasRenderingContext2D, state: SimState, compiled: Record<string, CompiledEdge>, view?: MapBounds
) {
  const target = ctx.canvas;
  let pool = pools.get(target);
  if (!pool) {
    const canvas = document.createElement('canvas');
    const metal = canvas.getContext('2d');
    if (!metal) throw new Error('无法建立钢轨合成层');
    pool = { canvas, ctx: metal };
    pools.set(target, pool);
  }
  const { canvas, ctx: layer } = pool;
  if (canvas.width !== target.width || canvas.height !== target.height) {
    canvas.width = target.width;
    canvas.height = target.height;
    pool.key = undefined;
  }
  const detail = getTrackDetail(state.map, compiled);
  const t = ctx.getTransform();
  let key = [t.a, t.b, t.c, t.d, t.e, t.f].join(',');
  let moving = false;
  for (const sw of Object.values(state.switches)) {
    key += activeIndex(sw);
    moving ||= sw.moving;
  }
  if (moving || pool.key !== key || pool.detail?.deref() !== detail) {
    layer.resetTransform();
    layer.clearRect(0, 0, canvas.width, canvas.height);
    layer.setTransform(t);
    drawSteelLayer(layer, state, detail, Math.hypot(t.a, t.b), view);
    pool.key = moving ? undefined : key;
    if (pool.detail?.deref() !== detail) pool.detail = new WeakRef(detail);
  }
  ctx.save();
  ctx.resetTransform();
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
}
