import { describe, expect, it } from 'vitest';
import ground from '../public/maps/trackwork_proving_ground.json';
import yard from '../public/maps/yokkaichi_jr_yard.json';
import {
  activeIndex, buildMapLookups, canAdmitExternalTrainAtPortal, cancelInterlockedRoute,
  commandThrowSwitch, commandToggleDerailer, compileMapEdges, computeAllGeometries,
  createSimulationState, devUnlockAllTech, enqueueTask, exportSaveJson, getFoulingTopology,
  getLegalNextEdges, getNodeEntryFoulingDistance, getSignalAspect, importSaveJson,
  legacyPosition, measureFrog, migrateSimState, nodeRoutes, parseMapJson, positionIndex,
  resolveSignalVisual, resolveSwitchTraversal, restoreRuntimeSnapshot, scheduleExternalTrain,
  serializeRuntimeSnapshot, setInterlockedRoute, setInterlockedRouteForConsist, stepInterlocking,
  stepSimulation, TURNOUT_STANDARDS, validateMap, type SimState, type TrackNode, type TurnoutNumber,
} from '../src/core';

const map = parseMapJson(JSON.stringify(ground));
const lookup = buildMapLookups(map);
const compiled = compileMapEdges(map);
function run(s: SimState, sec: number) {
  for (let i = 0; i < Math.round(sec * 20); i++) stepSimulation(s, 0.05);
}
function line(id: string) {
  const s = createSimulationState(map);
  s.consists = s.consists.filter((c) => c.id === id);
  const c = s.consists[0];
  const move = (edgeId: string, targetS: number) =>
    enqueueTask(s, id, { type: 'move', label: '试验', targetEdgeId: edgeId, targetS });
  return { s, c, move };
}

