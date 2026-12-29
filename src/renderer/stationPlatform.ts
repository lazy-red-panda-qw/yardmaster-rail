import { siteId } from '../core/yokkaichi';
import { type BasemapBuilding, type CompiledEdge, type ConsistGeometrySnapshot,
  type MapBounds, type SimState, type Vec2, type YardMapData } from '../core';
import { computeSignalWorldAnchor } from './switchGeometry';
import survey from './yokkaichiStation.json';

// Local metres along the north eave. The bridge shares its two landing nodes
// with the measured roof. See tools/trackwork/survey.cjs for the OSM projection.
const origin = survey.shelter.points[0];
const east = survey.shelter.points[3];
const angle = Math.atan2(east.y - origin.y, east.x - origin.x);
const cos = Math.cos(angle), sin = Math.sin(angle);
export function stationPoint(p: Vec2) {
  const dx = p.x - origin.x, dy = p.y - origin.y;
  return { x: dx * cos + dy * sin, y: dy * cos - dx * sin };
}
export function worldPoint(p: Vec2) {
  return { x: origin.x + p.x * cos - p.y * sin, y: origin.y + p.x * sin + p.y * cos };
}
const island = survey.island.points.map(stationPoint);
const canopy = survey.shelter.points.map(stationPoint);
const crossing = survey.bridge.points.map(stationPoint);
const length = canopy[3].x;
const depth = canopy[1].y;
const landing = (crossing[1].x + crossing[2].x) / 2;
const bridgeLength = -(crossing[0].y + crossing[3].y) / 2;
const bridgeWidth = crossing[1].x - crossing[2].x;
const annex = survey.annex.points.map(stationPoint);

function between(a: Vec2, b: Vec2, x: number) {
  return a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
}
function atX(points: Vec2[], x: number) {
  for (let i = 1; i < points.length; i++) {
    if (points[i].x >= x) return between(points[i - 1], points[i], x);
  }
  return points.at(-1)!.y;
}

export interface StationPlan {
  north: Vec2[];
  south: Vec2[];
  excluded: Set<BasemapBuilding>;
  scenery: YardMapData['scenery'];
}
const plans = new WeakMap<Record<string, CompiledEdge>, StationPlan>();

export function stationPlan(map: YardMapData, compiled: Record<string, CompiledEdge>) {
  if (siteId(map) !== survey.id) return;
  const cached = plans.get(compiled);
  if (cached) return cached;
  const line = (code: string) => map.edges.filter(e => e.code === code || e.code.startsWith(code + '-'))
    .flatMap(e => compiled[e.id].samples.map(stationPoint)).sort((a,b) => a.x - b.x);
  const m4 = line('M4'), m6 = line('M6'), m5 = line('M5');
  if (!m4.length || !m6.length || !m5.length || !map.scenery?.some(o => o.id === 'sc_jr_passenger_plat')) return;

  // The independent rail and platform surveys disagree near the notch.
  // Keep the platform outside the widest car plus a small visible gap.
  const gap = 1.65;
  const lower = (x: number) => Math.min(between(island[1], island[2], x), atX(m4,x) - gap);
  const upper = (x: number, notch: boolean) => notch
    ? Math.max(between(island[0],island[5],x), atX(m5,x) + gap)
    : Math.max(between(island[4],island[3],x), atX(m6,x) + gap);
  const north: Vec2[] = [], south: Vec2[] = [];
  const start = Math.max(island[0].x, island[1].x);
  const end = Math.min(island[2].x, island[3].x);
  const step = island[5].x;
  for (const [a,b] of [[start,step],[step,end]]) {
    const n = Math.ceil((b-a)/2);
    for (let i=0;i<=n;i++) {
      const x = a + (b-a)*i/n;
      north.push({x,y:upper(x,b===step)});
      if (a===start || i>0) south.push({x,y:lower(x)});
    }
  }
  // Older built-in maps contain the overhead objects as ground buildings.
  // Match only the surveyed outlines, leaving neighbouring buildings alone.
  const excluded = new Set<BasemapBuilding>();
  for (const b of map.basemap?.buildings ?? []) {
    if (!b.points || b.points.length < 4) continue;
    if ([survey.shelter,survey.bridge,survey.annex].some(way =>
      way.points.slice(0,4).every(p => b.points!.some(q => Math.hypot(p.x-q.x,p.y-q.y)<0.15)))) excluded.add(b);
  }
  const plan = { north,south,excluded,scenery:map.scenery.filter(o => o.id !== 'sc_jr_passenger_plat') };
  plans.set(compiled, plan);
  return plan;
}

