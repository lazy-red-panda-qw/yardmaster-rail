import { describe,expect,it } from 'vitest';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import oak from '../public/maps/industrial_branch_yard.json';
import proving from '../public/maps/trackwork_proving_ground.json';
import {
  clockfaceTrip, computeAllGeometries, createNewGame, createSimulationState, getCompiledEdges,
  parseMapJson, sampleEdge, scheduleExternalTrain, stepSimulation, type SimState,
} from '../src/core';
import { bedProfile, lineFurniture } from '../src/renderer/permanentWay';
import { roofCoverage, roofPanels, stationPlan, stationPoint, worldPoint } from '../src/renderer/stationPlatform';
import survey from '../src/renderer/yokkaichiStation.json';

const map = (data:unknown) => parseMapJson(JSON.stringify(data));
const frames = (s:SimState) => roofCoverage(s,computeAllGeometries(s));

describe('5B.1 permanent way',()=>{
  it('derives shoulders from the native track profile and the role of the line',()=>{
    const cn=map(oak), jp=map(jr);
    const main=cn.edges.find(e=>e.code==='M1')!;
    const yard=cn.edges.find(e=>e.code==='Y1-W')!;
    expect(bedProfile(cn,main)).toMatchObject({top:3.4,sleeper:2.6});
    expect(bedProfile(cn,yard).foot).toBeCloseTo(3.65);
    expect(bedProfile(jp,jp.edges[0])).toMatchObject({top:2.7,sleeper:2});
  });

  it.each([oak,jr,proving])('places boards at actual grade limits without moving the tracks on $id',data=>{
    const m=map(data), t=getCompiledEdges(m), before=JSON.stringify(m);
    const {boards,walks}=lineFurniture(m,t);
    for(const b of boards) {
      const e=m.edges.find(k=>k.code===b.edge)!;
      const anchor=sampleEdge(t[e.id],b.s);
      expect(Math.hypot(b.x-anchor.x,b.y-anchor.y)).toBeGreaterThan(2);
      if (b.kind==='grade') {
        expect([e.gradeStartS??0,e.gradeEndS??t[e.id].length]).toContain(b.s);
        expect(b.forward).toBe(b.s === (e.gradeStartS ?? 0));
        expect(b.grade).toBe(b.forward ? e.gradePermille : -e.gradePermille!);
      } else expect(b.metres%100).toBe(0);
    }
    for(const e of m.edges.filter(e=>e.gradePermille)) {
      expect(boards.some(b=>b.kind==='grade' && b.edge===e.code)).toBe(true);
    }
    if (m.id!==proving.id) {
      expect(walks.some(w=>w.drain)).toBe(true);
      expect(walks.some(w=>!w.drain)).toBe(true);
    }
    expect(JSON.stringify(m)).toBe(before);
  });

  it('carries the port mileage through block boundaries',()=>{
    const m=map(jr), t=getCompiledEdges(m);
    const posts=lineFurniture(m,t).boards.filter(b=>b.edge.startsWith('PT1-')&&b.kind==='distance');
    expect(posts.map(p=>p.metres)).toEqual([100,200,300,400,500,600,700,800,900]);
    expect(posts[1].s+t[m.edges.find(e=>e.code==='PT1-1')!.id].length).toBeCloseTo(200);
  });
});

describe('Yokkaichi island and overbridge',()=>{
  it('uses the same survey on both fleet versions and leaves CN loading platforms alone',()=>{
    for(const s of [createNewGame(map(jr)),createSimulationState(map(jr))]){
      const p=stationPlan(s.map,getCompiledEdges(s.map))!;
      expect(p.excluded.size).toBe(3);
      expect(p.scenery?.some(k=>k.id==='sc_jr_passenger_plat')).toBe(false);
      expect(p.north.at(-1)!.x-p.north[0].x).toBeCloseTo(272.2,1);
      expect(p.north.some((q,i)=>i>0&&p.north[i-1].y-q.y>4)).toBe(true);
      expect(frames(s).every(b=>b.alpha===1)).toBe(true);
    }
    const cn=map(oak);
    expect(stationPlan(cn,getCompiledEdges(cn))).toBeUndefined();
    for(const p of survey.island.points) {
      const back=worldPoint(stationPoint(p));
      expect(back.x).toBeCloseTo(p.x,8);
      expect(back.y).toBeCloseTo(p.y,8);
    }
    expect(roofPanels.filter(p=>p.kind==='shelter').reduce((a,b)=>a+b.w,0)).toBeCloseTo(103.8,1);
  });

  it.each([1,2,6])('follows the full vehicle footprint during service %s',seq=>{
    const s=createNewGame(map(jr)), t=getCompiledEdges(s.map), plan=stationPlan(s.map,t)!;
    s.nextThroughTrainSec=100000;
    const trip=clockfaceTrip(s,seq,1);
    const n=scheduleExternalTrain(s,{kind:'through_pass',trip,label:trip.trainNumber});
    let hits=0, nearest=Infinity, stopped=false, faded=false;
    for(let i=1;i<=660;i++){
      stepSimulation(s,.25);
      if(i%4!==0) continue;
      const geos=computeAllGeometries(s);
      const coverage=roofCoverage(s,geos);
      expect(coverage.some(o=>o.alpha===1)).toBe(true);
      expect(coverage.filter(o=>o.panel.kind==='shelter').every(o=>!o.overlap)).toBe(true);
      if(coverage.some(o=>o.overlap)) hits++;
      if(coverage.some(o=>o.alpha<.95)) faded=true;
      if (i===524 && seq===1) {
        const under=coverage.filter(o=>o.overlap);
        expect(under.length).toBe(2);
        expect(under.every(o=>o.panel.kind==='bridge' && o.alpha===.18)).toBe(true);
      }
      const consist=s.consists.find(v=>v.id===n.consistId);
      if (!consist || consist.dispatched) continue;
      if (consist.externalMission?.phase==='servicing') stopped=true;
      for(const [j,pose] of geos[consist.id].vehiclePoses.entries()) {
        const car=consist.vehicles[j];
        for(const end of [-.5,.5]) {
          const p=stationPoint({x:pose.x+end*car.length*Math.cos(pose.angle),
            y:pose.y+end*car.length*Math.sin(pose.angle)});
          const side=seq===1 ? plan.north : plan.south;
          const k=side.findIndex(q=>q.x>=p.x);
          if(k<1)continue;
          const a=side[k-1],b=side[k];
          const y=a.y+(b.y-a.y)*(p.x-a.x)/(b.x-a.x);
          nearest=Math.min(nearest,(seq===1 ? y-p.y : p.y-y)-car.width/2);
        }
      }
    }
    expect(nearest).toBeGreaterThan(0);
    expect(stopped && faded).toBe(true);
    if (seq===1) expect(hits).toBeGreaterThan(0);
    else expect(hits).toBe(0);
    expect(frames(s).every(r=>r.alpha===1)).toBe(true);
    expect(s.incidents).toHaveLength(0);
  });
});
