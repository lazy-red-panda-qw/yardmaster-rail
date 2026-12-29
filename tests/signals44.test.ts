import { describe, expect, it, vi } from 'vitest';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import current from '../public/maps/yokkaichi_signals44.json';
import {
  cancelInterlockedRoute, clockfaceTrip, commandThrowSwitch, commandToggleSignal,
  computeAllGeometries, computeConsistLength, createNewGame, createSimulationState,
  exportSaveJson, getCompiledEdges, getRailNetwork, importSaveJson, parseMapJson,
  platformLimits, releaseIdleLockedRoutes, restoreRuntimeSnapshot, RewindHistory,
  scheduleExternalTrain, serializeRuntimeSnapshot, servicePath, setInterlockedRoute,
  stepSimulation, validateMap, type SimState,
} from '../src/core';
import { YOKKAICHI_44 } from '../src/core/yokkaichi';
import { buildSignals44 } from '../tools/osm-converter/signals44';
import { startTrial } from '../src/experiments/signals44';
import { portPlan } from '../src/renderer/harbour';
import { stationPlan } from '../src/renderer/stationPlatform';
import { computeSignalWorldAnchor } from '../src/renderer/switchGeometry';
import { projectOnTrack } from '../src/renderer/trackLabels';
import { MapLibrary } from '../src/ui/mapSessions';

const source = parseMapJson(JSON.stringify(jr));
const trial = parseMapJson(JSON.stringify(current));
const edge = (code: string) => trial.edges.find(e => e.code === code)!.id;
const signal = (n: number) => 'SIG_' + n;
function fresh(manual = false) {
  const s = createNewGame(trial);
  s.nextThroughTrainSec = 100000;
  if (manual) s.arsMainlineEnabled = s.arsShuntingEnabled = false;
  return s;
}
const route = (s: SimState, n: number, code: string) => setInterlockedRoute(s, signal(n), edge(code));
function advance(s: SimState, seconds: number) {
  for (let i = 0; i < seconds * 4; i++) stepSimulation(s, .25);
  expect(s.incidents).toEqual([]);
}
function passenger(s: SimState, seq: number, platform = 'M6-2') {
  const trip = clockfaceTrip(s, seq, 1);
  trip.stopTimes[1].preferredPlatformEdgeId = edge(platform);
  return scheduleExternalTrain(s, { kind:'through_pass', label:trip.trainNumber, trip });
}

