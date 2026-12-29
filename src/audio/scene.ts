import type { ConsistGeometrySnapshot, MapBounds, SimState, Vec2, Vehicle } from '../core/types';

export interface Listener { cx: number; cy: number; zoom: number; viewBounds: MapBounds }
export type Geometry = Record<string, ConsistGeometrySnapshot>;
export type Loop = 'diesel' | 'traction' | 'rail' | 'brake' | 'air' | 'servo';
export type Strike = 'couple' | 'release' | 'latch' | 'notice';
export type Channel = 'trains' | 'equipment' | 'alerts';
export interface Mix { gain: number; pan: number; cutoff: number; rate: number }
export interface Voice extends Mix { key: string; sound: Loop; channel: Channel }
export interface EventSound extends Mix { sound: Strike; channel: Channel }

const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const maxLoops = 12;

export function spatialMix(cam: Listener, pos: Vec2) {
  const dx = pos.x - cam.cx, dy = pos.y - cam.cy;
  const width = Math.max(1, cam.viewBounds.maxX - cam.viewBounds.minX);
  const height = Math.max(1, cam.viewBounds.maxY - cam.viewBounds.minY);
  // Pulling back raises the listener. Sound also falls off outside the visible yard.
  const altitude = 95 / Math.max(0.01, cam.zoom);
  const distance = Math.hypot(dx, dy, altitude);
  const outside = Math.hypot(Math.max(0, Math.abs(dx)-width/2), Math.max(0, Math.abs(dy)-height/2));
  const gain = 1 / (1 + (distance/35)**2) / (1 + (outside/22)**2);
  return { gain, pan: clamp(1.7*dx/width, -0.94, 0.94), cutoff: 750 + 11250*Math.sqrt(gain) };
}

function engine(v: Vehicle): 'traction' | 'diesel' | undefined {
  if (v.modelId === 'JRC_313_1300') return v.unitRole === 'motorCab' ? 'traction' : undefined;
  if (v.modelId === 'DB_BR185') return 'traction';
  if (v.isLocomotive || v.modelId === 'JRC_KIHA75' || v.modelId === 'JRC_HC85' || v.modelId === 'JRC_LOCAL') return 'diesel';
}

interface Snapshot {
  time: number;
  dispatched: number;
  speeds: Map<string, number>;
  switches: Map<string, string>;
  cars: Set<string>;
  links: Map<string, { a: string; b: string; pos: Vec2 }>;
}

// Keep value snapshots only. The simulation mutates consists and switches in place.
export class SoundScene {
  private previous?: Snapshot;

  reset() {
    this.previous = undefined;
  }

  sample(state: SimState, geos: Geometry, cam: Listener) {
    const voices: Voice[] = [], events: EventSound[] = [];
    const last = this.previous;
    const prev = last && state.simTimeSec >= last.time ? last : undefined;
    const now: Snapshot = {
      time: state.simTimeSec, dispatched: state.dispatchedCount, speeds: new Map(),
      switches: new Map(), cars: new Set(), links: new Map(),
    };
    const loop = (id: string, sound: Loop, pos: Vec2, level: number, rate: number) => {
      const mix = spatialMix(cam, pos);
      const gain = mix.gain * level;
      if (gain > 0.002) voices.push({ ...mix, key: sound + ':' + id, sound, rate, gain,
        channel: sound === 'servo' || sound === 'air' ? 'equipment' : 'trains' });
    };
    const strike = (sound: Strike, pos: Vec2) => {
      const mix = spatialMix(cam, pos);
      if (mix.gain > 0.006) events.push({ ...mix, sound, rate: 1, channel: 'equipment' });
    };

    for (const train of state.consists) {
      const geo = geos[train.id];
      if (!geo || train.dispatched || train.derailed) continue;
      const speed = Math.abs(train.speed);
      const dt = prev ? now.time - prev.time : 0;
      const delta = speed - (prev?.speeds.get(train.id) ?? speed);
      const accel = dt > 0 ? delta/dt : 0;
      now.speeds.set(train.id, speed);
      const load = clamp((train.manualThrottle ?? (accel > 0.05 ? 80 : 0)) / 100);
      let nearest: Vec2 | undefined, closest = Infinity;
      for (let i = 0; i < train.vehicles.length; i++) {
        const v = train.vehicles[i], p = geo.vehiclePoses[i];
        if (!p) continue;
        now.cars.add(v.id);
        if (i > 0) {
          const a = train.vehicles[i-1].id, b = v.id;
          const q = geo.vehiclePoses[i-1];
          const key = JSON.stringify(a < b ? [a,b] : [b,a]);
          const pos = { x:(p.x+q.x)/2, y:(p.y+q.y)/2 };
          now.links.set(key, {a,b,pos});
          if (prev && !prev.links.has(key) && prev.cars.has(a) && prev.cars.has(b)) strike('couple', pos);
        }
        if (geo.vehicleOutDistM[i] > 0) continue;
        const d = (p.x-cam.cx)**2 + (p.y-cam.cy)**2;
        if (d < closest) { closest = d; nearest = p; }
        const power = engine(v);
        if (power === 'diesel') {
          const rev = clamp(speed/26 + load*0.6);
          loop(v.id, power, p, 0.26 + rev*0.46, 0.85 + rev*0.67);
        } else if (power === 'traction' && speed > 0.1) {
          loop(v.id, power, p, 0.18 + load*0.25, 0.6 + clamp(speed/30)*1.3);
        }
      }
      if (!nearest) continue;
      if (speed > 0.1) {
        loop(train.id, 'rail', nearest, Math.min(0.84, 0.185*Math.sqrt(speed)), 0.35 + Math.min(1.9, speed/13));
        if (accel < -0.08 || train.dragWarning) loop(train.id, 'brake', nearest, 0.3, 0.94 + clamp(speed/24)*0.14);
      }
      if (train.charging || train.pendingCut || (train.airUntilSec ?? 0) > now.time) {
        loop(train.id, 'air', nearest, 0.55, 1);
      }
    }
    if (prev) {
      for (const [key, link] of prev.links) {
        if (!now.links.has(key) && now.cars.has(link.a) && now.cars.has(link.b)) strike('release', link.pos);
      }
      if (now.dispatched > prev.dispatched) {
        events.push({sound:'notice', channel:'alerts', gain:0.55, pan:0, cutoff:9000, rate:1});
      }
    }
    for (const node of state.map.nodes) {
      const sw = state.switches[node.id];
      if (!sw) continue;
      const route = String(sw.routeIndex ?? sw.position);
      now.switches.set(node.id, route);
      if (sw.moving && state.upgrades.electricSwitches) loop(node.id, 'servo', node.pos, 0.44, 1);
      if (prev?.switches.has(node.id) && prev.switches.get(node.id) !== route) strike('latch', node.pos);
    }
    this.previous = now;
    return {
      voices: voices.sort((a,b) => b.gain-a.gain).slice(0, maxLoops),
      events: events.sort((a,b) => b.gain-a.gain).slice(0, 4),
    };
  }
}
