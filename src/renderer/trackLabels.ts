import { siteId } from '../core/yokkaichi';
import {
  type CompiledEdge, type ConsistGeometrySnapshot, type MapBounds, type SignalSystemId,
  type SimState, type Vec2, getSpottingZones, sampleEdge,
} from '../core';
import { computeSignalWorldAnchor, getYardTrackStaticCache } from './switchGeometry';
import { type Camera } from './camera';
import { type HoverState, type SelectionState } from './trackRenderer';
import { roofPanels, worldPoint } from './stationPlatform';
import survey from './yokkaichiStation.json';

type Pen = CanvasRenderingContext2D;
type Network = Record<string, CompiledEdge>;
export interface LabelBox { x: number; y: number; w: number; h: number }
export type LabelRole = 'main' | 'yard' | 'industry' | 'plan' | 'locked' | 'focus';

export const inks: Record<LabelRole, [string, string]> = {
  main: ['#e2dfcc', '#204747'],
  yard: ['#e2d8c4', '#40382f'],
  industry: ['#eadbc1', '#603c21'],
  plan: ['#164c61', '#effbff'],
  locked: ['#245341', '#f0fff1'],
  focus: ['#ffcf82', '#2b251c'],
};

export interface TrackLabel extends LabelBox {
  id: string;
  code: string;
  role: LabelRole;
  extra: string;
  anchor: Vec2;
  s: number;
  size: number;
  tilt: number;
}

export const contains = (rect: LabelBox, x: number, y: number) =>
  x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;

export function overlaps(a: LabelBox, b: LabelBox, gap = 0) {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap &&
    a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

// Locate the foot on each segment, including straight tracks stored as two
// endpoints. The arc coordinate is also used by precise stop and kick picking.
export function projectOnTrack(track: CompiledEdge, p: Vec2, limit: number) {
  const { bbox: b, samples } = track;
  if (p.x < b.minX-limit || p.x > b.maxX+limit || p.y < b.minY-limit || p.y > b.maxY+limit) return;
  let best;
  let d2 = limit * limit;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i-1], v = samples[i];
    const x = v.x - a.x, y = v.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x-a.x)*x + (p.y-a.y)*y) / (x*x + y*y || 1)));
    const d = (p.x-a.x-t*x)**2 + (p.y-a.y-t*y)**2;
    if (d <= d2) {
      best = { id: track.edge.id, s: a.s + (v.s-a.s)*t, d: Math.sqrt(d) };
      d2 = d;
    }
  }
  return best;
}

// Clip by the four viewport planes and keep the longest connected visible
// arc. This avoids putting a label on a chord outside a hairpin.
export function visibleArc(track: CompiledEdge, box: MapBounds) {
  const { bbox, samples } = track;
  if (bbox.minX > box.maxX || bbox.maxX < box.minX || bbox.minY > box.maxY || bbox.maxY < box.minY) return;
  if (bbox.minX >= box.minX && bbox.maxX <= box.maxX && bbox.minY >= box.minY && bbox.maxY <= box.maxY)
    return { lo: 0, hi: track.length };
  let lo = 0, hi = -1;
  let best;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i-1], b = samples[i], dx = b.x-a.x, dy = b.y-a.y;
    if ((!dx && (a.x < box.minX || a.x > box.maxX)) || (!dy && (a.y < box.minY || a.y > box.maxY))) continue;
    const start = Math.max(0, dx ? ((dx > 0 ? box.minX : box.maxX)-a.x)/dx : 0,
      dy ? ((dy > 0 ? box.minY : box.maxY)-a.y)/dy : 0);
    const end = Math.min(1, dx ? ((dx > 0 ? box.maxX : box.minX)-a.x)/dx : 1,
      dy ? ((dy > 0 ? box.maxY : box.minY)-a.y)/dy : 1);
    if (start >= end) continue;
    const from = a.s + (b.s-a.s)*start;
    if (from > hi + 1e-6) lo = from;
    hi = a.s + (b.s-a.s)*end;
    if (!best || hi-lo > best.hi-best.lo) best = { lo, hi };
  }
  return best;
}