describe('port route matrix', () => {
  const devices = map.nodes.filter((n) => /^T\d\d$/.test(n.id) && n.kind === 'switch');
  it('contains all assembly families, fixed and movable devices and the three facility types', () => {
    const kinds = new Set([...map.nodes.map((n) => n.assemblyKind), ...map.assemblies!.map((a) => a.kind)]);
    expect([...kinds].filter(Boolean).sort()).toEqual([
      'simple_turnout', 'symmetric_wye', 'curved_wye', 'symmetric_three_way', 'asymmetric_three_way',
      'single_slip', 'double_slip_inside', 'double_slip_outside', 'diamond_crossing',
      'movable_point_diamond', 'crossover', 'scissors_crossover', 'gauntlet_track',
    ].sort());
    expect(lookup.nodeMap.get('T08')!.bladeOffsetM).toBeGreaterThan(0);
    expect(lookup.nodeMap.get('T11')!.outsideBlades).toBe(true);
    expect(nodeRoutes(lookup.nodeMap.get('T05')!).every((r) => r.kind === 'diverging')).toBe(true);
    expect(new Set(map.facilities!.map((f) => f.kind))).toEqual(new Set(['derailer', 'buffer_stop', 'expansion_joint']));
    expect(map.basemap).toBeUndefined();
  });

  it.each(devices)('cycles, locks, plans and drives every route on $id / $assemblyKind', (node) => {
    const routes = nodeRoutes(node);
    const manual = line(node.id).s;
    const sw = manual.switches[node.id];
    const first = activeIndex(sw);
    for (let i = 0; i < routes.length; i++) {
      expect(commandThrowSwitch(manual, node.id)).toBe(true);
      expect(resolveSwitchTraversal(node, routes[0].edgePair[0], sw).ok).toBe(false);
      run(manual, 2.6);
      expect(activeIndex(sw)).toBe((first + i + 1) % routes.length);
    }
    for (const route of routes) {
      const [from, to] = route.edgePair;
      const { s, c, move } = line(node.id);
      s.interlockingMode = 'stage2_interlocking';
      c.chain = [{ edgeId: from, dir: 1 }];
      c.headS = 24;
      const legal = getLegalNextEdges(map, from, 1);
      expect(legal.some((option) => option.edgeId === to && option.routeIndex === route.index)).toBe(true);
      move(to, 90);
      expect(c.activeRoute?.legs[0].steps.map((step) => step.edgeId)).toEqual([from, to]);
      const result = setInterlockedRouteForConsist(s, c.id);
      expect(result.ok, result.reason).toBe(true);
      expect(positionIndex(result.route!.switchPositions[node.id])).toBe(route.index);
      expect(commandThrowSwitch(s, node.id)).toBe(false);
      run(s, 3);
      const active = s.switches[node.id];
      expect(activeIndex(active)).toBe(route.index);
      expect(resolveSwitchTraversal(node, from, active)).toMatchObject({ ok: true, nextEdgeId: to });
      expect(resolveSwitchTraversal(node, to, active)).toMatchObject({ ok: true, nextEdgeId: from });
      for (const arm of lookup.nodeEdges.get(node.id)!) {
        if (route.edgePair.includes(arm.id)) continue;
        expect(resolveSwitchTraversal(node, arm.id, active)).toMatchObject({ ok: false, reason: 'split_switch' });
      }
      run(s, 43);
      expect(s.incidents).toHaveLength(0);
      expect(c.chain[0].edgeId).toBe(to);
      expect(c.activeRoute).toBeNull();
    }
  });

  it('derails a trailing train entering a non-selected leg of the three-way', () => {
    const { s, c } = line('T07');
    c.chain = [{ edgeId: 'T07B', dir: -1 }];
    c.headS = 0.4;
    c.speed = 7;
    run(s, 0.2);
    expect(s.incidents[0]?.type).toBe('split_switch');
  });

  it.each([['T14', 45], ['T15', 25]] as const)('locks and traverses the entire %s crossover', (id, limit) => {
    const { s, c, move } = line(id);
    s.interlockingMode = 'stage2_interlocking';
    c.controlMode = 'external_ai';
    move(id + 'E', 66);
    const res = setInterlockedRouteForConsist(s, id);
    expect(res.route!.switchPositions).toEqual({ [id + 'A']: 'diverging', [id + 'B']: 'diverging' });
    if (id === 'T15') expect(res.route!.crossingNodeIds).toContain('T15X');
    run(s, 3);
    expect(getSignalAspect(s, id + 'SIG').speedLimitKmh).toBe(limit);
    let peak = 0;
    let heldAfterSecond = false;
    for (let i = 0; i < 850 && c.activeRoute; i++) {
      stepSimulation(s, 0.05);
      if (c.activeSignalLimitMps) peak = Math.max(peak, Math.abs(c.speed) * 3.6);
      if (c.chain[0].edgeId === id + 'E' && c.headS < 10) {
        heldAfterSecond = true;
        expect(c.activeSignalLimitMps).toBeCloseTo(limit / 3.6);
      }
    }
    expect(heldAfterSecond).toBe(true);
    expect(peak).toBeCloseTo(limit, 2);
    expect(c.activeSignalLimitMps).toBeUndefined();
    expect(c.activeRoute).toBeNull();
    expect(s.lockedRoutes).toHaveLength(0);
    expect(s.incidents).toHaveLength(0);
  });

  it('keeps diamond chords passive and rejects a hostile crossing lock or a fouling car', () => {
    const { s, c } = line('T13');
    s.interlockingMode = 'stage2_interlocking';
    expect(s.switches.T13).toBeUndefined();
    expect(commandThrowSwitch(s, 'T13')).toBe(false);
    for (const [from, to] of [['T13A', 'T13C'], ['T13B', 'T13D']]) {
      expect(getLegalNextEdges(map, from, 1).map((o) => o.edgeId)).toEqual([to]);
      expect(getLegalNextEdges(map, to, -1).map((o) => o.edgeId)).toEqual([from]);
    }
    const first = setInterlockedRoute(s, 'T13S', 'T13C');
    expect(first.ok).toBe(true);
    expect(setInterlockedRoute(s, 'T13B2', 'T13D').ok).toBe(false);
    cancelInterlockedRoute(s, first.route!.id);
    c.headS = compiled.T13A.length - 0.25;
    expect(setInterlockedRoute(s, 'T13B2', 'T13D').ok).toBe(false);
  });

  it('reserves the shared gauntlet envelope even without a shared edge or node', () => {
    const s = createSimulationState(map);
    s.interlockingMode = 'stage2_interlocking';
    const r = setInterlockedRoute(s, 'GAS', 'GAE');
    expect(r.ok).toBe(true);
    expect(setInterlockedRoute(s, 'GBS', 'GBE').reason).toContain('共享限界');
    cancelInterlockedRoute(s, r.route!.id);
    const a = s.consists.find((c) => c.id === 'GA')!;
    a.chain = [{ edgeId: 'GA', dir: 1 }];
    a.headS = 35;
    expect(setInterlockedRoute(s, 'GBS', 'GBE').ok).toBe(false);
    a.dispatched = true;
    expect(setInterlockedRoute(s, 'GBS', 'GBE').ok).toBe(true);
  });

  it('normalizes historical binary names and preserves a mid-throw four-state snapshot', () => {
    const { s } = line('T10');
    const old = JSON.parse(exportSaveJson(s));
    old.switches.T01.position = 'reverse';
    old.switches.T01.targetPosition = 'normal';
    delete old.switches.T01.bladePos;
    delete old.derailers;
    const restored = migrateSimState(old);
    expect(restored.switches.T01).toMatchObject({ position: 'diverging', targetPosition: 'straight', bladePos: 1 });
    expect(legacyPosition(activeIndex(restored.switches.T01))).toBe('reverse');
    expect(legacyPosition(positionIndex('normal'))).toBe('normal');
    expect(restored.derailers.DR.position).toBe('engaged');
    for (let i = 0; i < 3; i++) commandThrowSwitch(s, 'T10');
    run(s, 0.7);
    const copy = restoreRuntimeSnapshot(serializeRuntimeSnapshot(s), map);
    expect(copy.switches.T10).toEqual(s.switches.T10);
    run(copy, 2);
    expect(activeIndex(importSaveJson(exportSaveJson(copy)).switches.T10)).toBe(3);
  });
});

