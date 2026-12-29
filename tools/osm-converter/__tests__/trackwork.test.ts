import { describe, expect, it } from 'vitest';
import { convertOsmToYardMap } from '../convertOsm';
import type { OsmNode, OsmWay, StationProfile } from '../types';
import { TURNOUT_STANDARDS, validateMap } from '../../../src/core';

const profile: StationProfile = {
  id: 'survey', name: 'survey', description: '', version: '1', signalSystem: 'JP',
  originLat: 35, originLon: 136, rotationDeg: 0, smoothGeometry: { enabled: false },
};

function convert(tag: string) {
  const coordinates = tag === 'three_way' || tag === 'asymmetric_three_way'
    ? [[-80, 0], [80, -16], [80, 0], [80, 16]]
    : tag === 'wye' ? [[-80, 0], [80, -8], [80, 8]]
    : [[-80, -8], [-80, 8], [80, 8], [80, -8]];
  const point = (id: number, x: number, y: number): OsmNode => ({
    id, type: 'node', lat: 35 - y / 110540, lon: 136 + x / 91200,
  });
  const center = point(1, 0, 0);
  center.tags = { railway: 'switch', 'railway:switch': tag, 'railway:switch:ratio': '1:12' };
  const ends = coordinates.map(([x, y], i) => point(i + 2, x, y));
  ends[0].tags = { railway: 'buffer_stop', 'railway:buffer_stop': 'friction' };
  const derail = point(17, coordinates[0][0] / 2, coordinates[0][1] / 2);
  derail.tags = { railway: 'derail' };
  const ways: OsmWay[] = ends.map((n, i) => ({
    type: 'way', id: 100 + i, nodes: i === 0 ? [1, 17, n.id] : [1, n.id], tags: { railway: 'rail' },
  }));
  return convertOsmToYardMap({ elements: [center, ...ends, derail, ...ways] }, profile).mapData;
}

describe('OpenRailwayMap port and equipment conversion', () => {
  it.each([
    ['wye', 'symmetric_wye', 2],
    ['three_way', 'symmetric_three_way', 3],
    ['asymmetric_three_way', 'asymmetric_three_way', 3],
    ['single_slip', 'single_slip', 3],
    ['double_slip', 'double_slip_inside', 4],
    ['double_slip_outside', 'double_slip_outside', 4],
    ['movable_crossing', 'movable_point_diamond', 2],
    ['', 'diamond_crossing', 2],
  ] as const)('converts %s without synthetic junctions', (tag, kind, count) => {
    const map = convert(tag);
    expect(validateMap(map).errors).toEqual([]);
    const n = map.nodes.find((n) => n.id === 'N_1')!;
    expect(n.assemblyKind).toBe(kind);
    expect(n.routes).toHaveLength(count);
    for (const route of n.routes!) {
      if (route.kind === 'diverging') expect(route).toMatchObject({ turnoutNumber: 12, ...TURNOUT_STANDARDS[12] });
    }
    expect(map.facilities).toContainEqual(expect.objectContaining({
      kind: 'buffer_stop', nodeId: 'N_2', type: 'friction_hydraulic',
    }));
    expect(map.facilities).toContainEqual(expect.objectContaining({ id: 'D_17', kind: 'derailer' }));
    expect(map.nodes.some((n) => n.id === 'N_17')).toBe(false);
  });
});
