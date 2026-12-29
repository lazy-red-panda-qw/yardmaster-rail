import { describe, expect, it } from 'vitest';
import pgData from '../public/maps/trackwork_proving_ground.json';
import ykData from '../public/maps/yokkaichi_jr_yard.json';
import {
  activeIndex, commandThrowSwitch, createSimulationState, driveSwitch, getCompiledEdges, nodeRoutes,
  parseMapJson, routeWeight, stepSimulation, type Vec2, type YardMapData,
} from '../src/core';
import { invalidateMapCaches } from '../src/core/mapCache';
import { bladeThrow, getTrackDetail } from '../src/renderer/trackworkGeometry';
import { trackDimensions } from '../src/renderer/trackStandards';
import { segmentIntersection, solveBladeWindow } from '../src/renderer/turnoutPrimitives';

const pg = parseMapJson(JSON.stringify(pgData));
const yk = parseMapJson(JSON.stringify(ykData));
const detail = (map: YardMapData) => getTrackDetail(map, getCompiledEdges(map));
const cluster = (id: string) => detail(pg).clusters.find((c) => c.members.includes(id))!;
const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);
const norm = (p: Vec2) => Math.hypot(p.x, p.y);

describe('physical track dimensions', () => {
  it('keeps gauge, guard/wing clearances and point movement independent of signalling', () => {
    expect(trackDimensions(yk)).toMatchObject({ gauge: 1.067, guardGap: 0.042, crossingGap: 0.042 });
    expect(trackDimensions({ ...yk, signalSystem: 'CN', trackwork: undefined })).toEqual(trackDimensions(yk));
    expect(trackDimensions(pg)).toMatchObject({ gauge: 1.435, guardGap: 0.042, flareGap: 0.065 });
    const gb = { ...yk, trackwork: { profile: 'GB-inclined' } };
    expect(trackDimensions(gb)).toMatchObject({ gauge: 1.435, guardGap: 0.044, switchGap: 0.05 });
    expect(trackDimensions(gb, { ...pg.nodes[0], trackwork: { throw: 0.12 } }).throw).toBe(0.12);
    expect(trackDimensions(gb).throw).toBe(0.11);
    expect(() => trackDimensions({ ...pg, trackwork: { throw: 0.04 } })).toThrow();
    expect(() => trackDimensions({ ...yk, trackwork: { profile: 'missing' } })).toThrow();
  });

  it('inverts a shared tangent and stops before a compact throat', () => {
    const a = [0, 5, 11].map((d) => ({ d, x: d, y: 0, angle: 0 }));
    const b = a.map((p) => ({ ...p, y: Math.max(0, p.d - 5) / 20 }));
    const win = solveBladeWindow(a, b, 11, 0.012, 0.065, 0.23);
    expect(win.bladeStart).toBeCloseTo(5.24, 5);
    expect(win.planedEnd).toBeCloseTo(6.3, 5);
    expect(win.bladeEnd).toBeCloseTo(9.6, 5);
    expect(solveBladeWindow(a, b, 8.8, 0.012, 0.065, 0.23).bladeEnd).toBe(8.8);
    const late = [0, 10, 11].map((d) => ({ d, x: d, y: Math.max(0, d - 10) * 0.4, angle: 0 }));
    expect(solveBladeWindow(a, late, 11, 0.012, 0.065, 0.23).bladeStart).toBeCloseTo(10.03, 5);
  });

  for (const map of [pg, yk]) {
    it('checks every moving leaf on ' + map.id, () => {
      const { clusters } = detail(map);
      const blades = clusters.flatMap((c) => c.blades);
      const moving = new Set([...blades, ...clusters.flatMap((c) => c.hearts)].map((b) => b.nodeId));
      expect(moving).toEqual(new Set(map.nodes.filter((n) => n.kind === 'switch').map((n) => n.id)));
      expect(blades).toHaveLength(map === pg ? 28 : 70);
      for (const b of blades) {
        const d = b.dimensions;
        expect(b.bladeStart).toBeGreaterThanOrEqual(0);
        expect(b.bladeStart).toBeLessThan(b.planedEnd);
        expect(b.planedEnd).toBeLessThan(b.bladeEnd);
        const n = map.nodes.find((n) => n.id === b.nodeId)!;
        const grade = nodeRoutes(n)[0].turnoutNumber!;
        const length = b.bladeEnd - b.bladeStart;
        expect(length, n.name).toBeGreaterThan(grade >= 12 ? 2 : 0.7);
        expect(length).toBeLessThan(20);
        for (const { sections } of [b.straight, b.diverging]) {
          const tip = sections[0], heel = sections[sections.length - 1];
          expect(dist(tip.outer, tip.stock)).toBeLessThan(1e-6);
          expect(norm(tip.shift)).toBeCloseTo(d.throw, 6);
          expect(norm(tip.shift)).toBeGreaterThan(d.switchGap);
          expect(norm(heel.shift)).toBeLessThan(1e-8);
          expect(heel.width).toBeCloseTo(d.railHead, 6);
          expect(sections.every((p, i) => {
            const t = (p.s - tip.s) / length;
            return Number.isFinite(p.inner.x + p.inner.y + p.outer.x + p.outer.y) &&
              (i === 0 || p.width >= sections[i - 1].width) &&
              Math.abs(norm(p.shift) - d.throw * (1 - 3 * t * t + 2 * t ** 3)) < 1e-7;
          })).toBe(true);
        }
      }
    });
  }
});

