import type { TrackEdge, TrackNode, TrackworkAssemblyKind, TurnoutNumber, YardMapData } from '../../src/core/types';
import { makePortRoutes } from '../../src/core/trackwork';
import { getRollingStockPreset } from '../../src/core/rollingStock';
import { applyTrackwork } from './trackwork';

export function buildProvingGround(): YardMapData {
  const map: YardMapData = {
    id: 'trackwork_proving_ground', name: '工务标准样板靶场', version: '1.0.0',
    description: '独立试验线 · 左键循环扳岔 · F9 切换联锁阶段或进行防溜试验',
    bounds: { minX: 0, minY: 0, maxX: 1120, maxY: 700 },
    signalSystem: 'CN', initialFunds: 100000, shunterFleetCap: 24,
    trackwork: { profile: 'CN-1435' },
    nodes: [], edges: [], signals: [], facilities: [], assemblies: [],
    initialConsists: [], scenery: [], cameraBookmarks: [],
  };
  const node = (id: string, x: number, y: number, kind: TrackNode['kind'] = 'buffer') => {
    const n: TrackNode = { id, kind, pos: { x, y } };
    map.nodes.push(n);
    return n;
  };
  const edge = (id: string, from: TrackNode, to: TrackNode): TrackEdge => {
    const e: TrackEdge = {
      id, code: id, name: id, fromNodeId: from.id, toNodeId: to.id, trackType: 'mainline',
      maxSpeedMps: 100 / 3.6, maxSpeedKmh: 100, geometry: { type: 'line' },
    };
    map.edges.push(e);
    return e;
  };
  const panel = (x: number, y: number, title: string, w = 266) => {
    map.scenery!.push(
      { id: 'pad_' + title, kind: 'concrete_pad', x: x - w / 2, y: y - 76, w, h: 126, color: '#c7bba4' },
      { id: 'title_' + title, kind: 'label', x, y: y - 57, text: title, color: '#493b2a', fontSize: 11 }
    );
    map.cameraBookmarks!.push({ id: 'view_' + title, label: title, center: { x, y }, zoom: 3.6 });
  };
  const loco = (id: string, edgeId: string, headS = 24) => {
    const spec = getRollingStockPreset('CN').shunter;
    map.initialConsists.push({ id, name: id + ' 试验机', edgeId, headS, dir: 1, vehicles: [{
      id: id + '_loco', code: id, kind: 'shunter', modelId: spec.modelId,
      length: spec.length, width: spec.width, color: '#9b5234', isLocomotive: true,
      cargoLoaded: false, cargoType: 'none',
    }] });
  };
  const signal = (id: string, edgeId: string, s: number) => {
    map.signals.push({ id, edgeId, s, name: id, kind: 'main', role: 'mainline_home',
      direction: 1, initialAspect: 'green' });
  };
  function turnout(n: TrackNode, incoming: string, straight: string, diverging: string, grade: TurnoutNumber) {
    n.kind = 'switch';
    n.assemblyKind = 'simple_turnout';
    n.switchConfig = { facingEdgeId: incoming, straightEdgeId: straight, divergingEdgeId: diverging, initialState: 'straight' };
    n.routes = makePortRoutes('simple_turnout', [incoming, straight, diverging], grade);
  }
  const examples: Array<[TrackworkAssemblyKind, string, TurnoutNumber]> = [
    ['simple_turnout', '单开  #6', 6], ['simple_turnout', '单开  #8', 8],
    ['simple_turnout', '单开  #12', 12], ['simple_turnout', '单开  #16', 16],
    ['symmetric_wye', '对称双开', 9], ['curved_wye', '同侧曲线双开', 8],
    ['symmetric_three_way', '对称三开', 9], ['asymmetric_three_way', '错位三开', 12],
    ['single_slip', '单式交分', 8], ['double_slip_inside', '内置复式交分', 9],
    ['double_slip_outside', '外置复式交分', 12], ['movable_point_diamond', '可动心轨菱形', 16],
    ['diamond_crossing', '固定菱形平交', 8],
  ];
  for (const [i, [kind, title, grade]] of examples.entries()) {
    const x = 140 + 280 * (i % 4);
    const y = 84 + 139 * Math.floor(i / 4);
    const id = 'T' + String(i + 1).padStart(2, '0');
    panel(x, y, id + '   ' + title);
    const n = node(id, x, y, kind === 'diamond_crossing' ? 'crossing' : 'switch');
    n.name = id;
    n.assemblyKind = kind;
    const diamond = i >= 8;
    const three = kind.includes('three_way');
    const h = 112 * Math.tan(2 * Math.atan(1 / (2 * grade)));
    const arms = diamond ? [[-112, -h / 2], [-112, h / 2], [112, h / 2], [112, -h / 2]]
      : three ? [[-112, 0], [112, -h], [112, 0], [112, h]]
      : kind === 'symmetric_wye' ? [[-112, 0], [112, -h / 2], [112, h / 2]]
      : [[-112, 0], [112, 0], [112, h]];
    const ports = arms.map(([dx, dy], j) => {
      const key = id + 'ABCD'[j];
      const end = node(key + '_stop', x + dx, y + dy);
      const e = dx < 0 ? edge(key, end, n) : edge(key, n, end);
      if (kind === 'curved_wye' && dx > 0) {
        end.pos.y += 17;
        e.geometry = { type: 'quadratic', control: { x: x + 56, y: y + dy / 2 } };
      }
      return key;
    });
    n.routes = makePortRoutes(kind, ports, grade);
    if (three) n.initialRouteIndex = 1;
    if (kind === 'asymmetric_three_way') n.bladeOffsetM = 7.5;
    if (kind === 'double_slip_outside') n.outsideBlades = true;
    if (kind === 'diamond_crossing') n.crossingConfig = { pairA: [ports[0], ports[2]], pairB: [ports[1], ports[3]] };
    if (kind === 'simple_turnout') turnout(n, ports[0], ports[1], ports[2], grade);
    loco(id, ports[0]);
    signal(id + 'S', ports[0], 51);
    if (diamond) signal(id + 'B2', ports[1], 65);
  }

  for (const scissors of [false, true]) {
    const id: string = scissors ? 'T15' : 'T14';
    const x = scissors ? 700 : 420;
    const y = 501;
    panel(x, y, id + (scissors ? '   交叉渡线' : '   单渡线  #12'));
    const grade = scissors ? 8 : 12;
    const h = 43 * Math.tan(2 * Math.atan(1 / (2 * grade)));
    const a = node(id + 'A', x - 43, y - h);
    const b = node(id + 'B', x + 43, y + h);
    const c = node(id + 'C', x + 43, y - h, 'junction');
    const d = node(id + 'D', x - 43, y + h, 'junction');
    edge(id + 'W', node(id + 'NW', x - 118, y - h), a);
    edge(id + 'E', b, node(id + 'SE', x + 118, y + h));
    edge(id + 'N', a, c);
    edge(id + 'S', d, b);
    edge(id + 'L', node(id + 'SW', x - 118, y + h), d);
    edge(id + 'R', c, node(id + 'NE', x + 118, y - h));
    if (!scissors) {
      edge(id + 'X', a, b);
      turnout(a, id + 'W', id + 'N', id + 'X', grade);
      turnout(b, id + 'E', id + 'S', id + 'X', grade);
    } else {
      const cr = node(id + 'X', x, y, 'crossing');
      edge(id + 'AX', a, cr);
      edge(id + 'XB', cr, b);
      edge(id + 'DX', d, cr);
      edge(id + 'XC', cr, c);
      cr.crossingConfig = { pairA: [id + 'AX', id + 'XB'], pairB: [id + 'DX', id + 'XC'] };
      turnout(a, id + 'W', id + 'N', id + 'AX', grade);
      turnout(b, id + 'E', id + 'S', id + 'XB', grade);
      turnout(c, id + 'R', id + 'N', id + 'XC', grade);
      turnout(d, id + 'L', id + 'S', id + 'DX', grade);
      map.assemblies!.push({ id, kind: 'scissors_crossover', nodeIds: [a.id, b.id, c.id, d.id, cr.id],
        edgeIds: cr.crossingConfig.pairA.concat(cr.crossingConfig.pairB) });
    }
    loco(id, id + 'W', 18);
    signal(id + 'SIG', id + 'W', 37);
  }
  panel(980, 501, 'T16   套线 · 共享限界');
  for (const side of ['A', 'B']) {
    const k = 'G' + side;
    const dy = side === 'A' ? -1 : 1;
    const start = node(k + '1', 944, 501 + dy * 0.36, 'junction');
    const end = node(k + '2', 1016, 501 + dy * 0.36, 'junction');
    edge(k + 'W', node(k + '0', 860, 501 + dy * 18), start);
    edge(k, start, end).clearanceGroupId = 'G';
    edge(k + 'E', end, node(k + '3', 1100, 501 + dy * 18));
    loco(k, k + 'W', 18);
    signal(k + 'S', k + 'W', 42);
  }
  map.assemblies!.push({ id: 'T16', kind: 'gauntlet_track', clearanceGroupId: 'G',
    nodeIds: ['GA1', 'GA2', 'GB1', 'GB2'], edgeIds: ['GA', 'GB'] });
  panel(280, 640, 'T17   串联分歧   #12 → #8', 546);
  const s1 = node('S12', 196, 633);
  const s2 = node('S8', 332, 645);
  edge('APP', node('WEST', 32, 633), s1);
  edge('MAIN', s1, node('END1', 510, 633));
  edge('LINK', s1, s2);
  edge('OUT', s2, node('END2', 510, 661));
  edge('BRANCH', s2, node('END3', 510, 677));
  turnout(s1, 'APP', 'MAIN', 'LINK', 12);
  turnout(s2, 'LINK', 'OUT', 'BRANCH', 8);
  loco('T17', 'APP');
  signal('S17', 'APP', 84);
  panel(840, 640, 'T18   防溜 · 桥梁伸缩 · 液压车挡', 546);
  edge('TEST', node('D_W', 588, 640), node('D_E', 1092, 640));
  loco('T18', 'TEST', 60);
  signal('S18', 'TEST', 114);
  map.facilities!.push(
    { id: 'DR', kind: 'derailer', name: '试验脱轨器', edgeId: 'TEST', s: 170, direction: 1 },
    { id: 'BJ1', kind: 'expansion_joint', bridgeId: 'SP', edgeId: 'TEST', s: 262, direction: 1,
      name: '试验桥西端', inspection: '滑移与伸缩余量' },
    { id: 'BJ2', kind: 'expansion_joint', bridgeId: 'SP', edgeId: 'TEST', s: 382, direction: -1,
      name: '试验桥东端', inspection: '滑移与伸缩余量' },
    { id: 'HYD', kind: 'buffer_stop', nodeId: 'D_E', type: 'friction_hydraulic',
      setbackM: 2.5, impactToleranceMps: 1.5 },
  );
  map.scenery!.push({ id: 'SP', kind: 'bridge_deck', x: 910, y: 640, w: 120, h: 9, angle: 0 });
  return applyTrackwork(map);
}