type Pen = CanvasRenderingContext2D;
function path(ctx: Pen, points: Vec2[]) {
  ctx.beginPath();
  for (const [i,p] of points.entries()) {
    if (!i) ctx.moveTo(p.x,p.y);
    else ctx.lineTo(p.x,p.y);
  }
  ctx.closePath();
}

function local(ctx: Pen) {
  ctx.save();
  ctx.translate(origin.x,origin.y);
  ctx.rotate(angle);
}
const visible = (b: MapBounds) => b.maxX > -220 && b.minX < 75 && b.maxY > -50 && b.minY < 40;

function coping(ctx: Pen, points: Vec2[], side: number, zoom: number) {
  const strip = (offset: number, width: number, color: string, dash?: number[]) => {
    ctx.beginPath();
    for (let i=0;i<points.length;i++) {
      const p=points[i];
      if (i===0 || p.x===points[i-1].x) ctx.moveTo(p.x,p.y + offset*side);
      else ctx.lineTo(p.x,p.y + offset*side);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash ?? []);
    ctx.stroke();
  };
  strip(.38,.76,'#b3b0a1');
  strip(.08,.14,'#ded9c7');
  if (zoom >= 7) {
    strip(.4,.73,'#76766c',[.025,.975]);
    strip(.63,.09,'#e2e1cf');
    strip(.7,.04,'#807e70');
  }
  strip(.95,.3,'#d7ae52');
  if (zoom >= 12) {
    strip(1.14,.055,'#f7d989');
    strip(.95,.3,'#9d7936',[.02,.28]);
    if (zoom >= 25) for (const row of [.86,.95,1.04]) strip(row,.035,'#ffdf87',[.04,.05]);
  }
}

export function drawIsland(ctx: Pen, plan: StationPlan, zoom: number, view: MapBounds) {
  if (!visible(view)) return;
  local(ctx);
  const perimeter = [...plan.north,...plan.south.slice().reverse()];
  ctx.save();
  ctx.translate(.7,.85);
  path(ctx,crossing);
  ctx.fillStyle='rgba(33,31,27,.32)';
  ctx.fill();
  ctx.restore();
  path(ctx,perimeter);
  ctx.lineJoin='round';
  ctx.lineWidth=.28;
  ctx.strokeStyle='#58554e';
  ctx.stroke();
  ctx.clip();
  ctx.fillStyle='#918d82';
  ctx.fill();
  if (zoom >= 5) {
    ctx.fillStyle='rgba(55,50,40,.27)';
    for (let x=0;x<280;x+=4) ctx.fillRect(island[1].x+x,-6,.028,22);
    ctx.fillRect(-175,depth/2,288,.045);
  }
  coping(ctx,plan.north,1,zoom);
  coping(ctx,plan.south,-1,zoom);
  ctx.setLineDash([]);
  // Cast shadows stay on the pavement. The roof itself is a separate upper pass.
  ctx.fillStyle='rgba(38,37,35,.26)';
  ctx.fillRect(.75,.65,length,depth);
  for (let x=2; x<length; x+=6.5) {
    for (const y of [1.85,depth-1.85]) {
      ctx.fillStyle='#585650';
      ctx.fillRect(x-.24,y-.24,.48,.48);
      ctx.fillStyle='#ddd6c2';
      ctx.fillRect(x-.14,y-.14,.28,.28);
      ctx.fillStyle='#655f51';
      ctx.fillRect(x+.14,y-.11,.55,.22);
    }
  }
  // Section through the stair flight where the overbridge meets the island.
  ctx.fillStyle='#534f45';
  ctx.fillRect(landing-2.4,.4,4.8,5.8);
  for (let j=0;j<17;j++) {
    ctx.fillStyle= j<3 ? '#c6bda6' : '#a49e8d';
    ctx.fillRect(landing-2.18,.64+j*.31,4.36,.25);
  }
  ctx.fillStyle='#d7d3c7';
  ctx.fillRect(landing-.055,.6,.11,5.4);
  // Tactile connection at the stair landing.
  ctx.fillStyle='#d6ae54';
  ctx.fillRect(landing-3,0,.3,depth);
  ctx.fillRect(landing-3,depth/2,1,.3);
  // The island's exposed section carries the station sign and the guiding
  // strip to the narrower bay. Keep them entirely off the running lines.
  if (zoom >= 5) {
    ctx.fillStyle='#635e54';
    ctx.fillRect(-47,3.06,5.3,1.34);
    ctx.fillStyle='#ebe8d8';
    ctx.fillRect(-47,2.91,5.3,1.27);
    ctx.fillStyle='#d87832';
    ctx.fillRect(-47,3.86,5.3,.22);
    ctx.fillStyle='#263834';
    ctx.textBaseline='middle';
    ctx.textAlign='center';
    ctx.font='bold .77px "Yu Gothic","Microsoft YaHei UI",sans-serif';
    ctx.fillText('四日市',-44.35,3.39);
  }
  path(ctx,annex);
  ctx.fillStyle='#73695b';
  ctx.fill();
  ctx.lineWidth=.14;
  ctx.strokeStyle='#d7cbb4';
  ctx.stroke();
  ctx.restore();
}

