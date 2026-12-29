const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const load = require('node:module').createRequire(path.join(root, 'package.json'));
const built = load('esbuild').buildSync({
  entryPoints: [path.join(root,'tools/osm-converter/profiles/yokkaichi.ts')],
  bundle:true, write:false, format:'cjs', platform:'node',
});
const mod = { exports:{} };
new Function('module','exports','require',built.outputFiles[0].text)(mod,mod.exports,load);
const { id, originLat, originLon, rotationDeg } = mod.exports.yokkaichiProfile;
const theta = rotationDeg * Math.PI / 180;

// Projection shared by both renderer-only extracts. Keep in step with convertOsm.
function project(n) {
  const x = (n.lon-originLon) * 111319.5 * Math.cos(originLat * Math.PI/180);
  const y = -(n.lat-originLat) * 110939.7;
  return {x:+(x*Math.cos(theta)-y*Math.sin(theta)).toFixed(3),
    y:+(x*Math.sin(theta)+y*Math.cos(theta)).toFixed(3)};
}

function survey(file) {
  const input=JSON.parse(fs.readFileSync(path.join(root,'scripts/raw',file+'.json'),'utf8'));
  const nodes=new Map(input.elements.filter(n=>n.type==='node').map(n=>[n.id,n]));
  const ways=new Map(input.elements.filter(n=>n.type==='way').map(n=>[n.id,n]));
  return key=>{
    const w=ways.get(key);
    assert(w, 'Missing way '+key);
    const points=w.nodes.map(ref=>{
      assert(nodes.has(ref), 'Missing OSM node '+ref);
      return project(nodes.get(ref));
    });
    return {...w,points};
  };
}
module.exports={root,id,project,survey};
