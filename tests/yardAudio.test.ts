import { describe, expect, it } from 'vitest';
import jr from '../public/maps/yokkaichi_signals44.json';
import oak from '../public/maps/industrial_branch_yard.json';
import { commandThrowSwitch, computeAllGeometries, createNewGame, parseMapJson, stepSimulation } from '../src/core';
import { SoundScene, spatialMix } from '../src/audio/scene';
import { defaults, parseSettings } from '../src/audio/yardAudio';

const fresh = (data: unknown) => createNewGame(parseMapJson(JSON.stringify(data)));
function at(pos: { x:number; y:number }, zoom=16) {
  const { x:cx, y:cy } = pos;
  return { cx, cy, zoom, viewBounds:{ minX:cx-800/zoom, maxX:cx+800/zoom, minY:cy-450/zoom, maxY:cy+450/zoom } };
}

describe('yard acoustics', () => {
  it('attenuates and darkens with distance and zoom, and pans symmetrically', () => {
    const p = { x:10, y:20 };
    const cam = at(p);
    const center = spatialMix(cam,p);
    const left = spatialMix(cam,{x:-20,y:20});
    const right = spatialMix(cam,{x:40,y:20});
    const wide = spatialMix(at(p,0.6),p);
    expect(center.pan).toBe(0);
    expect(left.pan).toBeLessThan(0);
    expect(left.pan).toBe(-right.pan);
    expect(left.gain).toBe(right.gain);
    expect(left.gain).toBeLessThan(center.gain);
    expect(wide.gain).toBeLessThan(left.gain);
    expect(wide.cutoff).toBeLessThan(center.cutoff);
    expect(spatialMix(cam,{x:1200,y:200}).gain).toBeLessThan(0.001);
  });

  it('follows a real point throw and emits exactly one lock impact, even at high time scales', () => {
    const s = fresh(jr);
    const scene = new SoundScene();
    const node = s.map.nodes.find(n => n.name === 'SW49')!;
    const listen = () => scene.sample(s,computeAllGeometries(s),at(node.pos));
    expect(listen().events).toHaveLength(0);
    expect(commandThrowSwitch(s,node.id)).toBe(true);
    expect(listen().voices.some(v => v.sound === 'servo')).toBe(true);
    for (let i=0; i<10; i++) stepSimulation(s,0.1);
    expect(listen().events.map(e => e.sound)).toEqual(['latch']);
    expect(listen().events).toHaveLength(0);
    expect(commandThrowSwitch(s,node.id)).toBe(true);
    for (let i=0; i<10; i++) stepSimulation(s,0.1);
    expect(listen().events.map(e => e.sound)).toEqual(['latch']);
  });

  it('localizes wheels along an unpowered cut in reverse and detects braking and charging', () => {
    const s = fresh(oak);
    const scene = new SoundScene();
    const cut = s.consists[1];
    const geos = computeAllGeometries(s);
    const poses = geos[cut.id].vehiclePoses;
    const cam = at(poses[poses.length-1]);
    const listen = () => scene.sample(s,geos,cam).voices;
    cut.speed = -3;
    const wheel = listen().find(v => v.sound === 'rail')!;
    expect(wheel.pan).toBeCloseTo(0);
    s.simTimeSec += 0.1;
    cut.speed = -2.9;
    cut.charging = { start:s.simTimeSec, initialKpa:100, seconds:10 };
    expect(listen().map(v => v.sound)).toEqual(expect.arrayContaining(['brake','air','rail']));
  });

  it('distinguishes actual links from reversing a consist, entering, leaving and rewinding', () => {
    const s = fresh(oak);
    const scene = new SoundScene();
    const train = s.consists[1];
    const cam = at(computeAllGeometries(s)[train.id].vehiclePoses[2]);
    const events = () => scene.sample(s,computeAllGeometries(s),cam).events.map(e => e.sound);
    expect(events()).toEqual([]);
    train.vehicles.reverse();
    expect(events()).toEqual([]);
    const split = { ...train, id:'rear', vehicles:train.vehicles.splice(2) };
    s.consists.push(split);
    expect(events()).toEqual(['release']);
    train.vehicles.push(...split.vehicles);
    s.consists.pop();
    expect(events()).toEqual(['couple']);
    train.dispatched = true;
    s.dispatchedCount++;
    s.simTimeSec += 1;
    expect(events()).toEqual(['notice']);
    train.dispatched = false;
    s.simTimeSec -= 1;
    expect(events()).toEqual([]);
    scene.reset();
    expect(events()).toEqual([]);
  });

  it('limits invalid settings and keeps mute independent of each slider', () => {
    expect(parseSettings(null)).toEqual(defaults);
    expect(parseSettings('{"trains":-5,"master":160,"alerts":"off","muted":true}'))
      .toEqual({...defaults,trains:0,master:100,muted:true});
    expect(() => parseSettings('{')).toThrow();
  });
});
