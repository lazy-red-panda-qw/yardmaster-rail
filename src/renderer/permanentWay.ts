import { siteId } from '../core/yokkaichi';
import { sampleEdge, type CompiledEdge, type MapBounds, type Pose, type TrackEdge,
  type Vec2, type YardMapData } from '../core';
import { TURNOUT_DETAIL_ZOOM } from './palette';
import { trackDimensions } from './trackStandards';

type Pen = CanvasRenderingContext2D;
type Network = Record<string, CompiledEdge>;

// Turnout timbers retain their own dimensions.
const cnMain = { top:3.4, foot:3.4 + 2*.30*1.75, sleeper:2.6 };
const cnYard = { top:2.9, foot:2.9 + 2*.25*1.5, sleeper:2.55 };
const jp = { top:2 + 2*.35, foot:3.55, sleeper:2 };

export function bedProfile(map: YardMapData, edge: TrackEdge) {
  if (trackDimensions(map).gauge === 1.067) return jp;
  return edge.trackType === 'mainline' ? cnMain : cnYard;
}

const paths = new WeakMap<CompiledEdge, Path2D>();
function trace(track: CompiledEdge) {
  const old = paths.get(track);
  if (old) return old;
  const path = new Path2D();
  const [first,...rest] = track.samples;
  path.moveTo(first.x,first.y);
  for (const p of rest) path.lineTo(p.x,p.y);
  paths.set(track,path);
  return path;
}

