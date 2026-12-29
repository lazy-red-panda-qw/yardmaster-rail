import { siteId } from '../core/yokkaichi';
import { sampleEdge, type CameraBookmark, type CompiledEdge, type ConsistGeometrySnapshot, type MapBasemapData,
  type MapBounds, type Pose, type Vec2, type YardMapData } from '../core';
import survey from './yokkaichiHarbour.json';

type Pen = CanvasRenderingContext2D;
type Network = Record<string,CompiledEdge>;
const half = 29;
const leaf = 9;
const steel = '#52626a';
const sun = '#c2cbc6';
const oxide = '#865d43';

function polygon(ctx: Pen, points: Vec2[]) {
  ctx.beginPath();
  for (const [i,p] of points.entries()) {
    if (!i) ctx.moveTo(p.x,p.y);
    else ctx.lineTo(p.x,p.y);
  }
  ctx.closePath();
}

function stroke(ctx: Pen, points: Vec2[], color: string, width: number) {
  ctx.beginPath();
  for (let i=0;i<points.length;i++) {
    const p=points[i];
    if (!i) ctx.moveTo(p.x,p.y);
    else ctx.lineTo(p.x,p.y);
  }
  ctx.strokeStyle=color;
  ctx.lineWidth=width;
  ctx.stroke();
}

function disc(ctx: Pen, x: number, y: number, r: number, color: string | CanvasGradient) {
  ctx.fillStyle=color;
  ctx.beginPath();
  ctx.arc(x,y,r,0,Math.PI*2);
  ctx.fill();
}

function at(ctx: Pen, p: Pose) {
  ctx.save();
  ctx.translate(p.x,p.y);
  ctx.rotate(p.angle);
}

function offset(p: Pose, y: number) {
  return {x:p.x-y*Math.sin(p.angle),y:p.y+y*Math.cos(p.angle)};
}

function near(b: MapBounds, x: number, y: number, dx: number, dy=dx) {
  return x+dx>b.minX && x-dx<b.maxX && y+dy>b.minY && y-dy<b.maxY;
}

// The OSM extract splits navigable water into adjoining polygons. Remove
// shared edges before tracing the coping or the inner edge of shallow water.
function waterRings(bodies: MapBasemapData['waterPolygons']) {
  const rings = bodies.map(body=>body.points.slice());
  const same=(a:Vec2,b:Vec2)=>a.x===b.x && a.y===b.y;
  for (let i=0;i<rings.length;i++) {
    for (let j=rings.length-1;j>i;j--) {
      const a=rings[i], b=rings[j];
      const start=a.findIndex((p,k)=>b.some((q,t)=>same(p,q) &&
        [1,b.length-1].some(d=>same(a[(k+1)%a.length],b[(t+d)%b.length]))));
      if (start<0) continue;
      const first=a[start], last=a[(start+1)%a.length];
      const index=b.findIndex(p=>same(first,p));
      const path=[...b.slice(index),...b.slice(0,index)];
      if (same(last,path[1])) path.reverse();
      rings[i]=[...a.slice(start+1),...a.slice(0,start+1),
        ...path.filter(p=>!same(first,p)&&!same(last,p))];
      rings.splice(j,1);
    }
  }
  return rings;
}