interface RoofPanel {
  x: number; y: number; w: number; h: number;
  kind: 'bridge' | 'shelter';
}
const bays = 16;
const bayWidth = length / bays;
const bridgeSkew = ((crossing[0].x - crossing[1].x) / crossing[0].y +
  (crossing[3].x - crossing[2].x) / crossing[3].y) / 2;
const bridgeCentre = (y: number) => landing + y * bridgeSkew;

export const roofPanels: RoofPanel[] = [
  ...Array.from({length:bays},(_,i) => ({
    x:i*length/bays, y:0, w:length/bays, h:depth, kind:'shelter' as const,
  })),
  ...Array.from({length:12},(_,i) => ({
    x:bridgeCentre(-(i+.5)*bridgeLength/12)-bridgeWidth/2,
    y:-(i+1)*bridgeLength/12, w:bridgeWidth, h:bridgeLength/12, kind:'bridge' as const,
  })),
];

interface Footprint extends Vec2 { u:number; v:number; a:number; b:number }
function footprints(state: SimState, geos: Record<string,ConsistGeometrySnapshot>) {
  const cars: Footprint[]=[];
  for (const c of state.consists) {
    const geo=geos[c.id];
    if (!geo || c.dispatched) continue;
    for (const [i,p] of geo.vehiclePoses.entries()) {
      const v=c.vehicles[i];
      const margin=v.length/2+v.width;
      const pos=stationPoint(p);
      if (pos.x < -margin || pos.x>length+margin || pos.y < -bridgeLength-margin || pos.y > depth+margin) continue;
      cars.push({...pos, u:Math.cos(p.angle-angle), v:Math.sin(p.angle-angle), a:v.length/2, b:v.width/2});
    }
  }
  return cars;
}

// Test all four separating axes using visual body dimensions, not the
// smaller collision box. The fade outside contact avoids a sudden pop.
export function roofCoverage(state: SimState, geos: Record<string,ConsistGeometrySnapshot>) {
  const cars=footprints(state,geos);
  return roofPanels.map(p => {
    const a=p.w/2, b=p.h/2;
    let gap=Infinity;
    for (const car of cars) {
      const x=car.x-p.x-a, y=car.y-p.y-b, u=Math.abs(car.u), v=Math.abs(car.v);
      const d=Math.max(
        Math.abs(x)-a-u*car.a-v*car.b, Math.abs(y)-b-v*car.a-u*car.b,
        Math.abs(x*car.u+y*car.v)-car.a-u*a-v*b, Math.abs(y*car.u-x*car.v)-car.b-u*b-v*a
      );
      gap=Math.min(gap,d);
    }
    const clear = Math.min(1,Math.max(0,gap/(p.kind==='shelter'?2:1)));
    return { panel:p, overlap:gap<=0, alpha:.18+.82*clear*clear*(3-2*clear) };
  });
}