describe('work zones, ports and running faces', () => {
  it('covers all eighteen exhibits, both dense Yokkaichi diamonds, and invalidates with the map', () => {
    const data = detail(pg);
    expect(detail(pg)).toBe(data);
    const panels = [...Array.from({ length: 13 }, (_, i) => 'T' + String(i + 1).padStart(2, '0')),
      'T14A', 'T15X', 'T16', 'S12', 'SP'];
    for (const id of panels) {
      const c = cluster(id);
      expect(c.bearers.length, id).toBeGreaterThan(0);
      expect(c.bearers.every(({ a, b }) => dist(a, b) >= data.dimensions.gauge + 0.95)).toBe(true);
    }
    expect(cluster('T14A')).toBe(cluster('T14B'));
    expect(cluster('T15X').members).toHaveLength(5);
    expect(data.exclusions.isExcluded('T15AX', 16)).toBe(true);
    expect(data.exclusions.isExcluded('T08D', 48)).toBe(false);
    for (const n of yk.nodes.filter((n) => n.kind === 'crossing')) {
      const c = detail(yk).clusters.find((c) => c.members.includes(n.id))!;
      expect(c.members.length).toBeGreaterThan(1);
      expect(c.bearers.some(({ a, b }) => dist(a, b) > 3.5)).toBe(true);
      expect(c.crossings.filter((x) => x.kind === 'K')).toHaveLength(2);
    }
    const local = structuredClone(pg);
    const first = detail(local);
    local.trackwork = { profile: 'JP-1067' };
    invalidateMapCaches(local);
    expect(detail(local)).not.toBe(first);
    expect(detail(local).dimensions.gauge).toBe(1.067);
  });

  it('uses nested and staggered three-ways, inside and outside slips, moving K points and fixed gauntlets', () => {
    const [a, b] = cluster('T07').blades;
    expect(dist(a.origin, b.origin)).toBe(0);
    expect(dist(a.diverging.sections[0].outer, b.straight.sections[0].inner)).toBeLessThan(1e-6);
    expect(dist(...(cluster('T08').blades.map((b) => b.origin) as [Vec2, Vec2]))).toBeCloseTo(7.5, 5);
    for (const id of ['T09', 'T10', 'T11']) {
      const c = cluster(id);
      const p = pg.nodes.find((n) => n.id === id)!.pos;
      const frog = Math.min(...c.crossings.filter((x) => x.kind === 'V').map((x) => dist(p, x.center)));
      expect(c.blades).toHaveLength(id === 'T09' ? 2 : 4);
      expect(c.blades.every((x) => (dist(x.origin, p) > frog) === (id === 'T11'))).toBe(true);
      expect(c.wings.length).toBeGreaterThanOrEqual(4);
      expect(c.guards.length).toBeGreaterThan(0);
    }
    expect(cluster('T12').hearts).toHaveLength(4);
    expect(cluster('T12').channels.filter((c) => c.kind === 'movingK').map((c) => c.route)).toEqual([0, 1, 0, 1]);
    const continuous = cluster('T13').guards.filter((g) => g.bbox.minX < 133 && g.bbox.maxX > 147);
    expect(continuous).toHaveLength(2);
    expect(cluster('T13').crossings.map((c) => c.kind).sort()).toEqual(['K', 'K', 'V', 'V']);
    expect(cluster('T16').blades).toHaveLength(0);
    expect(cluster('T16').crossings.map((c) => c.kind)).toEqual(['V', 'V']);
  });

  it('keeps clipped guard and wing segments clear of their neighbours', () => {
    const pointDistance = (p: Vec2, a: Vec2, b: Vec2) => {
      const dx = b.x - a.x, dy = b.y - a.y;
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / Math.max(1e-14, dx * dx + dy * dy);
      const u = Math.max(0, Math.min(1, t));
      return Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy);
    };
    for (const map of [pg, yk]) {
      const { dimensions: d, clusters } = detail(map);
      const limit = d.railHead + 2 * Math.min(d.guardGap, d.crossingGap);
      for (const c of clusters) {
        const lines = c.guards.concat(c.wings);
        let closest = Infinity;
        for (let i = 0; i < lines.length; i++) {
          for (const other of lines.slice(i + 1)) {
            const box = lines[i].bbox, b = other.bbox;
            if (box.minX > b.maxX || b.minX > box.maxX || box.minY > b.maxY || b.minY > box.maxY) continue;
            const a = lines[i].points, q = other.points;
            for (let j = 1; j < a.length; j++) for (let k = 1; k < q.length; k++) {
              const u = a[j - 1], v = a[j], x = q[k - 1], y = q[k];
              closest = Math.min(closest, segmentIntersection(u, v, x, y) ? 0 : Infinity,
                pointDistance(u, x, y), pointDistance(v, x, y), pointDistance(x, u, v), pointDistance(y, u, v));
            }
          }
        }
        expect(closest, c.id).toBeGreaterThanOrEqual(limit - 1e-7);
      }
    }
  });

  it('keeps straight check rails at their design gap and flares both ends', () => {
    const c = cluster('T04');
    const d = detail(pg).dimensions;
    const y = pg.nodes.find((n) => n.id === 'T04')!.pos.y;
    const line = c.guards.find((g) => g.points.every((p) => p.y < y))!;
    const gap = line.points.map((p) => (d.gauge - d.railHead) / 2 - Math.abs(p.y - y));
    expect(Math.min(...gap)).toBeCloseTo(d.guardGap, 6);
    expect(gap[0]).toBeCloseTo(d.flareGap, 6);
    expect(gap[gap.length - 1]).toBeCloseTo(d.flareGap, 6);
  });
});