// Tie the deck to the *smoothed* operating rails at both expansion joints.
// The small difference between the mapped joints and the 58 m steel span
// is shared by the two abutments, never applied as a scale to the train.
function surveyPort(map: YardMapData, compiled: Network) {
  const joints=map.facilities?.filter(f=>f.kind==='expansion_joint' && f.bridgeId==='sc_suehiro_bridge');
  if (!map.basemap || !joints || joints.length!==2) return;
  const a=joints.find(j=>j.kind==='expansion_joint' && j.direction===1);
  const b=joints.find(j=>j.kind==='expansion_joint' && j.direction===-1);
  if (a?.kind!=='expansion_joint' || b?.kind!=='expansion_joint') return;
  const from=compiled[a.edgeId], to=compiled[b.edgeId];
  const firstLength=from.length-a.s;
  const mid=(firstLength+b.s)/2;
  const point=(u: number):Pose=>mid+u<firstLength
    ? sampleEdge(from,a.s+mid+u) : sampleEdge(to,mid+u-firstLength);
  const oil=map.edges.filter(e=>e.code==='OIL1'||e.code==='OIL2').map(e=>compiled[e.id]);
  if (!map.edges.some(e=>e.code==='CEM1') || oil.length!==2) return;

  // The southern shoreline is an open OSM way. Join it to the mouth of
  // Chitose Canal and the facing bank. The southern closure is off the map.
  const waters=waterRings(map.basemap.waterPolygons);
  const mouth=survey.canalMouth;
  const match=(p:Vec2,q:Vec2)=>Math.hypot(p.x-q.x,p.y-q.y)<.2;
  const canal=waters.find(ring=>ring.some(p=>match(p,mouth[0])));
  if (!canal) return;
  const gap=canal.findIndex(p=>match(p,mouth[0]));
  const right=canal.findIndex(p=>match(p,mouth.at(-1)!));
  if (right<=gap) return;
  const quay=[...survey.coast,...canal.slice(0,gap).reverse(),
    ...canal.slice(right).reverse(),...survey.eastBank.slice(1)];
  waters.splice(waters.indexOf(canal),1,quay);
  const base: MapBasemapData={
    ...map.basemap,
    // The canal and river polygons already include the centreline strokes.
    waterways:[],
    buildings:map.basemap.buildings.filter(item=>{
      if (item.center && item.kind==='tank' && near({minX:735,maxX:830,minY:148,maxY:235},
        item.center.x,item.center.y,0)) return false;
      const p=item.points?.[0];
      if (!p) return true;
      return !(Math.hypot(p.x-survey.cementShed[0].x,p.y-survey.cementShed[0].y)<.2 ||
        survey.cylinders.some(c=>Math.hypot(c.x-p.x,c.y-p.y)<c.r+.2));
    }),
  };
  // Keep the site-specific geometry separate from the historical map slots.
  const outer=oil.find(t=>t.edge.code==='OIL2')!;
  const inner=oil.find(t=>t.edge.code==='OIL1')!;
  if (!outer.edge.spotting || !inner.edge.spotting) return;
  const stations=(line:CompiledEdge)=>{
    const {spotMinS:lo,spotMaxS:hi,parallelCars}=line.edge.spotting!;
    return Array.from({length:parallelCars},(_,i)=>sampleEdge(line,lo+(hi-lo)*(i+.5)/parallelCars));
  };
  // CS8 is only ~3.3 m beyond OIL1. All fixed supports therefore stand
  // outside OIL2. The two tracks share suspended supply lines.
  const supports=stations(outer).map(p=>offset(p,-3.42));
  const heads=stations(inner);
  return { point, base, oil, outer, supports, heads, waters, quay, centre:point(0), jointSpan:mid*2 };
}
export type Port = NonNullable<ReturnType<typeof surveyPort>>;
const ports=new WeakMap<Network,Port>();

export function portPlan(map:YardMapData,compiled:Network) {
  if (siteId(map)!==survey.id) return;
  const old=ports.get(compiled);
  if (old) return old;
  const port=surveyPort(map,compiled);
  if (port) ports.set(compiled,port);
  return port;
}

export function harbourBookmarks(map:YardMapData):CameraBookmark[] {
  const bookmarks=map.cameraBookmarks ?? [];
  if (siteId(map)!==survey.id || !map.scenery?.some(s=>s.id==='sc_suehiro_bridge')) return bookmarks;
  const updated=bookmarks.map(b=>{
    if (b.id==='cement_port') return {...b,center:{x:-111,y:855},zoom:2.45};
    if (b.id==='cosmo_oil') return {...b,center:{x:748,y:152},zoom:2.4};
    return b;
  });
  if (!updated.some(b=>b.id==='suehiro')) {
    const [a,,,b]=survey.bridge;
    updated.push({id:'suehiro',label:'末広橋梁',center:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},zoom:7});
  }
  return updated;
}