describe('44-mast trial isolation', () => {
  it('derives an independent plan without changing traffic, artwork, or the original', () => {
    const original = createNewGame(source), experiment = fresh();
    const raw = JSON.stringify(source);
    const map = buildSignals44(source), tracks = getCompiledEdges(map);
    expect(validateMap(map).valid).toBe(true);
    expect(trial).toEqual(map);
    expect(map.id).toBe(YOKKAICHI_44);
    expect(map.signals).toHaveLength(44);
    expect(source.signals.filter(a=>!map.signals.some(b=>a.id===b.id)).map(f=>f.id))
      .toEqual([1,4,30,31,32,33,42].map(signal));
    expect(source.signals).toHaveLength(51);
    expect(JSON.stringify(source)).toBe(raw);
    expect(experiment.serviceClock).toEqual(original.serviceClock);
    expect(experiment.economy).toEqual(original.economy);
    expect(experiment.contracts).toEqual(original.contracts);
    expect(portPlan(map,tracks)).toBeDefined();
    expect(stationPlan(map,tracks)).toBeDefined();
    expect(platformLimits(map,edge('M6-2'))).toEqual(platformLimits(original.map,edge('M6-2')));
    for (const n of [6,9]) {
      const sig=map.signals.find(f=>f.id===signal(n))!;
      const berth=getRailNetwork(map).berths.get(sig.edgeId)!;
      expect(sig.s).toBe(sig.direction===1 ? berth.sMax : berth.sMin);
      const p=computeSignalWorldAnchor(sig,tracks,map.signalSystem)!.mastPos;
      for (const other of Object.values(tracks)) if (other.edge.id!==sig.edgeId) {
        expect(projectOnTrack(other,p,2.05)).toBeUndefined();
      }
    }
    expect(()=>buildSignals44(trial)).toThrow();
    const wrong=structuredClone(source);
    wrong.signals.find(f=>f.id===signal(32))!.direction=-1;
    expect(()=>buildSignals44(wrong)).toThrow(/SIG_32/);
  });

  it('keeps 51-mast saved and quick games on their own map and rejects mixed slots', async () => {
    const library = new MapLibrary([
      { id:source.id, label:'51', url:'/jr' },
      { id:trial.id, label:'44', url:'/jr44' },
    ]);
    vi.stubGlobal('fetch',async (url:string)=>new Response(JSON.stringify(url==='/jr44'?current:jr)));
    try {
      const a=await library.get(source.id), b=await library.get(trial.id);
      for (const old of [createSimulationState(a),createNewGame(a)]) {
        const save=library.encode(old);
        expect((await library.restore(save)).map.signals).toHaveLength(51);
        expect((await library.restore(exportSaveJson(old))).vehicleRulesVersion).toBe(old.vehicleRulesVersion);
        await expect(library.restore(save,trial.id)).rejects.toThrow(/不符/);
        await expect(library.restore(exportSaveJson(old),trial.id)).rejects.toThrow(/不符/);
        expect(()=>restoreRuntimeSnapshot(save,b)).toThrow(/不匹配/);
      }
      const game=createNewGame(b);
      expect((await library.restore(library.encode(game))).map.id).toBe(trial.id);
      expect(()=>restoreRuntimeSnapshot(library.encode(game),a)).toThrow(/不匹配/);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('manual interlocking on the trial map', () => {
  it('keeps automatic blocks out of manual origins and excludes opposing starts on the same track', () => {
    const s=fresh(true);
    const before=serializeRuntimeSnapshot(s);
    expect(route(s,24,'M2-2').ok).toBe(false);
    expect(route(s,25,'M2-1').ok).toBe(false);
    expect(route(s,7,'M6-2').ok).toBe(false);
    expect(serializeRuntimeSnapshot(s)).toBe(before);
    expect(commandToggleSignal(s,'SIG_7')).toBe(false);
    const r=route(s,7,'M6-3');
    expect(r.ok).toBe(true);
    advance(s,1);
    const locked=serializeRuntimeSnapshot(s);
    expect(route(s,8,'M6-1').ok).toBe(false);
    expect(route(s,10,'M6-2').ok).toBe(false);
    expect(serializeRuntimeSnapshot(s)).toBe(locked);
    expect(s.signals.SIG_8.aspect).toBe('red');
    expect(route(s,9,'M12').ok).toBe(true);
    advance(s,1);
    expect(s.signals.SIG_7.aspect).not.toBe('red');
    expect(cancelInterlockedRoute(s,r.route!.id)).toBe(true);
    expect(s.signals.SIG_7.aspect).toBe('red');
    expect(releaseIdleLockedRoutes(s,computeAllGeometries(s)).releasedCount).toBe(1);
    expect(s.lockedRoutes).toEqual([]);
  });

  it('waits for blades and rejects a mismatched prearranged platform', () => {
    const s=fresh(true);
    const n=passenger(s,2,'M4-2');
    const lock=route(s,19,'M6-2').route!;
    expect(lock.governedSignalIds).toEqual(['SIG_19','SIG_10']);
    const moving=Object.keys(lock.switchPositions).find(id=>s.switches[id].moving)!;
    expect(moving).toBeTruthy();
    expect(commandThrowSwitch(s,moving)).toBe(false);
    advance(s,.25);
    expect(s.signals.SIG_19.aspect).toBe('red');
    expect(s.signals.SIG_10.aspect).toBe('red');
    advance(s,4);
    expect(lock.signalOpened).toBe(true);
    expect(n.consistId).toBeUndefined();
    expect(n.status).toBe('scheduled');
    expect(lock.consistId).toBeUndefined();
    expect(cancelInterlockedRoute(s,lock.id)).toBe(true);
    advance(s,10);
    expect(n.status).toBe('active');
  });

  it.each([[1,true],[1,false],[2,true],[2,false]] as const)(
    'receives and dispatches service %i with prearranged=%s', (seq,pre) => {
      const s=fresh(true), reverse=seq===2;
      const n=passenger(s,seq);
      if (!pre) {
        advance(s,20);
        const t=s.consists.find(v=>v.id===n.consistId)!;
        expect(t.aiState).toBe('waiting_signal');
        expect(Math.abs(t.speed)).toBeLessThan(.05);
      }
      const entry=route(s,reverse?19:13,'M6-2');
      expect(entry.ok).toBe(true);
      advance(s,28);
      const t=s.consists.find(v=>v.id===n.consistId)!;
      expect(s.signals[signal(reverse?19:13)].aspect).toBe('red');
      expect(s.signals[signal(reverse?10:5)].aspect).not.toBe('red');
      expect(s.signals[signal(reverse?8:7)].aspect).toBe('red');
      expect(cancelInterlockedRoute(s,entry.route!.id)).toBe(false);
      expect(releaseIdleLockedRoutes(s,computeAllGeometries(s)).releasedCount).toBe(0);
      advance(s,pre?72:64);
      expect(t.externalMission?.phase).toBe('servicing');
      expect(s.lockedRoutes).toEqual([]);
      expect(t.chain[0]).toMatchObject({edgeId:edge('M6-2'),dir:reverse?-1:1});
      const limits=platformLimits(s.map,edge('M6-2'))!;
      const tail=t.headS-t.chain[0].dir*computeConsistLength(t.vehicles);
      expect(Math.min(tail,t.headS)).toBeGreaterThanOrEqual(limits.lo);
      expect(Math.max(tail,t.headS)).toBeLessThanOrEqual(limits.hi);
      if (!pre) advance(s,53);
      const exit=route(s,reverse?8:7,reverse?'M8':'M11-2');
      expect(exit.ok).toBe(true);
      expect(exit.route!.governedSignalIds).toContain(signal(reverse?14:22));
      advance(s,190);
      expect(n.status).toBe('completed');
      expect(s.lockedRoutes).toEqual([]);
      expect(s.dispatch!.reservations).toEqual([]);
      expect(s.activeDeadlocks).toEqual([]);
    });

  it.each([2,4,6])('automatically receives reverse platform service %i',seq=>{
    const s=fresh(),n=passenger(s,seq);
    expect(servicePath(s.map,n.trip!)!.direction).toBe(-1);
    advance(s,92);
    const t=s.consists.find(v=>v.id===n.consistId)!;
    expect(t.externalMission?.phase).toBe('servicing');
    expect(t.chain[0]).toMatchObject({edgeId:edge('M6-2'),dir:-1});
    advance(s,165);
    expect(n.status).toBe('completed');
    expect(s.lockedRoutes).toEqual([]);
  });
});

it('stops behind the actual outer guard on a denied extension, restores the wait, then retries',()=>{
  const s=fresh();
  const ports=s.map.nodes.filter(n=>n.kind==='portal');
  const n=scheduleExternalTrain(s,{kind:'through_pass',label:'直通',isPassenger:true,
    entryPortalNodeId:ports.find(v=>v.name?.includes('龟山'))!.id,
    exitPortalNodeId:ports.find(v=>v.name?.endsWith('上行'))!.id,
    delaySec:0,requireManualClearance:false});
  advance(s,19);
  const lock=route(s,19,'M12').route!;
  const t=s.consists.find(v=>v.id===n.consistId)!;
  const shield=s.map.signals.find(f=>f.id==='SIG_9')!;
  const history=new RewindHistory();
  history.reset(s);
  let denied=0;
  for(let i=0;i<400;i++){
    advance(s,.25);
    history.capture(s);
    if (t.pbs?.stage!=='waiting') continue;
    denied++;
    expect(t.pbs.guardId).toBe(shield.id);
    expect(t.pbs.stopS).toBeCloseTo(shield.s-4);
    expect(s.signals.SIG_9.aspect).toBe('red');
    expect(s.dispatch!.reservations.filter(v=>v.agentId===t.id).map(v=>v.berthId)).toEqual([edge('M6-3')]);
    expect(s.lockedRoutes.filter(r=>r.consistId===t.id).every(r=>!r.edgeIds.includes(edge('M12')))).toBe(true);
  }
  expect(denied).toBeGreaterThan(160);
  expect(t.headS).toBeCloseTo(shield.s-4,1);
  expect(Math.abs(t.speed)).toBeLessThan(.05);
  expect(t.pbs?.reason).toBe('throat_conflict');
  for(const restored of [history.rewind(s)!,restoreRuntimeSnapshot(serializeRuntimeSnapshot(s),trial),
      importSaveJson(exportSaveJson(s))]){
    const train=restored.consists.find(v=>v.id===t.id)!;
    advance(restored,5);
    expect(train.pbs?.guardId).toBe(shield.id);
    expect(train.headS).toBeCloseTo(shield.s-4,1);
    expect(cancelInterlockedRoute(restored,lock.id)).toBe(true);
    advance(restored,130);
    expect(restored.externalTrains.find(v=>v.id===n.id)!.status).toBe('completed');
    expect(restored.lockedRoutes).toEqual([]);
    expect(restored.dispatch!.reservations).toEqual([]);
  }
});

describe('trial entry points',()=>{
  it.each(['manual','reverse','blocked'] as const)('reopens %s paused with the same authority',scenario=>{
    const s=startTrial(trial,scenario), r=importSaveJson(exportSaveJson(s));
    expect(r.paused).toBe(true);
    expect(r.lockedRoutes).toEqual(JSON.parse(exportSaveJson(s)).lockedRoutes);
    expect(r.signals).toEqual(JSON.parse(exportSaveJson(s)).signals);
    const t=r.consists.find(t=>t.externalMission)!;
    if (scenario==='manual') {
      expect(t.aiState).toBe('waiting_signal');
      expect(r.arsMainlineEnabled).toBe(false);
    } else if (scenario==='reverse') {
      expect(t.chain[0]).toMatchObject({edgeId:edge('M6-3'),dir:-1});
      expect(t.headS).toBeGreaterThan(r.map.signals.find(f=>f.id==='SIG_10')!.s);
    } else {
      expect(t.pbs).toMatchObject({guardId:'SIG_9',stage:'waiting'});
      expect(Math.abs(t.speed)).toBeLessThan(.05);
    }
  });
});