function paintShelter(ctx: Pen) {
  const bay = bayWidth;
  const slope = ctx.createLinearGradient(0,0,0,depth);
  slope.addColorStop(0,'#746f65');
  slope.addColorStop(.03,'#b1ad9e');
  slope.addColorStop(.48,'#c5c1b4');
  slope.addColorStop(.49,'#e0dbcd');
  slope.addColorStop(.51,'#746e63');
  slope.addColorStop(.54,'#908c82');
  slope.addColorStop(.98,'#7c7a70');
  slope.addColorStop(1,'#504e4a');
  ctx.fillStyle=slope;
  ctx.fillRect(0,0,length,depth);
  for (let i=0;i<bays;i++) {
    const x=i*bay;
    const skylight=i%3===1 || i===0;
    ctx.fillStyle=i%3===0 ? '#6b5a4114' : '#ffffff09';
    ctx.fillRect(x,0,bay,depth);
    if (skylight) {
      for (const y of [.52,depth/2+.29]) {
        ctx.fillStyle='#635f55';
        ctx.fillRect(x+.86,y,1.7,2.82);
        ctx.clearRect(x+.94,y+.09,1.54,2.63);
        ctx.fillStyle='#d8e4dfad';
        ctx.fillRect(x+.94,y+.09,1.54,2.63);
        ctx.fillStyle='#78827f';
        ctx.fillRect(x+1.67,y+.09,.06,2.63);
      }
    }
    ctx.fillStyle='#5b564a9c';
    ctx.fillRect(x,0,.06,depth);
    for (let j=1; j<40; j++) {
      const rib=x+j*bay/40;
      ctx.fillStyle='#473f342d';
      ctx.fillRect(rib,.17,.025,depth-.34);
      ctx.fillStyle='#fff8dd44';
      ctx.fillRect(rib+.03,.17,.028,depth-.34);
    }
    for (const y of [.25,depth-.25]) {
      ctx.fillStyle='#665b4b';
      ctx.fillRect(x+.04,y-.08,.28,.16);
    }
  }
  ctx.fillStyle='#e0dcd0';
  ctx.fillRect(0,depth/2-.10,length,.16);
  ctx.strokeStyle='#474d49';
  ctx.lineWidth=.17;
  ctx.strokeRect(.08,.08,length-.16,depth-.16);
}

function paintBridge(ctx: Pen) {
  const width=bridgeWidth;
  ctx.fillStyle='#625f56';
  ctx.fillRect(0,0,width,bridgeLength);
  for (const side of [0,1]) {
    const x=side*width/2;
    ctx.fillStyle=side ? '#858681' : '#adada2';
    ctx.fillRect(x+.09,0,width/2-.18,bridgeLength);
  }
  for (let y=0; y<bridgeLength; y+=.52) {
    ctx.fillStyle='#635f56';
    ctx.fillRect(.08,y,width-.16,.04);
    ctx.fillStyle='#ddd7c6';
    ctx.fillRect(.08,y+.045,width-.16,.04);
  }
  ctx.fillStyle='#ccc9bc';
  ctx.fillRect(width/2-.1,0,.2,bridgeLength);
  ctx.fillStyle='#484d48';
  ctx.fillRect(0,bridgeLength-.16,width,.16);
}