function paintedPipe(ctx:Pen, points:Vec2[], width:number, color=steel) {
  ctx.save();
  ctx.lineJoin='round';
  ctx.translate(.4,.6);
  stroke(ctx,points,'#342f2880',width+.35);
  ctx.translate(-.4,-.6);
  stroke(ctx,points,'#504c44',width+.17);
  stroke(ctx,points,color,width);
  ctx.translate(-.07,-.13);
  stroke(ctx,points,'#ececdbbd',width*.28);
  ctx.restore();
}

// Parallel open stringers and maintenance walkway. The operating rail and
// individual bridge timbers are painted by the normal steelwork pass above.
function deck(ctx:Pen, port:Port, zoom:number) {
  const edge=(side:number,start=-half,end=half) => {
    const points=[];
    for(let u=start;u<=end;u++) points.push(offset(port.point(u),side));
    return points;
  };
  ctx.save();
  for(const pier of survey.piers) {
    polygon(ctx,pier);
    ctx.fillStyle='#56584f'; ctx.fill();
    ctx.strokeStyle='#d6cdb6';ctx.lineWidth=.3;ctx.stroke();
  }
  ctx.translate(1.4,1.9);
  stroke(ctx,edge(0),'#1e343962',5.35);
  ctx.translate(-1.4,-1.9);
  stroke(ctx,edge(0),'#444c4f',4);
  stroke(ctx,edge(0),'#716d60',3.52);
  stroke(ctx,edge(0,-leaf,leaf),'#484e50',3.4);
  for(const u of [-half,half]) {
    at(ctx,port.point(u));
    ctx.fillStyle='#635c51';ctx.fillRect(-.85,-3.7,1.7,7.4);
    ctx.fillStyle='#beb7a3';ctx.fillRect(-.82,-3.5,1.35,7);
    ctx.restore();
  }
  for(const sign of [-1,1]) {
    stroke(ctx,edge(sign*1.72),'#a4a59b',.36);
    stroke(ctx,edge(sign*1.12),'#413f39',.16);
  }
  if(zoom>2) {
    for(let u=-28;u<=28;u+=2) {
      at(ctx,port.point(u));
      ctx.fillStyle=Math.abs(u)<leaf ? '#8b8d87' : '#666760';
      ctx.fillRect(-.06,-1.8,.12,3.6);
      ctx.restore();
    }
    for(const u of [-19,-leaf,leaf,19]) {
      at(ctx,port.point(u));
      ctx.fillStyle='#373e3f';ctx.fillRect(-.32,-2,.64,4);
      ctx.fillStyle='#b5b2a4';ctx.fillRect(-.12,-2,.24,4);
      ctx.restore();
    }
  }
  ctx.restore();
}

