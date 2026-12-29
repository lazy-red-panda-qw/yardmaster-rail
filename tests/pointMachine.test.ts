import { describe, expect, it } from 'vitest';
import current from '../public/maps/yokkaichi_signals44.json';
import legacy from '../public/maps/yokkaichi_jr_yard.json';
import yard from '../public/maps/industrial_branch_yard.json';
import proving from '../public/maps/trackwork_proving_ground.json';
import { createNewGame, getCompiledEdges, getMaxVehicleWidthForMap, parseMapJson } from '../src/core';
import { getYardTrackStaticCache } from '../src/renderer/switchGeometry';
import { driveEnvelope } from '../src/renderer/pointMachine';
import { projectOnTrack } from '../src/renderer/trackLabels';

function layout(data: unknown) {
  const { map } = createNewGame(parseMapJson(JSON.stringify(data)));
  const edges = getCompiledEdges(map);
  const { turnouts } = getYardTrackStaticCache(map,edges);
  return { map, edges, turnouts };
}

describe('turnout drive clearance', () => {
  for (const [name, data] of Object.entries({ current, legacy, yard, proving })) {
    it('keeps both types of drive clear of all vehicle paths on ' + name, () => {
      const { map, edges, turnouts } = layout(data);
      const halfWidth = getMaxVehicleWidthForMap(map)/2;
      const lines = Object.values(edges);
      const embedded: Array<string | undefined> = [];
      expect(Object.keys(turnouts).length).toBeGreaterThan(0);
      for (const t of Object.values(turnouts)) {
        const b = t.bladesStatic;
        if (!b.standScale) {
          expect(b.standPos).toMatchObject(t.toePos);
          embedded.push(map.nodes.find(n => n.id === t.nodeId)!.name);
          continue;
        }
        // Independent audit: walk the perimeter and project to every rail polyline.
        const { halfLength, inward, outward } = driveEnvelope;
        const cos = Math.cos(b.standAngle), sin = Math.sin(b.standAngle);
        for (let i=0; i<=32; i++) {
          const x = (2*i/32-1)*halfLength, y = (inward+outward)*i/32-inward;
          for (const [u,v] of [[x,-inward],[x,outward],[-halfLength,y],[halfLength,y]]) {
            const p = {
              x:b.standPos.x + b.standScale*(u*cos - b.standSide*v*sin),
              y:b.standPos.y + b.standScale*(u*sin + b.standSide*v*cos),
            };
            const blocked = lines.find(e => projectOnTrack(e,p,halfWidth));
            if (blocked) throw new Error(t.nodeId + ' obstructs ' + blocked.edge.code);
          }
        }
      }
      expect(embedded.sort()).toEqual(data === current || data === legacy ? ['SW36','SW38','SW59'] : []);
    });
  }

  it('places SW49 on the open side without moving the toe or reversing blade motion', () => {
    const { map, edges, turnouts } = layout(current);
    const sw = map.nodes.find(n => n.name === 'SW49')!;
    const { bladesStatic: b, divSide, toePos } = turnouts[sw.id];
    const y53 = Object.values(edges).find(e => e.edge.code === 'Y53')!;
    expect(toePos).toEqual(sw.pos);
    expect(b.standScale).toBeGreaterThan(0);
    expect(b.standSide).toBe(divSide);
    expect(projectOnTrack(y53,b.standPos,3)).toBeUndefined();
  });
});