interface Options {
  width: number;
  height: number;
  camera: Camera;
  selection: SelectionState;
  hover: HoverState;
  planned?: { id: string; number: string; locked: boolean };
  destination?: {id:string; s?:number} | null;
  freight: ReadonlyMap<string, string>;
  exclusions: LabelBox[];
  region?: SignalSystemId | null;
  previous?: TrackLabel;
}

const font = (size: number) => 'bold ' + size + 'px Consolas, "Microsoft YaHei UI", monospace';
const detailFont = '600 12px "Segoe UI", "Microsoft YaHei UI", sans-serif';
const widths = new Map<string, number>();
function measure(ctx: Pen, text: string, face: string) {
  const key = face + text;
  let value = widths.get(key);
  if (value === undefined) {
    ctx.font = face;
    value = Math.ceil(ctx.measureText(text).width);
    if (widths.size >= 512) widths.clear();
    widths.set(key, value);
  }
  return value;
}

export function placeTrackLabels(ctx: Pen, state: SimState, compiled: Network,
  geos: Record<string, ConsistGeometrySnapshot>, opt: Options): TrackLabel[] {
  const { width, height, camera, hover, selection, planned } = opt;
  const { zoom } = camera;
  const project = (p: Vec2) => camera.worldToScreen(p.x,p.y,width,height);
  const inside = (p: Vec2, pad: number) => p.x >= -pad && p.x <= width+pad && p.y >= -pad && p.y <= height+pad;
  const reserved = opt.exclusions.slice();
  const add = (p: Vec2, w: number, h: number) => {
    if (inside(p, Math.max(w,h))) reserved.push({ x:p.x-w/2, y:p.y-h/2, w, h });
  };
  const switches = getYardTrackStaticCache(state.map, compiled).turnouts;
  for (const n of state.map.nodes) {
    if (n.kind !== 'switch' && n.kind !== 'buffer') continue;
    const p = project(n.pos);
    if (!inside(p, 64 + 8*zoom)) continue;
    if (n.kind === 'buffer') { add(p,12,12); continue; }
    add(p,28,28);
    const turn = switches[n.id];
    if (turn?.bladesStatic.standScale) {
      const size = Math.max(18, 3.2 * zoom * turn.bladesStatic.standScale);
      add(project(turn.bladesStatic.standPos),size,size);
    }
  }
  for (const sig of state.map.signals) {
    const a = computeSignalWorldAnchor(sig,compiled,opt.region ?? state.map.signalSystem);
    if (a) add(project(a.mastPos), Math.max(21,zoom*2.1), Math.max(21,zoom*2.1));
  }
  for (const f of state.map.facilities ?? []) {
    if (f.kind !== 'buffer_stop') add(project(sampleEdge(compiled[f.edgeId],f.s)),22,22);
  }
  // When zoomed out an entire siding may fit under a single train marker.
  // Keep the text clear in all cases. Only a priority pin may land on the train.
  const obstructions=reserved.length;
  for (const snap of Object.values(geos)) {
    for (const o of snap.vehicleOBBs) {
      const u=Math.abs(Math.cos(o.angle)), v=Math.abs(Math.sin(o.angle));
      add(project({x:o.cx,y:o.cy}), (o.halfLength*u+o.halfWidth*v)*zoom*2.2+5,
        (o.halfLength*v+o.halfWidth*u)*zoom*2.2+5);
    }
  }
  if (siteId(state.map)===survey.id) for (const p of roofPanels) {
    const mid=worldPoint({x:p.x+p.w/2,y:p.y+p.h/2});
    add(project(mid),(p.w+p.h*.13)*zoom,(p.h+p.w*.13)*zoom);
  }

  const view = camera.getVisibleWorldBounds(width,height,0);
  const zones = getSpottingZones(state.map);
  const candidates = [];
  for (const e of state.map.edges) {
    const t=compiled[e.id], arc=visibleArc(t,view);
    if (!arc) continue;
    const dest = opt.destination?.id===e.id ? opt.destination : undefined;
    const focus = !!dest || (hover.kind==='edge' && hover.id===e.id) || (selection.kind==='edge' && selection.id===e.id);
    const plan = planned?.id===e.id ? planned : undefined;
    const job = opt.freight.get(e.id);
    const zone=zones.get(e.id);
    const pixels=(arc.hi-arc.lo)*zoom;
    const main=e.trackType==='mainline';
    const lead=e.trackType==='lead';
    const priority=focus || plan || job;
    if (!priority) {
      if (state.map.id==='trackwork_proving_ground' && zoom<1.65) continue;
      if (lead && zoom<1.25 && pixels<96) continue;
      if (pixels<(zone?22:lead?94:68)) continue;
      if (zoom<1.2 && !zone && !e.passengerPlatform && pixels<140) continue;
    }
    const score = hover.id===e.id ? 100 : dest ? 99 : focus ? 95 : plan ? 90 : job ? 85 : zone ? 80 :
      e.passengerPlatform ? 70 : main ? 60 : lead ? 30 : 50;
    const role:LabelRole = focus ? 'focus' : plan ? (plan.locked?'locked':'plan') :
      job || zone ? 'industry' : main ? 'main' : 'yard';
    const targetNote = dest && (dest.s==null ? '目的地' : '定点 '+dest.s.toFixed(0)+' m');
    const extra = targetNote ?? (plan ? plan.number + (plan.locked?' · 已锁闭':' · 计划') : job ??
      (zone && (zoom>=5 || focus) ? zone.parallelCars+' 位 · '+Math.floor(zone.spotMaxS-zone.spotMinS)+' m' : ''));
    candidates.push({t,arc,role,extra,score,zone,dest,important:!!priority || !!zone});
  }
  candidates.sort((a,b)=>b.score-a.score || b.t.length-a.t.length);
  const result: TrackLabel[]=[];
  const size=zoom<3.5 ? 12 : zoom<10 ? 13 : 14;
  const budget = Math.max(7, Math.floor(width*height/(zoom<1.35?50000:zoom<3?32000:29500)));
  const occupied=(rect:LabelBox) => reserved.some(b=>overlaps(rect,b,3));
  const pinBlocked=(p:LabelBox) => {
    for(let i=0;i<obstructions;i++) {
      const rect=reserved[i];
      if (overlaps(rect,p,0) && (zoom>=1.35 || i<opt.exclusions.length ||
          Math.hypot(rect.x+rect.w/2-p.x-2,rect.y+rect.h/2-p.y-2)<6)) return true;
    }
    return result.some(tag=>overlaps(tag,p,2) || Math.hypot(tag.anchor.x-p.x-2,tag.anchor.y-p.y-2)<7);
  };
  for (const {t,arc,role,extra,zone,dest,important} of candidates) {
    if (!important && result.length>=budget) break;
    const {code,id}=t.edge;
    const prior = opt.previous?.id===id ? opt.previous : undefined;
    if (prior && hover.id===id && !dest && prior.size===size && !occupied(prior) &&
        (!prior.extra || prior.extra===extra)) {
      const pin=project(sampleEdge(t,prior.s));
      // Keep the exact mouse target on hover. A camera move invalidates it.
      if (Math.hypot(pin.x-prior.anchor.x,pin.y-prior.anchor.y)<.01 &&
          prior.x+prior.w<width && prior.y+prior.h<height) {
        result.push({...prior,role,tilt:0});
        reserved.push(prior);
        continue;
      }
    }
    const anchor = zone ? (zone.spotMinS+zone.spotMaxS)/2 : t.length/2;
    const span=arc.hi-arc.lo;
    const positions = dest?.s != null ? [dest.s] : [prior?.s,anchor, ...[.5,.32,.68,.18,.82,.41,.59,.09,.91].map(a=>arc.lo+span*a)];
    const codeWidth=measure(ctx,code,font(size))+14;
    let placed:TrackLabel | undefined;
    const variants = extra ? [extra,''] : [''];
    for (let pass=0;pass<variants.length*(important ? 2 : 1);pass++) {
      const detail=variants[pass%variants.length];
      const overTrain=pass>=variants.length;
      const w=codeWidth+(detail ? measure(ctx,detail,detailFont)+17 : 0);
      const plain=!detail && role!=='focus' && role!=='plan' && role!=='locked';
      const offsets = important ? [1,-1,2,-2,3,-3,4,-4] : [1,-1,2,-2];
      for (const s of positions) {
        if (s==null || s<arc.lo || s>arc.hi) continue;
        const pt=sampleEdge(t,s), dot=project(pt);
        if (!inside(dot,-3)) continue;
        const pin={x:dot.x-2,y:dot.y-2,w:4,h:4};
        if (overTrain ? pinBlocked(pin) : occupied(pin)) continue;
        const up = Math.cos(pt.angle)>=0 ? 1 : -1;
        const dx=Math.sin(pt.angle)*up,dy=-Math.cos(pt.angle)*up;
        const tilt=plain && Math.abs(dx)<.42 ? Math.asin(dx) : 0;
        const h=detail?24:Math.ceil(20+Math.abs(tilt)*(w-14));
        // At yard scale print the identifier on the line first. Near
        // the rails keep the steel readable and label along the shoulder.
        const onLine=plain && zoom<8 && !overTrain;
        for (const offset of onLine ? [0,...offsets] : offsets) {
          const gap=overTrain ? Math.max(22,zoom*2.1) : Math.max(4,zoom*1.15);
          // Distance to the rectangle boundary along this normal. A diagonal
          // leader must finish outside the tag, even for a long description.
          const radius=Math.min(w/(2*Math.abs(dx)),h/(2*Math.abs(dy)));
          const distance=Math.sign(offset)*(gap+radius+(Math.abs(offset)-1)*16);
          const x=Math.round(dot.x+dx*distance-w/2);
          const y=Math.round(dot.y+dy*distance-h/2);
          const box={x,y,w,h};
          if (x<5 || x+w>width-5 || y<5 || y+h>height-5 || occupied(box)) continue;
          const lineBox={x:Math.min(dot.x,x+w/2),y:Math.min(dot.y,y+h/2),
            w:Math.abs(x+w/2-dot.x),h:Math.abs(y+h/2-dot.y)};
          if (result.some(other=>overlaps(other,lineBox,1)) || opt.exclusions.some(b=>overlaps(b,lineBox,1))) continue;
          placed={...box,id,code,role,extra:detail,anchor:dot,s,size,tilt};
          reserved.push(box,pin,lineBox);
          result.push(placed);
          break;
        }
        if (placed) break;
      }
      if (placed) break;
    }
  }
  return result;
}