// Light blue-grey riveted plate girders, one bascule leaf and a lattice
// lifting frame over the station-side pier. No fictitious signalling state.
function liftingFrame(ctx:Pen, port:Port, zoom:number, occupied:boolean) {
  const point=port.point;
  const both=[-1,1];
  ctx.save();
  for (const side of both) {
    const strip=(a:number,b:number,y:number)=>{
      const line=[];
      for(let x=a;x<=b;x++) line.push(offset(point(x),side*y));
      return line;
    };
    for(const [start,end] of [[-29,-19],[-19,-9],[-9,9],[9,19],[19,29]]) {
      const top=Math.abs(start+end)>30;
      const rail=strip(start,end,top?1.87:1.96);
      stroke(ctx,rail,'#323e41',top ? .43 : .65);
      stroke(ctx,rail,top?'#829196':'#a0afae',top ? .23 : .42);
      if(zoom>=3) {
        for(let i=0;i<rail.length;i+=2) {
          const p=rail[i];
          disc(ctx,p.x,p.y,.16,oxide);
          disc(ctx,p.x-.04,p.y-.04,.09,sun);
        }
      }
    }
    // Guard rail with repeated posts, clear of vehicle sides.
    stroke(ctx,strip(-29,29,2.36),'#ded5bb',.11);
    const axle=point(-leaf);
    at(ctx,axle);
    ctx.scale(1,side);
    ctx.fillStyle='#263f4966';ctx.fillRect(-5.4,1.9,12.4,1.45);
    ctx.fillStyle=steel;ctx.fillRect(-4.25,1.92,8.5,.98);
    ctx.fillStyle='#a6b2ad';ctx.fillRect(-4.25,1.98,8.5,.14);
    ctx.fillRect(-4.25,2.72,8.5,.12);
    if (zoom>=2) for(let i=0;i<7;i++) {
      const x=i*1.15-4;
      stroke(ctx,[{x,y:2.02},{x:x+1.15,y:2.76}],sun,.105);
      stroke(ctx,[{x,y:2.76},{x:x+1.15,y:2.02}],sun,.105);
    }
    for(const x of [-4,0,4]) {
      ctx.fillStyle='#37454b';ctx.fillRect(x-.38,1.8,.76,1.22);
      ctx.fillStyle='#bec1b5';ctx.fillRect(x-.26,1.88,.52,1.04);
    }
    disc(ctx,0,2.42,.53,'#41494a');
    disc(ctx,0,2.42,.37,oxide);
    disc(ctx,0,2.42,.18,'#bab39e');
    ctx.restore();
    const anchor=offset(axle,side*2.63);
    for (const end of [-27,8.7]) stroke(ctx,[anchor,offset(point(end),side*1.84)],'#293b3f',Math.max(.065,.75/zoom));
  }
  at(ctx,point(-leaf));
  ctx.globalAlpha=occupied ? .24 : 1;
  for(const x of [-3.8,3.8]){
    ctx.fillStyle='#414e50';ctx.fillRect(x-.31,-2.7,.62,5.4);
    ctx.fillStyle='#aebcb9';ctx.fillRect(x-.23,-2.7,.21,5.4);
  }
  ctx.fillStyle='#3b4648';ctx.fillRect(-3.25,-2.25,1.66,4.5);
  ctx.fillStyle='#79868a';ctx.fillRect(-3.1,-2.13,1.28,4.26);
  ctx.fillStyle='#bcbba9';ctx.fillRect(-3.1,-2.13,.17,4.26);
  ctx.restore();
  ctx.restore();
}

// Rooftop access, perimeter handrail and radial seams. The physical shell
// radius is taken from the projected footprint, not from the road zoom.
function vessel(ctx:Pen, x:number, y:number, r:number, zoom:number, oil:boolean) {
  ctx.save();
  ctx.translate(x,y);
  const height=oil?3.6:6.4;
  disc(ctx,height*.65,height,r+.35,'#352c2647');
  disc(ctx,.6,.95,r+.35,oil?'#68706b':'#797168');
  disc(ctx,0,0,r+.23,'#595b55');
  const surface=ctx.createRadialGradient(-r*.33,-r*.35,.1,0,0,r);
  surface.addColorStop(0,oil?'#f4edcf':'#ebe5d8');
  surface.addColorStop(.79,oil?'#d5d1b9':'#c6c7bf');
  surface.addColorStop(1,oil?'#acae9f':'#979c98');
  disc(ctx,0,0,r,surface);
  if (r*zoom>7) {
    for (const k of [.83,.96]) {
      ctx.strokeStyle=k===.83?'#777e7699':'#fff4d7';
      ctx.lineWidth=.14;
      ctx.beginPath();ctx.arc(0,0,r*k,0,Math.PI*2);ctx.stroke();
    }
    const angle=x*.27;
    for(let i=0;i<16;i++){
      const t=angle+i*Math.PI/8, dx=Math.cos(t),dy=Math.sin(t);
      if (zoom>2) stroke(ctx,[{x:dx*.52,y:dy*.52},{x:dx*r*.84,y:dy*r*.84}],'#6d6f6840',.08);
      disc(ctx,r*.9*dx,r*.9*dy,.09,'#5c625d');
    }
    ctx.rotate(angle);
    ctx.fillStyle='#636962';ctx.fillRect(-.36,-r,.72,r);
    ctx.fillStyle='#c9c5b6';ctx.fillRect(-.26,-r,.52,r);
    if(zoom>=4) {
      ctx.fillStyle='#606b6c';
      for(let k=-r;k<0;k+=.38) ctx.fillRect(-.28,k,.56,.07);
    }
    disc(ctx,0,0,.82,'#6d7168');
    disc(ctx,0,0,.56,'#e5dfcc');
    for(const q of [-1,1]) {
      disc(ctx,q*.55*r,1,.45,'#64645c');
      disc(ctx,q*.55*r-.08,.88,.33,oil?'#b0774a':'#e6dfd0');
    }
  }
  ctx.restore();
}

