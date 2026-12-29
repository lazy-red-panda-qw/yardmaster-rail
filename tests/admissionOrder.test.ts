import { describe, expect, it } from 'vitest';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import {
  clockfaceTrip, createSimulationState, exportSaveJson, importSaveJson, parseMapJson,
  listPortalConnections, restoreRuntimeSnapshot, scheduleExternalTrain, serializeRuntimeSnapshot, stepSimulation,
} from '../src/core';

function yard() {
  const s = createSimulationState(parseMapJson(JSON.stringify(jr)));
  s.nextThroughTrainSec = 100000;
  const ports = listPortalConnections(s.map);
  const portal = (code: string) => ports.find((p) => p.edge.code === code)!.nodeId;
  const queue = (entry: string, delaySec: number) => scheduleExternalTrain(s, {
    kind: 'through_pass', label: entry, delaySec, entryPortalNodeId: portal(entry), exitPortalNodeId: portal('M11-2'),
  });
  return { s, queue };
}

describe('same-rank through trains sharing a bottleneck', () => {
  it.each(['SH1','M8'])('wakes an older M8 request inside its retry interval when %s could enter', (entry) => {
    const { s, queue } = yard();
    const old = queue('M8',0);
    old.retryAtSec = 1.05;
    const young = queue(entry,0.05);
    const json = serializeRuntimeSnapshot(s);
    const restored = restoreRuntimeSnapshot(json, s.map);
    stepSimulation(s,0.05);
    stepSimulation(restored,0.05);
    expect(old.status).toBe('active');
    expect(old.retryAtSec).toBeUndefined();
    expect(old.spawnAtSec).toBe(0);
    expect(young).toMatchObject({ status:'scheduled', spawnAtSec:0.05, retryAtSec:2.05 });
    expect(s.consists.filter(c=>c.externalMission)).toHaveLength(1);
    expect(s.dispatch!.intents.map(i=>i.request.agentId)).toEqual([old.consistId]);
    expect(serializeRuntimeSnapshot(restored)).toBe(serializeRuntimeSnapshot(s));
  });

  it('leaves a protected, slower approach waiting and uses the safe opening', () => {
    const { s, queue } = yard();
    const first = queue('SH1',0);
    const next = queue('M8',0.05);
    scheduleExternalTrain(s, {kind:'through_pass',label:'南紀',trip:clockfaceTrip(s,1,75)});
    stepSimulation(s,0.05);
    expect(first.status).toBe('scheduled');
    expect(first.admissionHoldReason).toContain('待避高优客车');
    expect(first.spawnAtSec).toBe(0);
    expect(first.retryAtSec).toBe(2.05);
    expect(next.status).toBe('active');
    expect(s.lockedRoutes).toHaveLength(0);
  });

  it('does not promote waiting freight above a scheduled express or admit a future notice', () => {
    const { s, queue } = yard();
    const early = queue('M8',0);
    early.retryAtSec = 2;
    const future = queue('SH1',10);
    const train = scheduleExternalTrain(s,{kind:'through_pass',label:'南紀',trip:clockfaceTrip(s,1,1)});
    for (let i=0;i<9;i++) stepSimulation(s,0.25);
    expect(train.status).toBe('active');
    expect(early.status).toBe('scheduled');
    expect(early.spawnAtSec).toBe(0);
    expect(future.retryAtSec).toBeUndefined();
    expect(future.status).toBe('scheduled');
  });

  it('treats the saved spawn time as eligibility when a 4B save has no retry metadata', () => {
    const { s, queue } = yard();
    queue('M8',1);
    const old = importSaveJson(exportSaveJson(s));
    expect(serializeRuntimeSnapshot(old)).not.toContain('retryAtSec');
    stepSimulation(old,0.25);
    expect(old.externalTrains[0].status).toBe('scheduled');
    for(let i=0;i<4;i++) stepSimulation(old,0.25);
    expect(old.externalTrains[0].status).toBe('active');
    expect(serializeRuntimeSnapshot(old)).not.toContain('retryAtSec');
  });
});
