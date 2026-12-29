import type { connectionGeometry } from '../rolling-stock/connections';
import { paintBody } from './paintBody';
import { StampAtlas, stampSpec } from './stampAtlas';
import { boxBounds, describeCar, detailLevel, paints, type Stamp } from './vehicleMaterials';

type Surface = HTMLCanvasElement | ImageBitmap;
const atlas = new StampAtlas<Surface>();
export const vehicleAtlasStats = () => atlas.stats;

function image(spec: Stamp, lod: 1 | 2, density: number) {
  const target = stampSpec(spec, lod, density);
  const bitmap = atlas.get(target, (w, h) => {
    const surface = typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(w, h) : document.createElement('canvas');
    surface.width = w;
    surface.height = h;
    const pen = surface.getContext('2d');
    if (!pen) throw new Error('无法创建车辆印章');
    if (spec.shellWidth) {
      // Retain subpixel body boundaries for widths like 2.918 m. Crop the
      // transparent fractional pixel at the far edges at composite time.
      pen.scale(target.scale, target.scale);
      pen.translate(spec.length / 2, spec.width / 2);
    } else {
      pen.translate(w / 2, h / 2);
      pen.scale(w / target.length, h / target.width);
    }
    paintBody(pen, spec, lod === 2);
    // An immutable bitmap avoids re-synchronising the source context on each drawImage.
    return 'transferToImageBitmap' in surface ? surface.transferToImageBitmap() : surface;
  });
  return { bitmap, scale: target.scale };
}

export interface EndState {
  connected: boolean;
  pipe: boolean;
  joint?: ReturnType<typeof connectionGeometry>;
}

const european = new Set(['DB_BR185','DB_BR294','DB_IC_COACH','EAOS','FALNS','HBBINS','SGNS','ZACNS']);

function drawEnd(ctx: CanvasRenderingContext2D, edge: number, gap: number,
  end: EndState, charging: boolean, fine: boolean, car: Parameters<typeof describeCar>[0]) {
  const { joint } = end;
  const buffers = car.modelId && european.has(car.modelId);
  const depth = joint ? Math.hypot(joint.dx, joint.dy) : end.connected || car.dimensions ? gap : 0.71 * gap;
  if (joint) {
    ctx.save();
    ctx.translate(edge, 0);
    ctx.rotate(Math.atan2(joint.dy, joint.dx));
  }
  const base = joint ? 0 : edge;
  ctx.fillStyle = paints.ink;
  if (buffers) {
    ctx.fillRect(base,-0.032,depth,0.064);
    if (fine) ctx.fillRect(base+depth*0.66,-0.057,depth*0.34,0.114);
  } else {
    ctx.fillRect(base, -0.083, depth, 0.166);
  }
  if (fine && !buffers) {
    ctx.fillRect(base + depth * 0.52, -0.148, depth * 0.48, 0.296);
    ctx.fillStyle = '#999384';
    ctx.fillRect(base + depth * 0.61, -0.115, depth * 0.35, end.connected ? 0.21 : 0.11);
  }
  if (joint) ctx.restore();
  ctx.fillStyle = '#3a3732';
  // These links sit below the end plate. Buffers meet on either side of
  // the screw coupling on conventional European stock.
  if (buffers) {
    for (const side of [-1,1]) {
      const y = side * 0.875;
      const dx = joint ? joint.dx + y * joint.nx : gap;
      const dy = joint ? joint.dy + y * (joint.ny - 1) : 0;
      ctx.strokeStyle = '#464639';
      ctx.lineWidth = 0.135;
      ctx.beginPath();
      ctx.moveTo(edge - 0.08, y);
      ctx.lineTo(edge + dx, y + dy);
      ctx.stroke();
      ctx.fillRect(edge + dx - 0.056, y + dy - 0.162, 0.056, 0.324);
    }
  }
  if (!fine) return;
  for (const side of [-1, 1]) {
    const y = side * 0.45;
    ctx.strokeStyle = '#292724';
    ctx.lineWidth = 0.065;
    ctx.beginPath();
    ctx.moveTo(edge - 0.07, y);
    if (end.pipe && joint) {
      ctx.quadraticCurveTo(edge + joint.dx / 2, y * 0.83, edge + joint.dx + y * joint.nx, joint.dy + y * joint.ny);
    } else if (end.pipe) ctx.quadraticCurveTo(edge + gap / 2, y * 0.83, edge + gap, y);
    else ctx.quadraticCurveTo(edge + gap, y * 1.2, edge + 0.06, y * 1.74);
    ctx.stroke();
    ctx.fillStyle = end.pipe ? charging ? paints.ochre : '#91a298' : '#be6948';
    ctx.fillRect(edge - 0.06, y - 0.059, 0.12, 0.118);
  }
}

export function drawBody(ctx: CanvasRenderingContext2D, car: Parameters<typeof describeCar>[0] & {
  color: string; isLocomotive: boolean;
}, front: EndState, rear: EndState, gap: number, zoom: number, density: number, charging: boolean, weight = 1) {
  const lod = detailLevel(zoom);
  const { length, width } = car;
  const a = length / 2, b = width / 2;
  const opacity = ctx.globalAlpha;
  if (weight < 1) {
    // Overlap the two layers during the fade so rails don't shine through.
    ctx.globalAlpha = opacity * (1 - weight * weight);
    ctx.fillStyle = car.color;
    ctx.beginPath();
    ctx.roundRect(-a, -b, length, width, 0.3);
    ctx.fill();
    ctx.strokeStyle = paints.ink;
    ctx.lineWidth = Math.max(0.07, 1 / zoom);
    ctx.stroke();
    if (car.isLocomotive) {
      ctx.fillStyle = paints.paper;
      const sign = car.flipped ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(sign * (a - 0.33), 0);
      ctx.lineTo(sign * (a - 2.15), -0.94);
      ctx.lineTo(sign * (a - 2.15), 0.94);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.globalAlpha = opacity;
    if (weight === 0) return;
    ctx.globalAlpha = opacity * weight * (2 - weight);
  }
  const { stamp, reverse, boxes } = describeCar(car, !front.connected, !rear.connected);
  const texture = lod === 2 ? 2 : 1;
  const shell = image(stamp, texture, density);
  drawEnd(ctx, a, gap, front, charging, lod === 2, car);
  ctx.save();
  ctx.rotate(Math.PI);
  drawEnd(ctx, a, gap, rear, charging, lod === 2, car);
  ctx.restore();
  ctx.save();
  if (reverse) ctx.rotate(Math.PI);
  if (lod >= 1) {
    // Only the side sill casts a contact shadow. Leave the web openings clear.
    ctx.fillStyle = '#33251b30';
    const shadowInset = car.dimensions && stamp.cab ? 0.72 : 0.07;
    ctx.fillRect(-a + 0.07, b - 0.05, length - 0.07 - shadowInset, 0.14);
    ctx.fillStyle = '#33251b18';
    ctx.fillRect(-a + 0.12, b + 0.09, length - 0.17 - shadowInset, 0.054);
  }
  if (stamp.shellWidth) {
    ctx.drawImage(shell.bitmap, 0, 0, length * shell.scale, width * shell.scale, -a, -b, length, width);
  } else {
    ctx.drawImage(shell.bitmap, -a, -b, length, width);
  }
  for (let i = 0; i < boxes.length; i++) {
    const box = boxBounds(length, width, boxes.length, i, car.modelId);
    ctx.drawImage(image(boxes[i], texture, density).bitmap, box.x, box.y, box.length, box.width);
  }
  ctx.restore();
  ctx.globalAlpha = opacity;
}
