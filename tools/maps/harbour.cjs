// Source geometries are compiled outside the game. Only metre coordinates
// and the provenance of the photographic landmarks ship in the renderer.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {root,id,survey,project}=require('./surveySource.cjs');
const base=survey('yokkaichi_basemap_osm');
const rail=survey('yokkaichi_osm');
const chain=(read,ids)=>{
  const result=[];
  for (const n of ids) {
    const {points}=read(n);
    if (result.length) assert.deepEqual(result.pop(),points[0]);
    result.push(...points);
  }
  return result;
};
const bridge=chain(rail,[1448160887,510043295,1448160886]);
assert.equal(rail(510043295).tags.bridge,'movable');
const coast=chain(base,[131057086,131049288,657637005]);
assert.deepEqual(coast.at(-1),base(240932789).points[0]);
const cylinders=Array.from({length:10},(_,i)=>{
  const way=240932646+i, pts=base(way).points.slice(0,-1);
  assert.equal(pts.length,16);
  const x=pts.reduce((s,p)=>s+p.x,0)/pts.length;
  const y=pts.reduce((s,p)=>s+p.y,0)/pts.length;
  const radii=pts.map(p=>Math.hypot(p.x-x,p.y-y));
  assert(Math.max(...radii)-Math.min(...radii)<1);
  return {way,x:+x.toFixed(2),y:+y.toFixed(2),r:+(radii.reduce((a,b)=>a+b)/pts.length).toFixed(2)};
});
// Full aerial frames stay at the source. These points were read from
// 256 px GSI seamlessphoto tiles, z=18. The silhouette radii are estimates.
const aerial=(tx,ty,x,y)=>project({
  lon:(tx+x/256)/2**18*360-180,
  lat:Math.atan(Math.sinh(Math.PI*(1-2*(ty+y/256)/2**18)))*180/Math.PI,
});
const silos=[[46,35,17],[83,31,15],[92,80,13],[121,78,12],[118,181,16]].map(([x,y,r])=>{
  const p=aerial(230569,103871,x,y),q=aerial(230569,103871,x+r,y);
  return {...p,r:+Math.hypot(p.x-q.x,p.y-q.y).toFixed(2)};
});
const result={
  id, attribution:'© OpenStreetMap contributors (ODbL) / 国土地理院 全国最新写真',
  bridge, piers:[1448165396,1448165397].map(id=>base(id).points.slice(0,-1)),
  coast, eastBank:base(1459229687).points.slice(20,28),
  canalMouth:base(240932789).points.slice(0,3),
  refinery:base(240932636).points.slice(0,-1), cylinders, silos,
  workshops:[240932770,240932771,240932773,240932775,240932780,240932782].map(id=>base(id).points.slice(0,-1)),
  cementShed:base(1454653151).points.slice(0,-1),
  belt:[aerial(230568,103871,228,100),aerial(230568,103871,230,245)],
  tower:aerial(230569,103871,64,46),
};
const file=path.join(root,'src/renderer/yokkaichiHarbour.json');
if (process.argv.includes('--write')) fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n');
else assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),result);
console.log('Verified harbour. Rail joints, tank roofs and silo footprints:',
  bridge.length,cylinders.length,silos.length);