describe('independent throw progression', () => {
  for (const id of ['T07', 'T08', 'T09', 'T10', 'T11', 'T12']) {
    it('cycles and reverses ' + id + ' without jumps', () => {
      const state = createSimulationState(pg);
      const sw = state.switches[id];
      const count = nodeRoutes(pg.nodes.find((n) => n.id === id)!).length;
      const c = cluster(id);
      const positions = () => [
        ...c.blades.map((b) => bladeThrow(b, sw)),
        ...c.hearts.map((h) => routeWeight(sw, h.route)),
      ];
      const start = activeIndex(sw);
      for (let k = 0; k < count; k++) {
        let last = positions();
        expect(commandThrowSwitch(state, id)).toBe(true);
        for (let j = 0; j < 100 && sw.moving; j++) {
          stepSimulation(state, 0.05);
          const next = positions();
          expect(next.every((v, i) => v >= 0 && v <= 1 && Math.abs(v - last[i]) < 0.12)).toBe(true);
          last = next;
        }
        expect(activeIndex(sw)).toBe((start + k + 1) % count);
        expect(sw.startRouteWeights).toBeUndefined();
      }
      // Both through diagonals of a slip use normal blade positions.
      // Demand movement from exactly the pairs on each connector.
      const routes = nodeRoutes(pg.nodes.find((n) => n.id === id)!);
      const slip = pg.nodes.find((n) => n.id === id)!.assemblyKind!.includes('slip');
      if (slip) {
        driveSwitch(sw, count, 1);
        stepSimulation(state, 0.22);
        expect(routeWeight(sw, 1)).toBeGreaterThan(0);
        expect(positions()).toEqual(c.blades.map(() => 0));
      }
      const destination = slip ? routes.find((r) => r.kind === 'diverging')!.index : (start + 1) % count;
      driveSwitch(sw, count, destination);
      stepSimulation(state, 0.22);
      const before = positions();
      expect(before.some((x) => x > 0 && x < 1)).toBe(true);
      if (slip) expect(before.filter((x) => x > 0)).toHaveLength(2);
      driveSwitch(sw, count, start);
      expect(positions()).toEqual(before);
    });
  }
});