function rack(ctx:Pen,line:CompiledEdge, zoom:number) {
  const side=-1;
  const zone=line.edge.spotting;
  if (!zone) return;
  const lo=zone.spotMinS,hi=zone.spotMaxS;
  const spine:Vec2[]=[];
  for(let s=lo;s<hi;s+=2) spine.push(offset(sampleEdge(line,s),side*3.42));
  stroke(ctx,spine,'#4d514a',1.7);
  stroke(ctx,spine,'#b0aa95',1.41);
  paintedPipe(ctx,spine,.34,'#557375');
  for(let i=0;i<zone.parallelCars;i++) {
    const p=sampleEdge(line,lo+(hi-lo)*(i+.5)/zone.parallelCars);
    at(ctx,p);
    ctx.scale(1,side);
    ctx.fillStyle='#484e4b';ctx.fillRect(-2.52,2.24,5.04,2.19);
    ctx.fillStyle='#a6aca2';ctx.fillRect(-2.39,2.36,4.78,1.92);
    if (zoom>2) {
      ctx.fillStyle='#727b77';
      for(let k=-2;k<2.1;k+=.35) ctx.fillRect(k,2.38,.065,1.89);
      ctx.fillStyle='#e4bb65';ctx.fillRect(-2.4,2.36,4.8,.16);
    }
    // Parked articulated arms do not sweep across the rail when a train passes.
    for(const sign of [-1,1]){
      const hinge={x:sign*.94,y:2.01};
      stroke(ctx,[{x:0,y:3.3},hinge,{x:sign*2.23,y:2.75}],'#354e50',.41);
      stroke(ctx,[{x:0,y:3.3},hinge,{x:sign*2.23,y:2.75}],'#e3bd69',.21);
      disc(ctx,hinge.x,hinge.y,.25,'#6f5539');
    }
    disc(ctx,0,3.3,.54,steel);disc(ctx,0,3.3,.3,'#ece3c5');
    ctx.restore();
  }
}

function refinery(ctx:Pen,port:Port,zoom:number) {
  ctx.save();
  // Only the circular ways in the tank farm use a shell. Restore the
  // original rectangular workshops misclassified by the old radial test.
  for (const wall of survey.workshops) {
    polygon(ctx,wall);
    ctx.fillStyle='#878b7e';ctx.fill();
    ctx.strokeStyle='#625e56';ctx.lineWidth=.27;ctx.stroke();
  }
  const farm=[{x:789,y:156},{x:822,y:152},{x:792,y:237},{x:764,y:221}];
  polygon(ctx,farm);
  ctx.fillStyle='#898577';ctx.fill();
  ctx.lineWidth=2;ctx.strokeStyle='#666558';ctx.stroke();
  ctx.lineWidth=1.2;ctx.strokeStyle='#c9bfaa';ctx.stroke();
  const manifold=[{x:768,y:232},{x:801,y:145},{x:805,y:135}];
  for (let i=-1;i<=1;i++) {
    const pts=manifold.map(p=>({x:p.x+i*.94,y:p.y}));
    paintedPipe(ctx,pts,.56,i===1?'#945741':'#768886');
  }
  for(const tank of survey.cylinders) {
    const x=801-(tank.y-145)*33/87;
    paintedPipe(ctx,[{x,y:tank.y},tank],.4);
  }
  for (const c of survey.cylinders) vessel(ctx,c.x,c.y,c.r,zoom,true);
  rack(ctx,port.outer,zoom);
  ctx.restore();
}

