import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

const TARGETS = {
  yokkaichi: {
    raw: path.join(ROOT, 'scripts/raw/yokkaichi_osm.json'),
    basemap: path.join(ROOT, 'scripts/raw/yokkaichi_basemap_osm.json'),
    out: path.join(ROOT, 'public/maps/yokkaichi_jr_yard.json'),
  },
};

const rawArgs = process.argv.slice(2);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
  console.log(`Usage: node tools/osm-converter/run.mjs [target] [options]

Targets:
  all         Rebuild the two stations and the engineering proving ground
  oakridge    Compile the hand-authored Oakridge source
  proving     Build the trackwork proving ground
  yokkaichi   Convert JR Yokkaichi Station raw OSM data (default)

Options:
  --check     Verify byte equality against the built-in JSON files
  --dry-run   Run conversion & validation without writing output JSON
  --no-smooth Disable offline curvature smoothing
  --help, -h  Show this help message`);
  process.exit(0);
}

const targetArg = rawArgs.find((a) => !a.startsWith('--'));
const disableSmoothing = rawArgs.includes('--no-smooth');
const dryRun = rawArgs.includes('--dry-run');
const targetName = targetArg || 'yokkaichi';
const entryCode = `
  export { buildSignals44 } from './signals44';
  export { convertOsmToYardMap } from './convertOsm';
  export { yokkaichiProfile as profile } from './profiles/yokkaichi';
  export { buildProvingGround } from './provingGround';
  export { applyTrackwork } from './trackwork';
  export { validateMap } from '../../src/core/topology';
`;

const built = await esbuild.build({
  stdin: {
    contents: entryCode,
    resolveDir: __dirname,
    sourcefile: 'osm2yard-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  target: 'node20',
});

const code = built.outputFiles[0].text;
const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
const { convertOsmToYardMap, buildSignals44, profile, buildProvingGround, applyTrackwork, validateMap } = await import(dataUrl);

async function writeMap(name, data) {
  const validation = validateMap(data);
  if (!validation.valid) throw new Error(validation.errors.join('\n'));
  const out = path.join(ROOT, 'public/maps', name + '.json');
  const json = JSON.stringify(data);
  if (rawArgs.includes('--check')) {
    if (await fs.readFile(out, 'utf8') !== json) throw new Error('Map differs: ' + out);
  } else if (!dryRun) {
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, json, 'utf8');
  }
  console.log(name, data.nodes.length, 'nodes', data.facilities.length, 'facilities', rawArgs.includes('--check') ? 'byte-identical' : 'validated');
}

if (targetName === 'all' || targetName === 'oakridge') {
  const source = await fs.readFile(path.join(__dirname, 'profiles/oakridge.source.json'), 'utf8');
  await writeMap('industrial_branch_yard', applyTrackwork(JSON.parse(source)));
}
if (targetName === 'all' || targetName === 'proving') {
  await writeMap('trackwork_proving_ground', buildProvingGround());
}
if (targetName === 'oakridge' || targetName === 'proving') process.exit(0);
if (targetName !== 'all' && targetName !== 'yokkaichi') throw new Error('Unknown target ' + targetName);
const cfg = TARGETS.yokkaichi;

const rawJson = JSON.parse(await fs.readFile(cfg.raw, 'utf8'));
const rawBasemap = JSON.parse(await fs.readFile(cfg.basemap, 'utf8'));
const { mapData, report } = convertOsmToYardMap(rawJson, profile, rawBasemap, {
  disableSmoothing,
});

// Keep the legacy ID and bytes for saved 51-mast sessions.
const current = buildSignals44(mapData);
const outText = JSON.stringify(mapData);
await writeMap('yokkaichi_jr_yard', mapData);
await writeMap('yokkaichi_signals44', current);
console.log('Current map   :', current.id, current.signals.length, 'signals');

console.log('=== osm2yard Base Geometry / Legacy Map ===');
console.log(`Target        : ${targetName}`);
console.log(`Map ID        : ${report.mapId}`);
console.log(`Output        : ${cfg.out}${dryRun ? ' (dry-run, not written)' : ''} (${(Buffer.byteLength(outText, 'utf8') / 1024).toFixed(1)} KB)`);
console.log(`Dimensions    : ${report.bounds.widthM} m × ${report.bounds.heightM} m (northAngle=${report.northAngleDeg}°)`);
console.log(`Total track   : ${report.totalTrackKm} km`);
console.log(`Nodes         : ${report.nodes} (switches=${report.switches}, crossings=${report.crossings}, portals=${report.portals}, buffers=${report.buffers})`);
console.log(`Edges         : ${report.edges} (platforms=${report.platforms})`);
console.log(`Signals       : ${report.signals} (skipped cramped=${report.skippedSignals})`);
if (report.smoothStats) {
  const ss = report.smoothStats;
  console.log(
    `Smooth        : ${ss.smoothedEdges} edges smoothed (${ss.cubicEdges} cubic), ${ss.smoothedNodes} nodes, ${ss.smoothedTurnouts} turnouts, backoffs(curv=${ss.curvatureBackoffs}, clear=${ss.clearanceBackoffs}, sw=${ss.turnoutBackoffs}), avgKink ${ss.avgKinkBeforeDeg}°→${ss.avgKinkAfterDeg}°, maxKink ${ss.maxKinkBeforeDeg}°→${ss.maxKinkAfterDeg}°, allTurnoutsValid=${ss.allTurnoutsValid}`
  );
}
if (report.blockSubdivision) {
  const bs = report.blockSubdivision;
  console.log(
    `Block Split   : ${bs.subdividedEdges.length} edges split, max eligible ${bs.maxEligibleLenBeforeM}m → ${bs.maxEligibleLenAfterM}m, +${bs.addedBlockSignals} block signals`
  );
  for (const item of bs.subdividedEdges) {
    console.log(
      `  - ${item.originalCode} (${item.originalLengthM}m) → ${item.subCodes.join(' / ')} (max ${item.maxSubLengthM}m)`
    );
  }
}
if (report.basemapStats) {
  const b = report.basemapStats;
  console.log(`Basemap       : water=${b.waterPolygons}, waterways=${b.waterways}, landuse=${b.landusePolygons}, roads=${b.roads}, buildings=${b.buildings}, tanks/silos=${b.tanksAndSilos}`);
}
console.log(`Validation    : PASS (0 errors)`);
if (report.warnings.length > 0) {
  console.log(`Warnings (${report.warnings.length}):`);
  for (const w of report.warnings) console.log(`  - ${w}`);
}