// Composite each bay once. Drawing individual ribs directly with reduced
// alpha would make their overlaps obscure the vehicle under the bridge.
function sheet(w: number, h: number, paint: (ctx: Pen) => void) {
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(w*32);
  canvas.height=Math.ceil(h*32);
  const pen=canvas.getContext('2d');
  if (!pen) throw Error('无法创建站台屋面');
  pen.scale(canvas.width/w,canvas.height/h);
  paint(pen);
  return canvas;
}
let shelterSheet: HTMLCanvasElement | undefined;
let bridgeSheet: HTMLCanvasElement | undefined;

export function drawStationRoof(ctx: Pen, state: SimState, geos: Record<string,ConsistGeometrySnapshot>,
  view: MapBounds, compiled: Record<string, CompiledEdge>, region = state.map.signalSystem) {
  if (!visible(view)) return;
  const close = ctx.getTransform().a >= 6;
  local(ctx);
  // The game places clickable signal heads at the two eaves. Leave small
  // apertures around the very same anchors used for signal hit testing.
  ctx.beginPath();
  ctx.rect(-2,-bridgeLength-2,length+4,bridgeLength+depth+4);
  for (const sig of state.map.signals) {
    const anchor=computeSignalWorldAnchor(sig,compiled,region);
    if (!anchor) continue;
    const pt=stationPoint(anchor.mastPos);
    if (pt.x < -1 || pt.x > length+1 || pt.y < -bridgeLength-1 || pt.y > depth+1) continue;
    ctx.moveTo(pt.x+1.08,pt.y);
    ctx.arc(pt.x,pt.y,1.08,0,Math.PI*2);
  }
  ctx.clip('evenodd');
  for (const {panel:p,alpha} of roofCoverage(state,geos)) {
    const bridge = p.kind==='bridge';
    ctx.globalAlpha = alpha;
    if (!close) {
      // At station scale corrugations are subpixel. Keep the roof break and
      // translucent panels legible without resampling a detailed sheet.
      if (bridge) {
        ctx.fillStyle='#a5a39a';
        ctx.fillRect(p.x,p.y,p.w,p.h+.02);
        ctx.fillStyle='#75766e';
        ctx.fillRect(p.x+p.w*.5,p.y,p.w*.5,p.h+.02);
      } else {
        ctx.fillStyle='#cdc8b9';
        ctx.fillRect(p.x,0,p.w+.02,p.h/2);
        ctx.fillStyle='#7c7a72';
        ctx.fillRect(p.x,p.h/2,p.w+.02,p.h/2);
        const index=Math.round(p.x/bayWidth);
        if (index%3===1 || index===0) {
          ctx.fillStyle='#a9bdba';
          ctx.fillRect(p.x+.9,.46,1.62,depth-.92);
        }
      }
      continue;
    }
    const canvas = bridge ? (bridgeSheet ??= sheet(bridgeWidth,bridgeLength,paintBridge))
      : (shelterSheet ??= sheet(length,depth,paintShelter));
    const sx = bridge ? 0 : p.x/length * canvas.width;
    const sy = bridge ? (1+p.y/bridgeLength) * canvas.height : 0;
    const sw = bridge ? canvas.width : canvas.width/bays;
    const sh = bridge ? canvas.height/12 : canvas.height;
    if (bridge) {
      ctx.save();
      ctx.translate(bridgeCentre(p.y)-p.w/2,p.y);
      ctx.transform(1, 0, bridgeSkew, 1, 0, 0);
      ctx.drawImage(canvas,sx,sy,sw,sh,0,0,p.w,p.h);
      ctx.restore();
    } else {
      ctx.drawImage(canvas,sx,sy,sw,sh,p.x,p.y,p.w,p.h);
    }
  }
  // Keep the high-level steel edges continuous over the cutaway.
  ctx.globalAlpha=.72;
  ctx.lineWidth=.12;
  ctx.strokeStyle='#474b47';
  for (const side of [-1,1]) {
    ctx.beginPath();
    ctx.moveTo(bridgeCentre(-bridgeLength)+side*bridgeWidth/2,-bridgeLength);
    ctx.lineTo(landing+side*bridgeWidth/2,0);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0,depth/2+side*depth/2);
    ctx.lineTo(length,depth/2+side*depth/2);
    ctx.stroke();
  }
  ctx.restore();
}