function truss(ctx:Pen,a:Vec2,b:Vec2,w:number,zoom:number) {
  const length=Math.hypot(b.x-a.x,b.y-a.y);
  at(ctx,{...a,angle:Math.atan2(b.y-a.y,b.x-a.x)});
  ctx.fillStyle='#343e41';ctx.fillRect(0,-w/2,length,w);
  ctx.fillStyle='#9ea29b';ctx.fillRect(0,-w*.4,length,w*.8);
  ctx.fillStyle='#d2c6ae';ctx.fillRect(0,-w*.41,length,w*.14);
  ctx.fillStyle=oxide;ctx.fillRect(0,w*.4,length,w*.15);
  if(zoom>2) {
    for(let x=0;x<length-2;x+=2.4) {
      stroke(ctx,[{x,y:w*.41},{x:x+1.2,y:-w*.4},{x:x+2.4,y:w*.41}],'#535c5b',.13);
    }
  }
  ctx.restore();
}

function cement(ctx:Pen,zoom:number) {
  const {silos,tower,belt}=survey;
  const front=[tower,{x:-66,y:872},belt[0]];
  stroke(ctx,front,'#372e2436',4);
  for(const p of silos) vessel(ctx,p.x,p.y,p.r,zoom,false);
  truss(ctx,front[0],front[1],2.14,zoom);
  truss(ctx,front[1],front[2],2.14,zoom);
  truss(ctx,silos[0],silos[1],1.58,zoom);
  truss(ctx,silos[2],silos[3],1.58,zoom);
  truss(ctx,silos[1],silos[2],2.3,zoom);
  truss(ctx,tower,silos[0],2.2,zoom);
  truss(ctx,tower,silos[2],2.4,zoom);
  at(ctx,{...tower,angle:.995});
  ctx.fillStyle='#5e6663';ctx.fillRect(-4,-3,8,6);
  ctx.fillStyle='#a16a50';ctx.fillRect(-3.65,-2.8,7.4,5.6);
  ctx.fillStyle='#c38c66';ctx.fillRect(-3.65,-2.8,7.4,2.6);
  ctx.fillStyle='#e2dbc1';ctx.fillRect(-3.65,-.18,7.4,.35);
  ctx.restore();
}

export function drawPortGround(ctx:Pen,port:Port,view:MapBounds,zoom:number) {
  ctx.save();
  if (near(view,port.centre.x,port.centre.y,50)) deck(ctx,port,zoom);
  if (near(view,765,144,135,125)) refinery(ctx,port,zoom);
  if (near(view,-85,908,95,82)) cement(ctx,zoom);
  ctx.restore();
}