// Geographic captions stay visually secondary to actionable track IDs.
const landmarks = [
  {x:-695, y:682, dx:-1, dy:0, name:'末広橋梁', sub:'千歳運河'},
  {x:758, y:46, dx:-1, dy:0, name:'コスモ石油', sub:'四日市製油所'},
  {x:-63, y:848, dx:1, dy:-1, name:'太平洋セメント', sub:'四日市出荷センター'},
];

export function drawHarbourNames(ctx:Pen,camera:Camera,width:number,height:number,
  labels:TrackLabel[],hud:LabelBox[]) {
  ctx.save();
  ctx.textBaseline='middle';
  ctx.textAlign='center';
  ctx.lineJoin='round';
  for(const place of landmarks) {
    const p=camera.worldToScreen(place.x,place.y,width,height);
    const x=Math.round(Math.max(78,Math.min(width-78,p.x+place.dx*102))), y=Math.round(p.y+place.dy*47);
    if (p.x<0 || p.x>width || Math.abs(p.x+place.dx*102-x)>63) continue;
    const box={x:x-70,y:y-14,w:140,h:42};
    if (box.x<5 || box.y<5 || box.x+box.w>width-5 || box.y+box.h>height-5 ||
        hud.some(o=>overlaps(o,box,4)) || labels.some(o=>overlaps(o,box,5))) continue;
    ctx.strokeStyle='#e5dcc7';
    ctx.fillStyle='#354744';
    ctx.lineWidth=3;
    ctx.font='bold 15px "Yu Gothic UI", "Microsoft YaHei UI", sans-serif';
    ctx.strokeText(place.name,x,y);
    ctx.fillText(place.name,x,y);
    if (camera.zoom>=1.15) {
      ctx.font='600 12px "Yu Gothic UI", "Microsoft YaHei UI", sans-serif';
      ctx.strokeText(place.sub,x,y+18);
      ctx.fillText(place.sub,x,y+18);
    }
  }
  ctx.restore();
}

