// Refresh the small, renderer-only station survey from the existing local OSM extracts.
// No changes to gameplay maps, saved map identities or track coordinates.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {root,id,survey}=require('./surveySource.cjs');

function extract(file, ways) {
  const read=survey(file);
  return Object.fromEntries(Object.entries(ways).map(([kind,way])=>{
    const w = read(way);
    assert(w && w.nodes[0]===w.nodes.at(-1), 'Missing closed OSM way ' + way);
    if (kind==='bridge') assert.equal(w.tags.layer,'1');
    if (kind==='shelter') assert.equal(w.tags.building,'roof');
    if (kind==='island') assert.equal(w.tags.railway,'platform');
    return [kind,{way,points:w.points.slice(0,-1)}];
  }));
}
const result = { id, attribution:'© OpenStreetMap contributors (ODbL)',
  ...extract('yokkaichi_osm',{island:240932944}),
  ...extract('yokkaichi_basemap_osm',{shelter:240932692,bridge:240932736,annex:240932713}) };
const file = path.join(root,'src/renderer/yokkaichiStation.json');
const data = JSON.stringify(result,null,2)+'\n';
if (process.argv.includes('--write')) fs.writeFileSync(file,data);
else assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),result);
console.log('Verified four Yokkaichi ways', result.id);