describe('true frog angle and signal limit', () => {
  it('applies an explicit JSON number to both the speed and resistance', () => {
    const edited = structuredClone(map);
    edited.nodes.find((n) => n.id === 'T01')!.turnoutNumber = 16;
    const loaded = parseMapJson(JSON.stringify(edited));
    const routes = loaded.nodes.find((n) => n.id === 'T01')!.routes!;
    expect(routes[0]).toMatchObject({ kind: 'through', maxSpeedKmh: null, curveResistanceFactor: 1 });
    expect(routes[1]).toMatchObject({ kind: 'diverging', turnoutNumber: 16, maxSpeedKmh: 60, curveResistanceFactor: 1.08 });
  });
  it('measures a short branch at its chord end without reaching the full gauge', () => {
    const short = structuredClone(map);
    const origin = lookup.nodeMap.get('T03')!.pos;
    for (const id of ['T03B', 'T03C']) {
      const edge = compiled[id].edge;
      const tip = short.nodes.find((n) => n.id === edge.toNodeId)!;
      const scale = 5 / (tip.pos.x - origin.x);
      tip.pos = { x: origin.x + 5, y: origin.y + (tip.pos.y - origin.y) * scale };
    }
    const c = compileMapEdges(short);
    const result = measureFrog(c.T03B, c.T03C, 'T03');
    expect(result.reachedGauge).toBe(false);
    expect(result.s).toBe(5);
    expect(result.turnoutNumber).toBe(12);
  });
  it.each([6, 8, 9, 12, 16] as const)('measures #%i after a tangent-continuous entry', (grade: TurnoutNumber) => {
    // y = m*x²/(2*L) for the first L metres, followed by a constant angle.
    const m = Math.tan(2 * Math.atan(1 / (2 * grade)));
    const points = Array.from({ length: 119 }, (_, i) => {
      const x = (i + 1) / 4;
      return { x, y: m * (x <= 6 ? x * x / 12 : x - 3) };
    });
    const nodes: TrackNode[] = [
      { id: 'O', kind: 'switch', pos: { x: 0, y: 0 } },
      { id: 'A', kind: 'buffer', pos: { x: 30, y: 0 } },
      { id: 'B', kind: 'buffer', pos: { x: 30, y: m * 27 } },
    ];
    const a = { ...map.edges[0], id: 'A', fromNodeId: 'O', toNodeId: 'A' };
    const b = { ...a, id: 'B', toNodeId: 'B', geometry: { type: 'polyline' as const, points } };
    const comp = compileMapEdges({ ...map, nodes, edges: [a, b] });
    const measured = measureFrog(comp.A, comp.B, 'O');
    expect(measured.reachedGauge).toBe(true);
    expect(measured.s).toBeGreaterThan(6);
    expect(measured.turnoutNumber).toBe(grade);
    expect(measured.rawNumber).toBeCloseTo(grade, 2);
  });

  it.each([['T01', 6], ['T02', 8], ['T03', 12], ['T04', 16]] as const)(
    'holds the routed speed until the rear clears %s', (id, number) => {
      const { s, c, move } = line(id);
      s.interlockingMode = 'stage2_interlocking';
      c.controlMode = 'external_ai';
      move(id + 'C', 105);
      expect(setInterlockedRouteForConsist(s, id).ok).toBe(true);
      run(s, 3);
      const info = getSignalAspect(s, id + 'S');
      const kmh = TURNOUT_STANDARDS[number].maxSpeedKmh;
      expect(info.aspect).toBe('yellow_diverging');
      expect(info.speedLimitKmh).toBe(kmh);
      for (const region of ['CN', 'JP', 'US', 'EU'] as const) {
        expect(resolveSignalVisual({ region, role: 'mainline_home', aspect: info.aspect,
          divergingSpeedKmh: kmh }).aspectSummary).toContain(`${kmh} km/h`);
      }
      const zone = getNodeEntryFoulingDistance(getFoulingTopology(map), id + 'C', id);
      let covered = false;
      let released = false;
      for (let i = 0; i < 650 && c.activeRoute; i++) {
        stepSimulation(s, 0.05);
        if (c.chain[0].edgeId !== id + 'C') continue;
        const geo = computeAllGeometries(s)[id];
        if (geo.tailEdgeId !== id + 'C' || geo.tailS < zone) {
          expect(c.activeSignalLimitMps).toBeCloseTo(kmh / 3.6);
          expect(c.speed * 3.6).toBeLessThanOrEqual(kmh + 0.01);
          covered = true;
        } else if (geo.tailS > zone + 2) {
          released = true;
          expect(c.activeSignalLimitMps).toBeUndefined();
        }
      }
      expect(covered && released).toBe(true);
    }
  );

  it('uses the slowest diverging route inside a signal block', () => {
    const { s, c, move } = line('T17');
    s.interlockingMode = 'stage2_interlocking';
    move('BRANCH', 150);
    expect(setInterlockedRouteForConsist(s, c.id).ok).toBe(true);
    run(s, 3);
    expect(getSignalAspect(s, 'S17').speedLimitKmh).toBe(25);
    run(s, 16);
    expect(c.activeSignalLimitMps).toBeCloseTo(25 / 3.6);
  });
});

