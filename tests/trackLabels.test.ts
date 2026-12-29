import { describe, expect, it } from 'vitest';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import oak from '../public/maps/industrial_branch_yard.json';
import { getCompiledEdges, parseMapJson, sampleEdge } from '../src/core';
import { harbourBookmarks, portPlan } from '../src/renderer/harbour';
import data from '../src/renderer/yokkaichiHarbour.json';
import { inks, projectOnTrack, visibleArc } from '../src/renderer/trackLabels';

const map=(data:unknown)=>parseMapJson(JSON.stringify(data));
const cn=map(oak);
const jp=map(jr);
const compiled=getCompiledEdges(jp);
const rail=Object.values(getCompiledEdges(cn)).find(t=>t.edge.code==='M1')!;

describe('5B.2 track labels',()=>{
  it('picks any point in a two-sample straight, rejecting the parallel shoulder',()=>{
    expect(rail.samples).toHaveLength(2);
    const p=sampleEdge(rail,62.75);
    const hit=projectOnTrack(rail,{x:p.x-Math.sin(p.angle),y:p.y+Math.cos(p.angle)},2);
    expect(hit?.s).toBeCloseTo(62.75);
    expect(hit?.d).toBeCloseTo(1);
    expect(projectOnTrack(rail,{x:p.x-Math.sin(p.angle),y:p.y+Math.cos(p.angle)},.8)).toBeUndefined();
  });
  it('can label a segment even with both nodes and the midpoint off screen',()=>{
    const p=sampleEdge(rail,32);
    const arc=visibleArc(rail,{minX:p.x-13,maxX:p.x+13,minY:p.y-13,maxY:p.y+13})!;
    expect(arc.lo).toBeCloseTo(19);
    expect(arc.hi).toBeCloseTo(45);
    expect(visibleArc(rail,{minX:p.x-1,maxX:p.x+1,minY:p.y+3,maxY:p.y+8})).toBeUndefined();
  });
  it('returns arc coordinates on the actual polyline around the port bend',()=>{
    const curve=Object.values(compiled).find(t=>t.edge.code==='CM1-2')!;
    for (let f=1;f<20;f++) {
      const s=curve.length*f/20,p=sampleEdge(curve,s);
      expect(projectOnTrack(curve,p,.1)?.s).toBeCloseTo(s,5);
      const box={minX:p.x-5,minY:p.y-5,maxX:p.x+5,maxY:p.y+5};
      const span=visibleArc(curve,box)!;
      expect(span.lo).toBeLessThan(s);
      expect(span.hi).toBeGreaterThan(s);
    }
  });
  it('keeps every normal-size text and solid background pair above 4.5:1',()=>{
    function luminance(hex:string) {
      const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255)
        .map(v=>v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
      return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
    }
    for(const pair of Object.values(inks)){
      const [dark,light]=pair.map(luminance).sort((a,b)=>a-b);
      expect((light+.05)/(dark+.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('5B.2 port survey',()=>{
  it('registers the operating centreline to the bridge joints and rail direction',()=>{
    const port=portPlan(jp,compiled)!;
    expect(port.jointSpan).toBeCloseTo(59.2,0);
    expect(port.centre.angle).toBeCloseTo(1.51,1);
    for(const [index,s] of [[0,-29],[3,29]]) {
      const p=port.point(s),q=data.bridge[index];
      expect(Math.hypot(p.x-q.x,p.y-q.y)).toBeLessThan(1.2);
    }
    expect(port.point(-9).y).toBeLessThan(port.centre.y);
  });
  it('opens the common canal and river seams without altering any map data',()=>{
    const before=JSON.stringify(jp),port=portPlan(jp,compiled)!;
    expect(port.waters).toHaveLength(3);
    for(const ring of port.waters) {
      expect(new Set(ring.map(p=>p.x+','+p.y)).size).toEqual(ring.length);
      for(let i=0;i<ring.length;i++) {
        const a=ring[i],b=ring[(i+1)%ring.length];
        expect(Math.abs(a.x-889.3)<.1 && Math.abs(b.x-826)<.1).toBe(false);
        expect(Math.abs(a.x-826)<.1 && Math.abs(b.x-889.3)<.1).toBe(false);
        expect(Math.abs(a.x+5.4)<.1 && Math.abs(b.x-83.5)<.1).toBe(false);
      }
    }
    expect(harbourBookmarks(jp).filter(b=>b.id==='suehiro')).toHaveLength(1);
    expect(JSON.stringify(jp)).toEqual(before);
  });
  it('retains surveyed roofs and the operating capacities of both oil tracks',()=>{
    expect(new Set(data.cylinders.map(c=>c.way)).size).toEqual(10);
    expect(data.silos).toHaveLength(5);
    const port=portPlan(jp,compiled)!;
    expect(port.oil.map(t=>t.edge.spotting!.parallelCars)).toEqual([6,6]);
    expect(port.supports).toHaveLength(6);
    expect(port.heads).toHaveLength(6);
    for (const support of port.supports) {
      for (const track of Object.values(compiled)) {
        expect(projectOnTrack(track,support,3)).toBeUndefined();
      }
    }
    expect(port.base.waterways).toHaveLength(0);
    expect(portPlan(cn,getCompiledEdges(cn))).toBeUndefined();
    expect(harbourBookmarks(cn)).toEqual(cn.cameraBookmarks??[]);
  });
});
