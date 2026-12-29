import { expect, it } from 'vitest';
import oak from '../public/maps/industrial_branch_yard.json';
import { computeAllGeometries, createNewGame, parseMapJson } from '../src/core';
import { SoundScene, spatialMix } from '../src/audio/scene';
import recordings from '../src/audio/recordings.json';

const camera = { cx:0, cy:0, zoom:16, viewBounds:{ minX:-40, maxX:40, minY:-24, maxY:24 } };

it('keeps both ears in the sound field and recentres distant sources', () => {
  const pan = (x:number) => spatialMix(camera,{ x,y:0 }).pan;
  for (let x=1; x<=200; x++) {
    expect(pan(x)).toBeGreaterThan(0);
    expect(pan(-x)).toBeCloseTo(-pan(x));
    // Equal-power panning of the upper band. Low frequencies stay at centre.
    expect(Math.tan((1+pan(x))*Math.PI/4)).toBeLessThan(1.42);
  }
  expect(pan(120)).toBeLessThan(pan(40));
});

it('changes the cadence of paired impacts with speed without transposing the steel', () => {
  function run(speed: number) {
    const s = createNewGame(parseMapJson(JSON.stringify(oak)));
    const t = s.consists[0], scene = new SoundScene(), geos = computeAllGeometries(s);
    t.speed = speed;
    const p = geos[t.id].vehiclePoses[0];
    const events = [];
    for (let i=0; i<150; i++) {
      s.simTimeSec += 0.05;
      const frame = scene.sample(s,geos,{...camera,cx:p.x,cy:p.y});
      events.push(...frame.events.filter(e => e.sound.startsWith('joint')));
    }
    return events;
  }
  expect(run(0)).toHaveLength(0);
  const slow = run(2), fast = run(-8);
  expect(slow.length).toBeGreaterThan(2);
  expect(fast.length).toBeGreaterThan(3*slow.length);
  expect(fast.slice(0,slow.length).map(e => [e.sound,e.rate])).toEqual(slow.map(e => [e.sound,e.rate]));
  for (const e of fast) expect(e.sound in recordings).toBe(true);
});

it('fades the separate engine load recording in and out while preserving idle', () => {
  const s = createNewGame(parseMapJson(JSON.stringify(oak))), t = s.consists[0];
  const scene = new SoundScene(), geos = computeAllGeometries(s);
  const p = geos[t.id].vehiclePoses[0];
  const sample = () => {
    s.simTimeSec += 0.05;
    const { voices } = scene.sample(s,geos,{ ...camera,cx:p.x,cy:p.y });
    expect(voices.some(v => v.sound === 'diesel')).toBe(true);
    return voices.find(v => v.sound === 'power')?.gain ?? 0;
  };
  expect(sample()).toBe(0);
  t.manualThrottle = 95;
  const start = sample();
  expect(start).toBeGreaterThan(0);
  for (let i=0; i<12; i++) sample();
  const high = sample();
  expect(high).toBeGreaterThan(start);
  t.manualThrottle = 0;
  const tail = sample();
  expect(tail).toBeGreaterThan(0);
  expect(tail).toBeLessThan(high);
});
