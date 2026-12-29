import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  buildMapLookups,
  compileEdge,
  compileMapEdges,
  evaluateConsistGeometry,
  getCorridorTopology,
  getFoulingTopology,
  invalidateMapCaches,
  parseMapJson,
  sampleEdge,
  TrackNode,
} from '../src/core';

describe('geometry', () => {
  it('reuses compiled edges by map identity and invalidates dependent topology after edits', () => {
    const map = parseMapJson(JSON.stringify(goldenData));
    const other = parseMapJson(JSON.stringify(goldenData));
    const first = compileMapEdges(map);
    const second = compileMapEdges(other);
    const lookups = buildMapLookups(map);
    const fouling = getFoulingTopology(map);
    const corridors = getCorridorTopology(map);
    expect(compileMapEdges(map)).toBe(first);
    expect(first).not.toBe(second);
    const edge = map.edges.find((e) => e.geometry.type === 'line')!;
    const node = lookups.nodeMap.get(edge.fromNodeId)!;
    node.pos.x += 3;
    invalidateMapCaches(map);
    const recompiled = compileMapEdges(map);
    expect(recompiled).not.toBe(first);
    expect(recompiled[edge.id].samples[0].x).toBe(node.pos.x);
    expect(buildMapLookups(map)).not.toBe(lookups);
    expect(getFoulingTopology(map)).not.toBe(fouling);
    expect(getCorridorTopology(map)).not.toBe(corridors);
    expect(compileMapEdges(other)).toBe(second);
  });

  it('computes exact arc length for straight lines', () => {
    const nodeMap = new Map<string, TrackNode>([
      ['A', { id: 'A', kind: 'buffer', pos: { x: 0, y: 0 } }],
      ['B', { id: 'B', kind: 'buffer', pos: { x: 100, y: 0 } }],
    ]);
    const comp = compileEdge(
      {
        id: 'E1',
        code: 'E1',
        name: 'test',
        fromNodeId: 'A',
        toNodeId: 'B',
        trackType: 'yard',
        maxSpeedMps: 10,
        geometry: { type: 'line' },
      },
      nodeMap
    );
    expect(comp.length).toBeCloseTo(100, 4);
    const mid = sampleEdge(comp, 50);
    expect(mid.x).toBeCloseTo(50, 3);
    expect(mid.y).toBeCloseTo(0, 3);
    expect(mid.angle).toBeCloseTo(0, 3);
  });

  it('compiles cubic Bezier curves with smooth tangent progression', () => {
    const nodeMap = new Map<string, TrackNode>([
      ['A', { id: 'A', kind: 'junction', pos: { x: 0, y: 0 } }],
      ['B', { id: 'B', kind: 'junction', pos: { x: 40, y: 10 } }],
    ]);
    const comp = compileEdge(
      {
        id: 'E_CURVE',
        code: 'C1',
        name: 'curve',
        fromNodeId: 'A',
        toNodeId: 'B',
        trackType: 'lead',
        maxSpeedMps: 6,
        geometry: {
          type: 'cubic',
          control1: { x: 16, y: 0 },
          control2: { x: 24, y: 10 },
        },
      },
      nodeMap
    );
    expect(comp.length).toBeGreaterThan(40);
    expect(sampleEdge(comp, 0).angle).toBeCloseTo(0, 1);
    expect(sampleEdge(comp, comp.length).angle).toBeCloseTo(0, 1);
  });

  it('evaluates bogie-based vehicle poses without drift', () => {
    const nodeMap = new Map<string, TrackNode>([
      ['A', { id: 'A', kind: 'buffer', pos: { x: 0, y: 0 } }],
      ['B', { id: 'B', kind: 'buffer', pos: { x: 100, y: 0 } }],
    ]);
    const comp = compileEdge(
      {
        id: 'E1',
        code: 'E1',
        name: 'test',
        fromNodeId: 'A',
        toNodeId: 'B',
        trackType: 'yard',
        maxSpeedMps: 10,
        geometry: { type: 'line' },
      },
      nodeMap
    );
    const snap = evaluateConsistGeometry(
      {
        id: 'C1',
        name: 'test',
        chain: [{ edgeId: 'E1', dir: 1 }],
        headS: 80,
        speed: 0,
        maxSpeedMps: 6,
        accelMps2: 1,
        decelMps2: 1,
        tasks: [],
        activeRoute: null,
        aiState: 'idle',
        reversingTimerSec: 0,
        derailed: false,
        vehicles: [
          {
            id: 'V1',
            code: 'L1',
            kind: 'shunter',
            length: 12,
            width: 3,
            color: '#c49347',
            cargoType: 'none',
            cargoLoaded: false,
            isLocomotive: true,
            flipped: false,
          },
          {
            id: 'V2',
            code: 'G1',
            kind: 'gondola',
            length: 14,
            width: 3,
            color: '#5f6e57',
            cargoType: 'coal',
            cargoLoaded: true,
            isLocomotive: false,
            flipped: false,
          },
        ],
      },
      { E1: comp }
    );
    expect(snap.vehiclePoses[0].x).toBeCloseTo(74, 2);
    expect(snap.vehiclePoses[1].x).toBeCloseTo(60.4, 2);
    expect(snap.tailS).toBeCloseTo(53.4, 2);
  });
});
