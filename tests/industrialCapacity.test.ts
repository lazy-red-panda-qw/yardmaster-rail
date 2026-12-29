import { describe, expect, it } from 'vitest';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import oak from '../public/maps/industrial_branch_yard.json';
import {
  callMainlinePickup, carLocations, computeConsistLength, createNewGame, createVehicle,
  devUnlockAllTech, enqueueTask, getCompiledEdges, getFreightCarSpec, getRailNetwork,
  getSpottingZones, parseMapJson, planMoveRoute, purchaseShunter, spottingStops,
  type SimState, type Vehicle,
} from '../src/core';

function fresh(data: unknown = jr) {
  const state = createNewGame(parseMapJson(JSON.stringify(data)));
  devUnlockAllTech(state);
  return state;
}
const track = (s: SimState, code: string) => s.map.edges.find(e => e.code === code)!.id;

function load(s: SimState, count: number, cargo: 'cement' | 'container' | 'fuel' | 'general', code: string): Vehicle[] {
  const spec = getFreightCarSpec(s, cargo);
  return Array.from({length: count}, (_, i) => ({
    ...createVehicle(spec, 'v'+i, spec.codePrefix+i, false, false),
    targetPlatformEdgeId: track(s, code), loadingProgress: 0,
  }));
}

describe('industrial work and collection', () => {
  it('limits automated reversals to a berth long enough for the current cut', () => {
    const s = fresh(), l = s.consists[0];
    l.chain = [{edgeId:track(s,'Y15'),dir:1}];
    l.headS = 209.42;
    l.vehicles.unshift(...load(s,5,'cement','CEM2'));
    enqueueTask(s,l.id,{type:'move', targetEdgeId:track(s,'CEM2'), label:'送水泥'});
    const legs = l.activeRoute!.legs;
    expect(legs.length).toBeGreaterThan(1);
    for (const leg of legs.slice(0,-1)) {
      const berth = getRailNetwork(s.map).berths.get(leg.stopEdgeId)!;
      expect(berth.usableLengthM).toBeGreaterThanOrEqual(computeConsistLength(l.vehicles));
      expect(leg.stopS).toBeGreaterThanOrEqual(berth.sMin);
      expect(leg.stopS).toBeLessThanOrEqual(berth.sMax);
    }
    expect(legs.at(-1)!.stopEdgeId).toBe(track(s,'CEM2'));
  });

  it('fits five working cars on either end of a DE10 without counting the engine as cargo', () => {
    const s=fresh(), l=s.consists[0], edgeId=track(s,'CEM2');
    l.vehicles.push(...load(s,5,'cement','CEM2'));
    const stops=spottingStops(s.map,l,edgeId)!;
    expect(stops).toHaveLength(4);
    for(const goal of stops) {
      const cars=goal.requiredMode==='forward' ? l.vehicles : [...l.vehicles].reverse();
      const parked={...l,vehicles:cars,chain:[{edgeId,dir:goal.requiredDir}],headS:goal.stopS};
      const positions=carLocations(s.map,parked);
      expect(positions.filter(p=>p.inside && !p.vehicle.isLocomotive)).toHaveLength(5);
    }
    expect(getSpottingZones(s.map).get(edgeId)?.parallelCars).toBe(4);
    l.vehicles.push(...load(s,2,'cement','CEM2'));
    expect(spottingStops(s.map,l,edgeId)).toEqual([]);
    expect(planMoveRoute(s.map,getCompiledEdges(s.map),l,edgeId)).toBeNull();
  });

  it('keeps a selected stop and ignores finished cars when spotting a second batch', () => {
    const s=fresh(), l=s.consists[0], edgeId=track(s,'OIL2');
    l.vehicles.push(...load(s,8,'fuel','OIL2'));
    l.chain=[{edgeId,dir:1}];
    l.headS=160;
    const route=planMoveRoute(s.map,getCompiledEdges(s.map),l,edgeId,183);
    expect(route?.legs.at(-1)?.stopS).toBe(183);
    const initial=spottingStops(s.map,l,edgeId)!;
    expect(initial[0].stopS).toBeCloseTo(184.307, 2);
    // The engine already holds the near end inside the loading area.
    // The far car, by contrast, defines the bound at the other end.
    l.vehicles[1].loadingProgress=1;
    expect(spottingStops(s.map,l,edgeId)).toEqual(initial);
    l.vehicles.at(-1)!.loadingProgress=1;
    expect(spottingStops(s.map,l,edgeId)).not.toEqual(initial);
    for(const v of l.vehicles.slice(1)) v.loadingProgress=1;
    expect(spottingStops(s.map,l,edgeId)).toBeUndefined();
  });

  it('respects the tight window when a DF7G pushes five P70s into P2', () => {
    const s=fresh(oak);
    const buy=purchaseShunter(s,{modelId:'DF7G'});
    const l=s.consists.find(t=>t.id===buy.consistId)!;
    const edgeId=track(s,'P2');
    l.vehicles.unshift(...load(s,5,'general','P2'));
    const goal=spottingStops(s.map,l,edgeId)!.find(g=>g.requiredMode==='forward'&&g.requiredDir===1)!;
    expect(goal.stopS).toBeCloseTo(114);
    const b=getRailNetwork(s.map).berths.get(edgeId)!;
    expect(goal.stopS-computeConsistLength(l.vehicles)).toBeGreaterThanOrEqual(b.sMin);
  });

  it('blocks a stranded pickup before booking the power unit and accepts Y33', () => {
    const s=fresh(), t=s.consists[0], order=s.contracts.find(o=>o.flow==='unit_cycle')!;
    t.vehicles=load(s,10,'container','FT1');
    t.chain=[{edgeId:track(s,'Y15'),dir:1}];
    t.headS=250;
    order.vehicleIds=t.vehicles.map(v=>v.id);
    order.status='ready_for_pickup';
    order.carCount=t.vehicles.length;
    for (const v of t.vehicles) v.contractId=order.id;
    expect(callMainlinePickup(s,order.id).reason).toContain('Y33');
    expect(order.pickupCalled).toBeFalsy();
    expect(s.externalTrains).toHaveLength(0);
    t.chain[0].edgeId=track(s,'Y33');
    expect(callMainlinePickup(s,order.id).ok).toBe(true);
  });

  it('allows alternate exits for local freight and enforces the booked interchange', () => {
    const s=fresh(), t=s.consists[0], order=s.contracts.find(o=>o.flow==='unit_cycle')!;
    t.vehicles=load(s,10,'cement','CEM2');
    t.chain=[{edgeId:track(s,'Y18'),dir:1}];
    t.headS=220;
    order.vehicleIds=t.vehicles.map(v=>v.id);
    order.status='ready_for_pickup';
    order.carCount=t.vehicles.length;
    for (const v of t.vehicles) v.contractId=order.id;
    order.flow='transit_reblock';
    expect(callMainlinePickup(s,order.id).ok).toBe(false);
    order.flow='unit_cycle';
    expect(callMainlinePickup(s,order.id).ok).toBe(true);
  });
});