export function drawPortEquipment(ctx:Pen,port:Port,view:MapBounds,zoom:number,
  geos: Record<string,ConsistGeometrySnapshot>) {
  const here=near(view,port.centre.x,port.centre.y,50);
  const silo=near(view,-111,870,67,72);
  const oil=near(view,775,102,85,55);
  if (!here && !silo && !oil) return;
  const cars=Object.values(geos).flatMap(g=>g.vehicleOBBs);
  const covered=(p:Vec2,r:number)=>cars.some(car=>{
    const x=p.x-car.cx,y=p.y-car.cy,u=Math.cos(car.angle),v=Math.sin(car.angle);
    return Math.abs(x*u+y*v)<car.halfLength+r && Math.abs(x*v-y*u)<car.halfWidth+r;
  });
  if (here) liftingFrame(ctx,port,zoom,covered(port.point(-leaf),4));
  const gallery=(a:Vec2,b:Vec2,width:number) => {
    const segments=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/5);
    const pt=(i:number)=>({x:a.x+(b.x-a.x)*i/segments,y:a.y+(b.y-a.y)*i/segments});
    ctx.save();
    for(let i=0;i<segments;i++) {
      ctx.globalAlpha=covered(pt(i+.5),2.7) ? .23 : 1;
      truss(ctx,pt(i),pt(i+1),width,zoom);
    }
    ctx.restore();
  };
  if (oil) {
    gallery({x:805,y:135},offset(sampleEdge(port.outer,165),-3.42),1.65);
    if (zoom>2) for (const [i,head] of port.heads.entries()) {
      const support=port.supports[i];
      if (!support || !near(view,head.x,head.y,10)) continue;
      const mid={x:(support.x+head.x)/2,y:(support.y+head.y)/2};
      ctx.save();
      if (covered(head,2) || covered(mid,2)) ctx.globalAlpha=.24;
      paintedPipe(ctx,[support,head],.36);
      disc(ctx,head.x,head.y,.48,'#535755');
      disc(ctx,head.x,head.y,.31,'#deb866');
      ctx.restore();
    }
  }
  if (!silo) return;
  const shed=survey.cementShed;
  const length=Math.hypot(shed[1].x-shed[2].x,shed[1].y-shed[2].y);
  const mid=(a:Vec2,b:Vec2)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  const a=mid(shed[0],shed[1]), b=mid(shed[2],shed[3]);
  const roofAngle=Math.atan2(a.y-b.y,a.x-b.x);
  const halfWidth=Math.hypot(shed[0].x-shed[1].x,shed[0].y-shed[1].y)/2;
  const bay=length/8;
  at(ctx,{...b,angle:roofAngle});
  for(let i=0;i<8;i++){
    const centre={x:b.x+(a.x-b.x)*(i+.5)/8,y:b.y+(a.y-b.y)*(i+.5)/8};
    ctx.globalAlpha=covered(centre,Math.hypot(halfWidth,bay/2)) ? .26 : .94;
    ctx.fillStyle='#aa7657';ctx.fillRect(i*bay,-halfWidth,bay+.02,halfWidth);
    ctx.fillStyle='#815742';ctx.fillRect(i*bay,0,bay+.02,halfWidth);
    ctx.fillStyle='#dbbc95';ctx.fillRect(i*bay,-.15,bay,.3);
    if (zoom>2) {
      ctx.fillStyle='#533d3570';
      for(let j=0;j<10;j++)ctx.fillRect(i*bay+bay*j/10,-halfWidth,.06,halfWidth*2);
    }
  }
  ctx.restore();
  gallery(survey.belt[0],survey.belt[1],2.55);
}

// The river and port are separate water bodies. Draw the connected canal
// and basin in a single fill, with a break in the coping at their common mouth.
const waterPaths=new WeakMap<Vec2[],Path2D>();
function outline(points:Vec2[]) {
  let path=waterPaths.get(points);
  if (path) return path;
  path=new Path2D();
  for (const p of points) path.lineTo(p.x,p.y);
  path.closePath();
  waterPaths.set(points,path);
  return path;
}