export function drawTrackLabels(ctx: Pen, labels: TrackLabel[]) {
  ctx.save();
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  for (const label of labels) {
    const {x,y,w,h,anchor,code,role,size,extra}=label;
    const [fill,text]=inks[role];
    const selected=role==='focus' || role==='plan' || role==='locked';
    const rim=role==='focus' ? '#493927' : '#f3ecd8';
    const codeWidth=measure(ctx,code,font(size))+14;
    if (!selected) {
      const cx=x+w/2,cy=y+h/2;
      ctx.save();
      if (Math.hypot(anchor.x-cx,anchor.y-cy)>4) {
        ctx.beginPath();
        ctx.moveTo(anchor.x,anchor.y);
        ctx.lineTo(cx,cy);
        ctx.lineWidth=1;
        ctx.strokeStyle=text;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(anchor.x,anchor.y,1.8,0,Math.PI*2);
        ctx.fillStyle=text;
        ctx.fill();
      }
      ctx.translate(cx,cy);
      ctx.rotate(label.tilt);
      ctx.lineJoin='round';
      ctx.strokeStyle=fill;
      ctx.fillStyle=text;
      const print=(value:string,px:number,face:string)=>{
        ctx.font=face;
        ctx.lineWidth=3.2;
        ctx.strokeText(value,px,.5);
        ctx.fillText(value,px,.5);
      };
      print(code,(codeWidth-w)/2,font(size));
      if (extra) print(extra,codeWidth/2,detailFont);
      ctx.restore();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(anchor.x,anchor.y);
    ctx.lineTo(x+w/2,y+h/2);
    ctx.strokeStyle=rim;
    ctx.lineWidth=3;
    ctx.stroke();
    ctx.strokeStyle=fill;
    ctx.lineWidth=1.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(anchor.x,anchor.y,3,0,Math.PI*2);
    ctx.fillStyle=fill;
    ctx.fill();
    ctx.lineWidth=1.2;
    ctx.strokeStyle=rim;
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(x+.5,y+.5,w-1,h-1,4);
    ctx.fillStyle=fill;
    ctx.fill();
    ctx.lineWidth=1.4;
    ctx.strokeStyle=rim;
    ctx.stroke();
    ctx.fillStyle=text;
    ctx.font=font(size);
    ctx.fillText(code,x+codeWidth/2,y+h/2+.5);
    if (extra) {
      ctx.fillStyle=text;
      ctx.globalAlpha=.5;
      ctx.fillRect(x+codeWidth,y+5,1,h-10);
      ctx.globalAlpha=1;
      ctx.font=detailFont;
      ctx.fillText(extra,x+(codeWidth+w)/2,y+h/2);
    }
  }
  ctx.restore();
}