describe('trackside protection', () => {
  it('rebinds an already locked legacy route to a newly installed derailer', () => {
    const { s } = line('T18');
    s.interlockingMode = 'stage2_interlocking';
    const r = setInterlockedRoute(s, 'S18', 'TEST').route!;
    const legacy = JSON.parse(exportSaveJson(s));
    delete legacy.derailers;
    delete legacy.lockedRoutes[0].derailerIds;
    const restored = migrateSimState(legacy);
    stepSimulation(restored, 0.05);
    expect(restored.derailers.DR).toMatchObject({ position: 'retracted', lockedBy: r.id });
  });
  it('rejects a stop on a multi-port node or a device outside the edge', () => {
    const bad = structuredClone(map);
    const buffer = bad.facilities!.find((f) => f.kind === 'buffer_stop')!;
    const device = bad.facilities!.find((f) => f.kind === 'derailer')!;
    buffer.nodeId = 'T10';
    device.s = -10;
    const check = validateMap(bad);
    expect(check.errors.join(' ')).toContain(buffer.id);
    expect(check.errors.join(' ')).toContain(device.id);
  });
  it('stops at an engaged device and forbids throwing it under a vehicle', () => {
    const { s, c, move } = line('T18');
    move('TEST', 420);
    run(s, 35);
    expect(c.headS).toBeCloseTo(166, 1);
    expect(c.speed).toBe(0);
    expect(c.aiState).toBe('waiting_signal');
    expect(commandToggleDerailer(s, 'DR')).toBe(true);
    run(s, 4);
    expect(c.headS).toBeGreaterThan(170);
    expect(commandToggleDerailer(s, 'DR')).toBe(false);
    expect(s.incidents).toHaveLength(0);
  });

  it.each([1, 2, 3])('withdraws the derailer for controlled moves and resets after clearance at stage %i', (stage) => {
    const { s, c, move } = line('T18');
    if (stage === 3) devUnlockAllTech(s);
    else s.interlockingMode = stage === 1 ? 'stage1_track_circuit' : 'stage2_interlocking';
    move('TEST', 420);
    if (stage === 2) expect(setInterlockedRouteForConsist(s, c.id).ok).toBe(true);
    run(s, 2);
    expect(s.derailers.DR.position).toBe('retracted');
    expect(s.derailers.DR.lockedBy).toBeTruthy();
    expect(commandToggleDerailer(s, 'DR')).toBe(false);
    run(s, 60);
    expect(c.headS).toBeCloseTo(420, 0);
    expect(s.derailers.DR.position).toBe('engaged');
    expect(s.incidents).toHaveLength(0);
  });

  it('keeps the derailer withdrawn on cancellation while the rear still covers it', () => {
    const { s, c } = line('T18');
    s.interlockingMode = 'stage2_interlocking';
    const r = setInterlockedRoute(s, 'S18', 'TEST').route!;
    expect(s.derailers.DR.lockedBy).toBe(r.id);
    c.headS = 172;
    cancelInterlockedRoute(s, r.id);
    expect(s.derailers.DR.position).toBe('retracted');
    c.headS = 190;
    stepInterlocking(s, computeAllGeometries(s));
    expect(s.derailers.DR.position).toBe('engaged');
  });

  it.each([1, -1])('intercepts a runaway crossing the device in direction %i', (dir) => {
    const { s, c } = line('T18');
    c.headS = dir === 1 ? 169.8 : 170.2 + c.vehicles[0].length;
    c.speed = 20 * dir;
    stepSimulation(s, 0.05);
    expect(c.derailed).toBe(true);
    expect(s.incidents[0]).toMatchObject({ type: 'derailer', title: '脱轨器防护脱轨' });
    expect(s.incidents[0].pos.x).toBeCloseTo(758);
  });

  it.each([0.8, 8])('uses the hydraulic buffer offset and impact tolerance at %i m/s', (speed) => {
    const { s, c } = line('T18');
    c.headS = 501.45;
    c.speed = speed;
    run(s, 0.15);
    expect(c.headS).toBeCloseTo(501.5);
    expect(c.derailed).toBe(speed > 1.5);
    if (speed > 1.5) expect(s.incidents[0].type).toBe('buffer_strike');
  });

  it('holds a scheduled arrival outside a bidirectional portal during an opposing partial departure', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(yard)));
    const c = state.consists[0];
    const exit = state.map.nodes.find((n) => n.name === '南四日市・龟山')!;
    c.chain = [{ edgeId: state.map.edges.find((e) => e.code === 'M10-2')!.id, dir: -1 }];
    c.headS = 110;
    enqueueTask(state, c.id, { type: 'dispatch', portalNodeId: exit.id, label: '对向出场' });
    const notice = scheduleExternalTrain(state, { kind: 'through_pass', label: '站外待进', entryPortalNodeId: exit.id });
    expect(canAdmitExternalTrainAtPortal(state, notice)).toMatchObject({ allowed: false, blockingConsistId: c.id });
  });
});