export function drawPortWater(ctx: Pen, port: Port, view: MapBounds, zoom:number) {
  if (near(view,-60,906,63)) {
    polygon(ctx,[{x:-94,y:873},{x:-63,y:850},{x:-10,y:883},{x:-10,y:926},{x:-75,y:963}]);
    ctx.fillStyle='#c3baa6';ctx.fill();
  }
  if (near(view,737,167,170)) {
    polygon(ctx,survey.refinery);
    ctx.fillStyle='#685f501a';ctx.fill();
    ctx.lineWidth=.65;ctx.strokeStyle='#59524752';ctx.stroke();
  }
  const surfaces=port.waters;
  const all=new Path2D();
  let visible=false;
  for(const ring of surfaces) {
    if(!ring.length) continue;
    if(ring.every(p=>p.x<view.minX-12)||ring.every(p=>p.x>view.maxX+12)||
      ring.every(p=>p.y<view.minY-12)||ring.every(p=>p.y>view.maxY+12)) continue;
    visible=true;
    all.addPath(outline(ring));
  }
  if (!visible) return;
  ctx.save();
  ctx.fillStyle='#628487';
  ctx.fill(all);
  ctx.save();
  ctx.clip(all);
  const wash=ctx.createLinearGradient(-720,480,-400,1190);
  wash.addColorStop(0,'#839d97');
  wash.addColorStop(.32,'#668a8a');
  wash.addColorStop(1,'#436d79');
  ctx.fillStyle=wash;
  ctx.fill(all);
  ctx.lineJoin='round';
  for(const [w,colour] of [[17,'#c4c9a717'],[9,'#bed5ba2c'],[3,'#1e484950']] as const) {
    ctx.strokeStyle=colour;
    ctx.lineWidth=w;
    ctx.stroke(all);
  }
  // Deterministic low-contrast ripples. Phase is anchored in world space.
  const step = zoom >= 5 ? 8 : 28;
  ctx.lineWidth=Math.max(.07,.65/zoom);
  ctx.strokeStyle='#d1e3d840';
  ctx.beginPath();
  for(let y=Math.floor((view.minY-step)/step)*step;y<view.maxY+step;y+=step){
    for(let x=Math.floor((view.minX-step)/step)*step;x<view.maxX+step;x+=step){
      let seed=Math.imul(x,186701)^Math.imul(y,181081);
      const random=()=>{seed=Math.imul(1664525,seed)+1013904223|0;return (seed>>>0)/4294967296};
      for(let j=0;j<5;j++){
        const a=x+random()*step,b=y+random()*step,span=step*(.09+.27*random());
        ctx.moveTo(a,b);ctx.lineTo(a+span,b-span*.19);
      }
    }
  }
  ctx.stroke();
  ctx.restore();
  ctx.lineJoin='round';
  for (const ring of surfaces) {
    if (!ring.length) continue;
    const quay=ring===port.quay;
    const pts=quay ? ring : [...ring,ring[0]];
    stroke(ctx,pts,'#475e5a',quay?3.3:1.9);
    stroke(ctx,pts,quay?'#b6ad97':'#8e9982',quay?2.48:1.25);
    if (!quay || zoom<1.15) continue;
    stroke(ctx,pts,'#e3d8bf',.46);
    ctx.setLineDash([.22,4.28]);
    stroke(ctx,pts,'#716557',2.4);
    ctx.setLineDash([]);
    for(let i=1;i<pts.length;i++){
      const a=pts[i-1],b=pts[i],length=Math.hypot(b.x-a.x,b.y-a.y);
      if(length<22)continue;
      const angle=Math.atan2(b.y-a.y,b.x-a.x);
      for(let s=8;s<length-4;s+=16){
        const x=a.x+(b.x-a.x)*s/length,y=a.y+(b.y-a.y)*s/length;
        if (!near(view,x,y,4)) continue;
        at(ctx,{x,y,angle});
        ctx.fillStyle='#413e35';ctx.fillRect(-1.3,-1.24,2.6,2.48);
        ctx.fillStyle='#dbaf59';ctx.fillRect(-1,-1.2,.49,2.4);
        ctx.fillRect(.53,-1.2,.49,2.4);
        if(zoom>3)disc(ctx,0,0,.37,'#aa9272');
        ctx.restore();
      }
    }
  }
  ctx.restore();
}
