import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import { compileMapEdges, sampleEdge } from '../../../src/core/geometry';
import { parseMapJson } from '../../../src/core/mapLoader';
import { validateMap } from '../../../src/core/topology';
import type { TrackEdge, TrackNode, YardMapData } from '../../../src/core/types';
import {
  computeSignalWorldAnchor,
  getYardTrackStaticCache,
} from '../../../src/renderer/switchGeometry';
import { splitCubicAtArcLengths } from '../convertOsm';
import { smoothMapGeometry } from '../smoothGeometry';

function tangentAngleDeg(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
}

function angleDiffDeg(aDeg: number, bDeg: number): number {
  let d = Math.abs(aDeg - bDeg) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

describe('Phase 3.2e-B railway geometry smoothing & De Casteljau split', () => {
  it('makes ordinary degree-2 junction tangents G1 continuous (< 1 deg)', () => {
    const nodes: TrackNode[] = [
      { id: 'N0', kind: 'buffer', pos: { x: 0, y: 0 } },
      { id: 'N1', kind: 'junction', pos: { x: 80, y: 0 } },
      { id: 'N2', kind: 'buffer', pos: { x: 160, y: 29 } }, // ~20 deg bend
    ];
    const edges: TrackEdge[] = [
      { id: 'E1', code: 'M1', name: 'M1', fromNodeId: 'N0', toNodeId: 'N1', trackType: 'mainline', maxSpeedMps: 14, geometry: { type: 'line' } },
      { id: 'E2', code: 'M2', name: 'M2', fromNodeId: 'N1', toNodeId: 'N2', trackType: 'mainline', maxSpeedMps: 14, geometry: { type: 'line' } },
    ];

    const res = smoothMapGeometry(nodes, edges);
    expect(res.edges[0].geometry.type).toBe('cubic');
    expect(res.edges[1].geometry.type).toBe('cubic');

    const map: YardMapData = {
      id: 't_bend',
      name: 't_bend',
      description: '',
      version: '1.0.0',
      bounds: { minX: -20, maxX: 180, minY: -20, maxY: 60 },
      nodes,
      edges: res.edges,
      signals: [],
      initialConsists: [],
    };
    const comp = compileMapEdges(map);
    const e1End = sampleEdge(comp['E1'], comp['E1'].length - 0.1);
    const e2Start = sampleEdge(comp['E2'], 0.1);
    const diff = angleDiffDeg((e1End.angle * 180) / Math.PI, (e2Start.angle * 180) / Math.PI);
    expect(diff).toBeLessThan(1.0);
  });

  it('preserves protected straight platform track (< 0.05m deviation) while blending approach curve', () => {
    const nodes: TrackNode[] = [
      { id: 'N0', kind: 'buffer', pos: { x: 0, y: 0 } },
      { id: 'N1', kind: 'junction', pos: { x: 120, y: 0 } },
      { id: 'N2', kind: 'buffer', pos: { x: 200, y: 18 } },
    ];
    const edges: TrackEdge[] = [
      { id: 'E_PLAT', code: 'P1', name: '站台1', fromNodeId: 'N0', toNodeId: 'N1', trackType: 'platform', maxSpeedMps: 6, geometry: { type: 'line' } },
      { id: 'E_APP', code: 'L1', name: '引线', fromNodeId: 'N1', toNodeId: 'N2', trackType: 'lead', maxSpeedMps: 8, geometry: { type: 'line' } },
    ];

    const res = smoothMapGeometry(nodes, edges);
    const map: YardMapData = {
      id: 't_plat',
      name: 't_plat',
      description: '',
      version: '1.0.0',
      bounds: { minX: -20, maxX: 220, minY: -20, maxY: 40 },
      nodes,
      edges: res.edges,
      signals: [],
      initialConsists: [],
    };
    const comp = compileMapEdges(map);

    // Straight platform must remain straight (max lateral deviation < 0.05m)
    let maxDev = 0;
    for (const sp of comp['E_PLAT'].samples) {
      maxDev = Math.max(maxDev, Math.abs(sp.y));
    }
    expect(maxDev).toBeLessThan(0.05);

    // Curved approach leaves junction tangentially (< 1 deg)
    const appStart = sampleEdge(comp['E_APP'], 0.05);
    expect(angleDiffDeg((appStart.angle * 180) / Math.PI, 0)).toBeLessThan(1.0);
  });

  it('keeps 4-way diamond crossing opposite pairs 180 deg collinear', () => {
    const nodes: TrackNode[] = [
      { id: 'N_W', kind: 'buffer', pos: { x: -100, y: 0 } },
      { id: 'N_E', kind: 'buffer', pos: { x: 100, y: 4 } },
      { id: 'N_N', kind: 'buffer', pos: { x: -2, y: -80 } },
      { id: 'N_S', kind: 'buffer', pos: { x: 2, y: 80 } },
      {
        id: 'N_X',
        name: 'X1',
        kind: 'crossing',
        pos: { x: 0, y: 0 },
        crossingConfig: { pairA: ['E_W', 'E_E'], pairB: ['E_N', 'E_S'] },
      },
    ];
    const edges: TrackEdge[] = [
      { id: 'E_W', code: 'W', name: 'W', fromNodeId: 'N_W', toNodeId: 'N_X', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_E', code: 'E', name: 'E', fromNodeId: 'N_X', toNodeId: 'N_E', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_N', code: 'N', name: 'N', fromNodeId: 'N_N', toNodeId: 'N_X', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_S', code: 'S', name: 'S', fromNodeId: 'N_X', toNodeId: 'N_S', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
    ];

    const res = smoothMapGeometry(nodes, edges);
    const map: YardMapData = {
      id: 't_cross',
      name: 't_cross',
      description: '',
      version: '1.0.0',
      bounds: { minX: -120, maxX: 120, minY: -100, maxY: 100 },
      nodes,
      edges: res.edges,
      signals: [],
      initialConsists: [],
    };
    const comp = compileMapEdges(map);

    const wEnd = sampleEdge(comp['E_W'], comp['E_W'].length - 0.1);
    const eStart = sampleEdge(comp['E_E'], 0.1);
    expect(angleDiffDeg((wEnd.angle * 180) / Math.PI, (eStart.angle * 180) / Math.PI)).toBeLessThan(0.5);

    const nEnd = sampleEdge(comp['E_N'], comp['E_N'].length - 0.1);
    const sStart = sampleEdge(comp['E_S'], 0.1);
    expect(angleDiffDeg((nEnd.angle * 180) / Math.PI, (sStart.angle * 180) / Math.PI)).toBeLessThan(0.5);
  });

  it('smooths turnout crossover into an S-curve while preserving switch topology, frog validity & track clearance', () => {
    const nodes: TrackNode[] = [
      { id: 'NW1', kind: 'buffer', pos: { x: 0, y: 0 } },
      {
        id: 'SW1',
        name: 'SW1',
        kind: 'switch',
        pos: { x: 60, y: 0 },
        switchConfig: {
          facingEdgeId: 'E_M1',
          straightEdgeId: 'E_M2',
          divergingEdgeId: 'E_XO',
          initialState: 'straight',
        },
      },
      { id: 'NE1', kind: 'buffer', pos: { x: 180, y: 0 } },
      { id: 'NW2', kind: 'buffer', pos: { x: 0, y: 4.5 } },
      {
        id: 'SW2',
        name: 'SW2',
        kind: 'switch',
        pos: { x: 88, y: 4.5 }, // ~9 deg crossover angle
        switchConfig: {
          facingEdgeId: 'E_Y2',
          straightEdgeId: 'E_Y1',
          divergingEdgeId: 'E_XO',
          initialState: 'straight',
        },
      },
      { id: 'NE2', kind: 'buffer', pos: { x: 180, y: 4.5 } },
    ];
    const edges: TrackEdge[] = [
      { id: 'E_M1', code: 'M1', name: 'M1', fromNodeId: 'NW1', toNodeId: 'SW1', trackType: 'mainline', maxSpeedMps: 14, geometry: { type: 'line' } },
      { id: 'E_M2', code: 'M2', name: 'M2', fromNodeId: 'SW1', toNodeId: 'NE1', trackType: 'mainline', maxSpeedMps: 14, geometry: { type: 'line' } },
      { id: 'E_Y1', code: 'Y1', name: 'Y1', fromNodeId: 'NW2', toNodeId: 'SW2', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_Y2', code: 'Y2', name: 'Y2', fromNodeId: 'SW2', toNodeId: 'NE2', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      { id: 'E_XO', code: 'XO', name: 'XO', fromNodeId: 'SW1', toNodeId: 'SW2', trackType: 'lead', maxSpeedMps: 7, geometry: { type: 'line' } },
    ];

    const res = smoothMapGeometry(nodes, edges);
    expect(res.stats.allTurnoutsValid).toBe(true);
    const xo = res.edges.find((e) => e.id === 'E_XO')!;
    expect(xo.geometry.type).toBe('cubic');

    const map: YardMapData = {
      id: 't_xo',
      name: 't_xo',
      description: '',
      version: '1.0.0',
      bounds: { minX: -20, maxX: 200, minY: -20, maxY: 30 },
      nodes,
      edges: res.edges,
      signals: [],
      initialConsists: [],
    };
    const comp = compileMapEdges(map);
    const cache = getYardTrackStaticCache(map, comp);
    expect(cache.turnouts['SW1']?.frog.frogValid).toBe(true);
    expect(cache.turnouts['SW2']?.frog.frogValid).toBe(true);
    expect(Number.isFinite(cache.turnouts['SW1']!.frog.theoreticalTip.x)).toBe(true);
    expect(Number.isFinite(cache.turnouts['SW2']!.frog.theoreticalTip.x)).toBe(true);

    // Parallel tracks remain >= 4.15m apart (original 4.5m)
    let minGap = Infinity;
    for (const sp of comp['E_M1'].samples) {
      for (const sp2 of comp['E_Y1'].samples) {
        const d = Math.hypot(sp.x - sp2.x, sp.y - sp2.y);
        if (d < minGap) minGap = d;
      }
    }
    expect(minGap).toBeGreaterThanOrEqual(4.15);
  });

  it('splits cubic curves losslessly via De Casteljau preserving arc length and G1 continuity', () => {
    const p0 = { x: 0, y: 0 };
    const c1 = { x: 100, y: 0 };
    const c2 = { x: 200, y: 80 };
    const p3 = { x: 300, y: 80 };

    const wholeMap: YardMapData = {
      id: 't_whole',
      name: 't_whole',
      description: '',
      version: '1.0.0',
      bounds: { minX: -10, maxX: 310, minY: -10, maxY: 90 },
      nodes: [
        { id: 'A', kind: 'buffer', pos: p0 },
        { id: 'B', kind: 'buffer', pos: p3 },
      ],
      edges: [
        { id: 'E', code: 'E', name: 'E', fromNodeId: 'A', toNodeId: 'B', trackType: 'mainline', maxSpeedMps: 14, geometry: { type: 'cubic', control1: c1, control2: c2 } },
      ],
      signals: [],
      initialConsists: [],
    };
    const wholeLen = compileMapEdges(wholeMap)['E'].length;
    const parts = splitCubicAtArcLengths(p0, c1, c2, p3, [wholeLen / 3, (wholeLen * 2) / 3]);
    expect(parts).toHaveLength(3);

    const nodes: TrackNode[] = [
      { id: 'A', kind: 'buffer', pos: parts[0].p0 },
      { id: 'J1', kind: 'junction', pos: parts[0].p3 },
      { id: 'J2', kind: 'junction', pos: parts[1].p3 },
      { id: 'B', kind: 'buffer', pos: parts[2].p3 },
    ];
    const edges: TrackEdge[] = parts.map((sc, i) => ({
      id: `S${i + 1}`,
      code: `S${i + 1}`,
      name: `S${i + 1}`,
      fromNodeId: nodes[i].id,
      toNodeId: nodes[i + 1].id,
      trackType: 'mainline',
      maxSpeedMps: 14,
      geometry: { type: 'cubic', control1: sc.c1, control2: sc.c2 },
    }));
    const splitComp = compileMapEdges({ ...wholeMap, id: 't_split', nodes, edges });
    const sumLen = splitComp['S1'].length + splitComp['S2'].length + splitComp['S3'].length;
    expect(Math.abs(sumLen - wholeLen)).toBeLessThan(0.15);

    // G1 tangent continuity across both De Casteljau split junctions (< 0.2 deg)
    const ang1L = tangentAngleDeg(parts[0].c2, parts[0].p3);
    const ang1R = tangentAngleDeg(parts[1].p0, parts[1].c1);
    expect(angleDiffDeg(ang1L, ang1R)).toBeLessThan(0.2);

    const ang2L = tangentAngleDeg(parts[1].c2, parts[1].p3);
    const ang2R = tangentAngleDeg(parts[2].p0, parts[2].c1);
    expect(angleDiffDeg(ang2L, ang2R)).toBeLessThan(0.2);
  });

  it('regenerated JR Yokkaichi map contains cubic curves, valid turnouts & clear signals', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    expect(validateMap(map).valid).toBe(true);

    const cubicCount = map.edges.filter((e) => e.geometry.type === 'cubic').length;
    expect(cubicCount).toBeGreaterThanOrEqual(20);

    const compiled = compileMapEdges(map);
    const cache = getYardTrackStaticCache(map, compiled);
    const switches = map.nodes.filter((n) => n.kind === 'switch');
    expect(Object.keys(cache.turnouts)).toHaveLength(switches.length);
    for (const st of Object.values(cache.turnouts)) {
      expect(Number.isFinite(st.frog.theoreticalTip.x)).toBe(true);
      expect(Number.isFinite(st.frog.theoreticalTip.y)).toBe(true);
    }

    for (const sig of map.signals) {
      const anchor = computeSignalWorldAnchor(sig, compiled, map.signalSystem);
      expect(anchor).not.toBeNull();
    }
  });
});