// A seamless patch of fractured stones. World coordinates, not the viewport
// or the tile counter, fix its phase. Both scales share the same pixels.
let texture: HTMLCanvasElement | undefined;
function crushedStone() {
  if (texture) return texture;
  const canvas = document.createElement('canvas');
  const size = canvas.width = canvas.height = 384;
  const pen = canvas.getContext('2d');
  if (!pen) throw Error('无法创建碎石材质');
  let seed = 7493;
  const random = () => {
    seed = Math.imul(seed,1664525) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
  const tones = ['#74695e','#857f78','#ada497','#827363','#70685e','#918981','#a39888','#655f58'];
  pen.fillStyle = '#6a6158';
  pen.fillRect(0,0,size,size);
  for (let i=0;i<10500;i++) {
    const x=random()*size, y=random()*size, r=1.65+random()*3.15;
    const tilt=random()*Math.PI;
    const color=tones[Math.floor(random()*tones.length)];
    const pts=[[-r,-r*.15],[-r*.4,-r*.61],[r*.5,-r*.66],[r,r*.1],[r*.23,r*.72],[-r*.7,r*.54]];
    for (const dx of x<6 ? [0,size] : x>size-6 ? [0,-size] : [0]) {
      for (const dy of y<6 ? [0,size] : y>size-6 ? [0,-size] : [0]) {
        pen.save();
        pen.translate(x+dx,y+dy);
        pen.rotate(tilt);
        pen.fillStyle=color;
        pen.beginPath();
        for (const [a,b] of pts) pen.lineTo(a,b);
        pen.closePath();
        pen.fill();
        pen.fillStyle='rgba(249,238,218,.32)';
        pen.beginPath();
        pen.moveTo(-r,-r*.15); pen.lineTo(-r*.4,-r*.61); pen.lineTo(r*.5,-r*.66);
        pen.lineTo(r*.12,-r*.21); pen.fill();
        pen.restore();
      }
    }
  }
  texture=canvas;
  return canvas;
}

const patterns = new Map<number, CanvasPattern>();
function aggregate(ctx: Pen, pixelsPerMetre: number) {
  const hit=patterns.get(pixelsPerMetre);
  if (hit) return hit;
  const pattern=ctx.createPattern(crushedStone(),'repeat');
  if (!pattern) throw Error('碎石材质平铺失败');
  pattern.setTransform(new DOMMatrix().scale(1/pixelsPerMetre));
  patterns.set(pixelsPerMetre,pattern);
  return pattern;
}

const within = (b: MapBounds, p: Vec2, pad=6) =>
  p.x >= b.minX-pad && p.x <= b.maxX+pad && p.y >= b.minY-pad && p.y <= b.maxY+pad;

export function drawRoadbed(ctx: Pen, map: YardMapData, compiled: Network, zoom: number, view?: MapBounds) {
  const narrow = trackDimensions(map).gauge === 1.067;
  const visible = map.edges.flatMap(e => {
    const line = compiled[e.id], b = line.bbox;
    if (view && (b.maxX<view.minX-8 || b.minX>view.maxX+8 || b.maxY<view.minY-8 || b.minY>view.maxY+8)) return [];
    return [{path:trace(line), bed:narrow ? jp : bedProfile(map,e), main:e.trackType==='mainline'}];
  });
  if (!visible.length) return;
  ctx.save();
  ctx.lineCap='butt';
  ctx.lineJoin='round';
  // Draw every slope before any crown so adjoining track beds merge.
  for (const {path,bed} of visible) {
    ctx.lineWidth=bed.foot+.58;
    ctx.strokeStyle='#948676';
    ctx.stroke(path);
  }
  for (const {path,bed} of visible) {
    ctx.lineWidth=bed.foot;
    ctx.strokeStyle=narrow ? '#756d60' : '#73695d';
    ctx.stroke(path);
  }
  const stones = aggregate(ctx,zoom < 16 ? 36 : 96);
  if (zoom>=4.5) {
    ctx.strokeStyle=stones;
    ctx.globalAlpha=.58;
    for (const {path,bed} of visible) {
      ctx.lineWidth=bed.foot-.06;
      ctx.stroke(path);
    }
    ctx.globalAlpha=1;
  }
  for (const {path,bed,main} of visible) {
    ctx.lineWidth=bed.top;
    ctx.strokeStyle=main ? '#857d71' : narrow ? '#938571' : '#998b78';
    ctx.stroke(path);
    if (zoom>=2) {
      ctx.strokeStyle=stones;
      ctx.globalAlpha=(main ? .81 : .59)*Math.min(1,zoom/20);
      ctx.stroke(path);
      ctx.globalAlpha=1;
    }
  }
  // The centre is darkened by fines and weathering. Physical sleepers are
  // drawn above this layer so their turnout exclusions still apply.
  ctx.strokeStyle=zoom<2.2 ? '#574c4280' : '#43342735';
  ctx.lineWidth=narrow ? 1.62 : 2.04;
  for (const {path} of visible) ctx.stroke(path);
  ctx.restore();
}

interface Walk { points: Vec2[]; drain: boolean }
export interface Board extends Pose {
  edge: string;
  levelApproach: boolean;
  forward: boolean;
  s: number;
  kind: 'grade' | 'distance';
  grade: number;
  metres: number;
}
const furniture = new WeakMap<Network, { walks: Walk[]; boards: Board[] }>();

function offset(p: Pose, side: number): Pose {
  return { x:p.x-side*Math.sin(p.angle), y:p.y+side*Math.cos(p.angle), angle:p.angle };
}

export function lineFurniture(map: YardMapData, compiled: Network) {
  const previous=furniture.get(compiled);
  if (previous) return previous;
  // Sample a spatial index once per map. A path must have a clear shoulder
  // along the entire run, even where a nearby track curves towards it.
  const cells = new Map<string,Vec2[]>();
  const cell = (x:number,y:number) => Math.floor(x/6)+'/'+Math.floor(y/6);
  for (const track of Object.values(compiled)) {
    for (let i=0; i<=Math.ceil(track.length); i++) {
      const p=sampleEdge(track,i), k=cell(p.x,p.y);
      const entries=cells.get(k);
      if (entries) entries.push(p);
      else cells.set(k,[p]);
    }
  }
  const free = (p:Vec2, radius:number) => {
    for (let i=-1;i<=1;i++) for (let j=-1;j<=1;j++) {
      const entries=cells.get(cell(p.x+i*6,p.y+j*6));
      if (entries?.some(q => (q.x-p.x)**2+(q.y-p.y)**2 < radius*radius)) return false;
    }
    return true;
  };
  const walks: Walk[] = [], boards: Board[] = [];
  const addBoard=(line:CompiledEdge,s:number,kind:Board['kind'],grade:number,metres:number) => {
    const p=sampleEdge(line,s);
    for (const side of [-3.15,3.15,-3.9,3.9,-4.8,4.8]) {
      const at=offset(p,side);
      if (!free(at,2.2) || boards.some(b=>Math.hypot(at.x-b.x,at.y-b.y)<1.65)) continue;
      boards.push({
        ...at, edge: line.edge.code, s, kind, grade, metres,
        forward: s === (line.edge.gradeStartS ?? 0),
        levelApproach: s > 0 && s < line.length,
      });
      return;
    }
  };
  for (const e of map.edges) {
    const t=compiled[e.id];
    if (!e.gradePermille) continue;
    const a=e.gradeStartS ?? 0, b=e.gradeEndS ?? t.length;
    if (a>0 || !map.nodes.some(n=>n.id===e.fromNodeId && n.kind==='buffer'))
      addBoard(t,a,'grade',e.gradePermille,b-a);
    if (b<t.length || !map.nodes.some(n=>n.id===e.toNodeId && n.kind==='buffer'))
      addBoard(t,b,'grade',-e.gradePermille,b-a);
  }
  // Distances are relative to each mapped continuous line. Never infer a
  // national kilometre number from the cropped OSM extract.
  const routes = map.id==='oakridge_industrial_yard' ? [['M1-W','M1','M1-E']]
    : siteId(map)==='yokkaichi_jr_yard_v1' ? ['PT1','CM1','CS1'].map(prefix =>
        map.edges.filter(e=>e.code.startsWith(prefix+'-')).map(e=>e.code)) : [['TEST']];
  for (const codes of routes) {
    let distance=0, mark=100;
    for (const code of codes) {
      const edge=map.edges.find(e=>e.code===code);
      if (!edge) break;
      const t=compiled[edge.id];
      for (;mark<distance+t.length;mark+=100) addBoard(t,mark-distance,'distance',0,mark);
      distance+=t.length;
    }
  }
  for (const edge of map.edges) {
    const t=compiled[edge.id];
    if (t.length<55 || edge.passengerPlatform || map.id==='trackwork_proving_ground') continue;
    const drain=edge.trackType==='mainline' || edge.trackType==='lead';
    if (!drain && edge.trackType!=='yard' && edge.trackType!=='platform') continue;
    const side=drain ? -2.72 : 2.65;
    let points: Vec2[]=[];
    const finish=()=>{
      if (points.length>=12) walks.push({points,drain});
      points=[];
    };
    for(let s=6;s<t.length-6;s+=1) {
      const p=offset(sampleEdge(t,s),side);
      if (free(p,2.51) && !boards.some(b=>Math.hypot(p.x-b.x,p.y-b.y)<1.2)) points.push(p);
      else finish();
    }
    finish();
  }
  const result={walks,boards};
  furniture.set(compiled,result);
  return result;
}

export function drawAccess(ctx: Pen, map: YardMapData, compiled: Network, zoom: number, view: MapBounds) {
  if (zoom < 1.35) return;
  const {walks}=lineFurniture(map,compiled);
  ctx.save();
  ctx.lineJoin='round';
  for(const walk of walks) {
    const {points,drain}=walk;
    if (!points.some(p=>within(view,p))) continue;
    ctx.beginPath();
    for (let i=0;i<points.length;i++) {
      const p=points[i];
      if (!i) ctx.moveTo(p.x,p.y);
      else ctx.lineTo(p.x,p.y);
    }
    ctx.lineWidth=drain ? .62 : 1.09;
    ctx.strokeStyle=drain ? '#6e685c' : '#978875';
    ctx.stroke();
    ctx.lineWidth=drain ? .48 : .86;
    ctx.strokeStyle=drain ? '#b8b2a4' : '#b7a995';
    ctx.stroke();
    if (zoom>=6) {
      ctx.lineWidth=drain ? .43 : .81;
      ctx.setLineDash(drain ? [.04,.56] : [.035,1.965]);
      ctx.strokeStyle=drain ? '#5d594e' : '#8d8372';
      ctx.stroke();
      if (drain) {
        ctx.lineWidth=.13;
        ctx.setLineDash([.22,5.78]);
        ctx.strokeStyle='#4c4a41';
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
}

export function drawLineBoards(ctx: Pen, map: YardMapData, compiled: Network, zoom: number, view?: MapBounds) {
  if (zoom<5) return;
  const japan=trackDimensions(map).gauge===1.067;
  for (const b of lineFurniture(map,compiled).boards) {
    if (view && !within(view,b)) continue;
    const grade=b.kind==='grade';
    if (!grade && zoom<9) continue;
    ctx.save();
    ctx.translate(b.x,b.y);
    const reverse=Math.cos(b.angle)<0;
    ctx.rotate(b.angle+(reverse?Math.PI:0));
    const unit=Math.max(1, (grade ? 12 : 14)/zoom);
    ctx.scale(unit,unit);
    ctx.fillStyle='rgba(53,42,26,.38)';
    ctx.fillRect(-.09,.02,.24,.67);
    ctx.fillStyle='#eeeade';
    ctx.strokeStyle='#544f43';
    ctx.lineWidth=.034;
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    if (!grade) {
      const half=b.metres%500===0;
      const h=half ? .89 : .62;
      ctx.fillRect(-.25,-h/2,.5,h);
      ctx.strokeRect(-.25,-h/2,.5,h);
      ctx.fillStyle='#252823';
      ctx.font='bold .39px sans-serif';
      ctx.fillText(String(b.metres/100%10),0,0);
      if (half) ctx.fillRect(-.2,-.36,.4,.05);
    } else if (japan) {
      // One face identifies this grade. L is only used at an actual level approach.
      const sign = (reverse ? -1 : 1) * (b.forward ? 1 : -1);
      ctx.fillRect(-.09,-.45,.18,.91);
      ctx.strokeRect(-.09,-.45,.18,.91);
      ctx.save();
      ctx.rotate(-sign*Math.sign(b.grade)*.23);
      ctx.fillRect(-.64,-.22,1.28,.44);
      ctx.strokeRect(-.64,-.22,1.28,.44);
      ctx.fillStyle='#282924';
      ctx.font='bold .33px sans-serif';
      ctx.fillText(Math.abs(b.grade).toString(),.31*sign,0);
      if (b.levelApproach) {
        ctx.fillText('L',-.32*sign,0);
      }
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.moveTo(-.59,.39); ctx.lineTo(-.59,-.32); ctx.lineTo(.12,-.44);
      ctx.lineTo(.59,-.35); ctx.lineTo(.59,.39); ctx.closePath();
      ctx.fill();ctx.stroke();
      ctx.fillStyle='#282720';
      ctx.font='bold .32px sans-serif';
      const right = b.forward !== reverse;
      const arrow = b.grade > 0 ? (right ? '↗' : '↖') : (right ? '↘' : '↙');
      ctx.fillText(Math.abs(b.grade) + arrow, 0, -.14);
      ctx.font='bold .27px sans-serif';
      ctx.fillText(String(Math.round(b.metres)),0,.18);
    }
    ctx.restore();
  }
}

interface TiePanel {
  ties: Path2D;
  seats: Path2D[];
  points: Pose[];
}
const sleeperCache = new WeakMap<CompiledEdge, Map<string,TiePanel[]>>();

// Reuse static vector batches measured along the track. Keeping these above
// occupancy lighting and below the running faces preserves the depth order.
export function drawSleepers(ctx: Pen, map: YardMapData, line: CompiledEdge,
  exclusions: {isExcluded: (edgeId:string, s:number)=>boolean}, zoom: number, view?: MapBounds) {
  const dims=trackDimensions(map);
  const pitch=zoom<4.5 ? 1.3 : dims.bearerPitch;
  const key=zoom<4.5 ? 'distant' : zoom<TURNOUT_DETAIL_ZOOM ? 'simplified' : 'detailed';
  let batches=sleeperCache.get(line);
  if (!batches) {
    batches=new Map();
    sleeperCache.set(line,batches);
  }
  let panels=batches.get(key);
  if (!panels) {
    const half=bedProfile(map,line.edge).sleeper/2;
    panels=[];
    let section=-1;
    for (let s=.6; s<line.length-.3; s+=pitch) {
      if (exclusions.isExcluded(line.edge.id,s)) continue;
      const p=sampleEdge(line,s);
      if (section!==Math.floor(s/32)) {
        section=Math.floor(s/32);
        panels.push({ties:new Path2D(), seats:[], points:[]});
      }
      const panel=panels.at(-1)!;
      panel.points.push(p);
      const nx=-Math.sin(p.angle)*half, ny=Math.cos(p.angle)*half;
      panel.ties.moveTo(p.x-nx,p.y-ny);
      panel.ties.lineTo(p.x+nx,p.y+ny);
    }
    batches.set(key,panels);
  }
  const radius=(dims.gauge+dims.railHead)*.5;
  const colors=['#5c5448','#968676','#463f37','#c6b49c'];
  for (const panel of panels) {
    if (view && !panel.points.some(p=>within(view,p,3))) continue;
    if (zoom>=8) {
      ctx.save();
      ctx.translate(.045,.055);
      ctx.strokeStyle='rgba(31,26,20,.58)';
      ctx.lineWidth=.29;
      ctx.stroke(panel.ties);
      ctx.restore();
      ctx.strokeStyle=line.edge.trackType==='mainline' ? '#b2aa9a' : '#67574a';
    }
    ctx.stroke(panel.ties);
    if (zoom<17) continue;
    if (!panel.seats.length) {
      panel.seats=colors.map(()=>new Path2D());
      for (const p of panel.points) {
        const a=Math.cos(p.angle), b=Math.sin(p.angle);
        const plate=(index:number, offset:number, w:number, h:number) => {
          const x=p.x-b*offset, y=p.y+a*offset;
          const path=panel.seats[index];
          path.moveTo(x-a*w+b*h,y-b*w-a*h);
          path.lineTo(x+a*w+b*h,y+b*w-a*h);
          path.lineTo(x+a*w-b*h,y+b*w+a*h);
          path.lineTo(x-a*w-b*h,y-b*w+a*h);
          path.closePath();
        };
        for (const side of [-radius,radius]) {
          plate(0,side,.106,.17);
          plate(1,side,.074,.143);
          for (const dy of [-.113,.113]) {
            plate(2,side+dy,.055,.041);
            plate(3,side+dy,.023,.0205);
          }
        }
      }
    }
    for (let i=0;i<(zoom>=28 ? 4 : 2);i++) {
      ctx.fillStyle=colors[i];
      ctx.fill(panel.seats[i]);
    }
  }
}
