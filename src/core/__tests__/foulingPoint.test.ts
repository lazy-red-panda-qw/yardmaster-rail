import { describe, expect, it } from 'vitest';
import yokkaichiData from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  YardMapData,
  commandThrowSwitch,
  compileMapEdges,
  computeAllGeometries,
  createSimulationState,
  enqueueTask,
  getFoulingPointWorldPos,
  getFoulingTopology,
  getNodeEntryFoulingDistance,
  parseMapJson,
  sampleEdge,
  setInterlockedRouteForConsist,
  spawnTestThroughTrain,
  stepSimulation,
} from '../index';

function createSwitchComparisonMap(angleDeg: number, id: string): YardMapData {
  const rad = (angleDeg * Math.PI) / 180;
  const len = 90;
  return {
    id,
    name: id,
    description: 'Single switch fouling comparison map',
    version: '1.0.0',
    signalSystem: 'JP',
    initialInterlockingMode: 'stage2_interlocking',
    initialUpgrades: { electricSwitches: true, arsAutoRouting: false },
    bounds: { minX: -120, maxX: 120, minY: -50, maxY: 50 },
    nodes: [
      { id: 'N_FACE', kind: 'buffer', pos: { x: -100, y: 0 } },
      {
        id: 'SW',
        name: 'SW1',
        kind: 'switch',
        pos: { x: 0, y: 0 },
        switchConfig: {
          facingEdgeId: 'E_FACE',
          straightEdgeId: 'E_STR',
          divergingEdgeId: 'E_DIV',
          initialState: 'straight',
          throwDurationSec: 2.5,
        },
      },
      { id: 'N_STR', kind: 'buffer', pos: { x: len, y: 0 } },
      { id: 'N_DIV', kind: 'buffer', pos: { x: len * Math.cos(rad), y: len * Math.sin(rad) } },
    ],
    edges: [
      { id: 'E_FACE', code: 'F1', name: 'F1', fromNodeId: 'N_FACE', toNodeId: 'SW', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_STR', code: 'S1', name: 'S1', fromNodeId: 'SW', toNodeId: 'N_STR', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
      { id: 'E_DIV', code: 'D1', name: 'D1', fromNodeId: 'SW', toNodeId: 'N_DIV', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
    ],
    signals: [],
    initialConsists: [],
  };
}

describe('Phase 3.2g fouling point (警冲标) geometry, active stop & passive interlocking', () => {
  it('computes larger fouling distance on shallow 1:12 switch than steep switch, caps parallel tracks, and covers crossings', () => {
    const steepMap = createSwitchComparisonMap(18, 'steep');
    const shallowMap = createSwitchComparisonMap(4.76, 'shallow_1_12'); // 1:12 frog angle

    const steepTopo = getFoulingTopology(steepMap);
    const shallowTopo = getFoulingTopology(shallowMap);

    const steepDiv = getNodeEntryFoulingDistance(steepTopo, 'E_DIV', 'SW');
    const shallowDiv = getNodeEntryFoulingDistance(shallowTopo, 'E_DIV', 'SW');
    expect(shallowDiv).toBeGreaterThan(steepDiv * 2.2);
    expect(getNodeEntryFoulingDistance(shallowTopo, 'E_FACE', 'SW')).toBe(0);

    // At fouling post, center-to-center distance >= maxVehicleWidth + 0.15
    const post = getFoulingPointWorldPos(shallowTopo, 'SW')!;
    expect(post).not.toBeNull();
    const centerDist = Math.hypot(
      post.straightPt.x - post.divergingPt.x,
      post.straightPt.y - post.divergingPt.y
    );
    expect(centerDist).toBeGreaterThanOrEqual(shallowTopo.maxVehicleWidth + 0.15);

    // Parallel-track cap guard: tracks diverging then running parallel at 3.25m (between maxW+0.15=3.10 and clearance=3.40)
    const parallelMap: YardMapData = {
      id: 'parallel_cap',
      name: 'parallel_cap',
      description: '',
      version: '1.0.0',
      signalSystem: 'JP',
      bounds: { minX: -20, maxX: 120, minY: -20, maxY: 20 },
      nodes: [
        { id: 'NF', kind: 'buffer', pos: { x: -20, y: 0 } },
        {
          id: 'SW',
          kind: 'switch',
          pos: { x: 0, y: 0 },
          switchConfig: {
            facingEdgeId: 'EF',
            straightEdgeId: 'ES',
            divergingEdgeId: 'ED',
            initialState: 'straight',
          },
        },
        { id: 'NS', kind: 'buffer', pos: { x: 100, y: 0 } },
        { id: 'ND', kind: 'buffer', pos: { x: 100, y: 3.25 } },
      ],
      edges: [
        { id: 'EF', code: 'F', name: 'F', fromNodeId: 'NF', toNodeId: 'SW', trackType: 'mainline', maxSpeedMps: 10, geometry: { type: 'line' } },
        { id: 'ES', code: 'S', name: 'S', fromNodeId: 'SW', toNodeId: 'NS', trackType: 'mainline', maxSpeedMps: 10, geometry: { type: 'line' } },
        {
          id: 'ED',
          code: 'D',
          name: 'D',
          fromNodeId: 'SW',
          toNodeId: 'ND',
          trackType: 'yard',
          maxSpeedMps: 8,
          geometry: { type: 'polyline', points: [{ x: 18, y: 3.25 }] },
        },
      ],
      signals: [],
      initialConsists: [],
    };
    const pTopo = getFoulingTopology(parallelMap);
    const pDiv = getNodeEntryFoulingDistance(pTopo, 'ED', 'SW');
    expect(pDiv).toBeGreaterThan(10);
    expect(pDiv).toBeLessThan(30); // Capped near inflection point, NOT stretched to 60m!

    // 4-way diamond crossing: all 4 edges have finite positive foulingDistance
    const crossMap: YardMapData = {
      id: 'cross_foul',
      name: 'cross_foul',
      description: '',
      version: '1.0.0',
      signalSystem: 'JP',
      bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100 },
      nodes: [
        { id: 'NW', kind: 'buffer', pos: { x: -80, y: 0 } },
        { id: 'NE', kind: 'buffer', pos: { x: 80, y: 0 } },
        { id: 'NN', kind: 'buffer', pos: { x: -40, y: -40 } },
        { id: 'NS', kind: 'buffer', pos: { x: 40, y: 40 } },
        {
          id: 'NX',
          kind: 'crossing',
          pos: { x: 0, y: 0 },
          crossingConfig: { pairA: ['EW', 'EE'], pairB: ['EN', 'ES'] },
        },
      ],
      edges: [
        { id: 'EW', code: 'W', name: 'W', fromNodeId: 'NW', toNodeId: 'NX', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
        { id: 'EE', code: 'E', name: 'E', fromNodeId: 'NX', toNodeId: 'NE', trackType: 'mainline', maxSpeedMps: 12, geometry: { type: 'line' } },
        { id: 'EN', code: 'N', name: 'N', fromNodeId: 'NN', toNodeId: 'NX', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
        { id: 'ES', code: 'S', name: 'S', fromNodeId: 'NX', toNodeId: 'NS', trackType: 'yard', maxSpeedMps: 8, geometry: { type: 'line' } },
      ],
      signals: [],
      initialConsists: [],
    };
    const cTopo = getFoulingTopology(crossMap);
    for (const eid of ['EW', 'EE', 'EN', 'ES']) {
      const d = getNodeEntryFoulingDistance(cTopo, eid, 'NX');
      expect(Number.isFinite(d)).toBe(true);
      expect(d).toBeGreaterThan(0.5);
      expect(d).toBeLessThan(20);
    }
  });

  it('stops converging train outside shallow 1:12 fouling point with zero SAT collisions during through pass', () => {
    const map = createSwitchComparisonMap(4.76, 'shallow_pass_test');
    const topo = getFoulingTopology(map);
    const divFoul = getNodeEntryFoulingDistance(topo, 'E_DIV', 'SW');
    expect(divFoul).toBeGreaterThan(30);

    // Train A approaches SW from diverging side while SW is aligned straight -> must stop outside divFoul!
    // Train B cruises at full speed along straight track facing <-> straight
    map.initialConsists = [
      {
        id: 'TRAIN_A',
        name: 'A-Wait',
        edgeId: 'E_DIV',
        headS: 80,
        dir: -1,
        maxSpeedMps: 8,
        vehicles: [
          { id: 'va1', code: 'DE10-A', kind: 'shunter', length: 14.2, width: 2.95, color: '#C4533A', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
      {
        id: 'TRAIN_B',
        name: 'B-Through',
        edgeId: 'E_STR',
        headS: 75,
        dir: -1,
        maxSpeedMps: 12,
        vehicles: [
          { id: 'vb1', code: 'DF200-B', kind: 'mainline_loco', length: 19.6, width: 2.95, color: '#B84A39', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
          { id: 'vb2', code: 'HOKI-1', kind: 'gondola', length: 13.2, width: 2.9, color: '#4E5358', cargoType: 'coal', cargoLoaded: true, isLocomotive: false },
        ],
      },
    ];

    const state = createSimulationState(map);
    enqueueTask(state, 'TRAIN_A', {
      type: 'move',
      targetEdgeId: 'E_FACE',
      targetS: 20,
      label: 'A converging to facing',
    });
    enqueueTask(state, 'TRAIN_B', {
      type: 'move',
      targetEdgeId: 'E_FACE',
      targetS: 10,
      label: 'B through straight',
    });

    for (let i = 0; i < 320; i++) {
      stepSimulation(state, 0.1);
    }

    expect(state.incidents).toHaveLength(0);
    const trainA = state.consists.find((c) => c.id === 'TRAIN_A')!;
    const trainB = state.consists.find((c) => c.id === 'TRAIN_B')!;
    expect(trainA.derailed).toBe(false);
    expect(trainB.derailed).toBe(false);

    // Train A nose (headS measured from SW along E_DIV) must be strictly outside fouling distance
    expect(trainA.chain[0].edgeId).toBe('E_DIV');
    expect(trainA.headS).toBeGreaterThanOrEqual(divFoul + 1.0);
    // Train B passed completely onto E_FACE with zero collisions
    expect(trainB.chain[0].edgeId).toBe('E_FACE');
  });

  it('blocks interlocking route & switch throw when a freight car fouls the switch, then releases once cleared', () => {
    const map = createSwitchComparisonMap(4.76, 'passive_foul_test');
    const topo = getFoulingTopology(map);
    const divFoul = getNodeEntryFoulingDistance(topo, 'E_DIV', 'SW');

    map.initialConsists = [
      {
        id: 'FOUL_CAR',
        name: 'TAKI-FOUL',
        edgeId: 'E_DIV',
        // Rear end near SW inside [0, divFoul + 0.5]
        headS: divFoul - 5 + 13.6,
        dir: 1,
        maxSpeedMps: 6,
        vehicles: [
          { id: 'fc1', code: 'TAKI-1', kind: 'tankcar', length: 13.6, width: 2.9, color: '#4F7259', cargoType: 'fuel', cargoLoaded: true, isLocomotive: false },
        ],
      },
      {
        id: 'THRU_LOCO',
        name: 'DF200-T',
        edgeId: 'E_FACE',
        headS: 80,
        dir: 1,
        maxSpeedMps: 12,
        vehicles: [
          { id: 'tl1', code: 'DF200-T', kind: 'mainline_loco', length: 19.6, width: 2.95, color: '#B84A39', cargoType: 'none', cargoLoaded: false, isLocomotive: true },
        ],
      },
    ];

    const state = createSimulationState(map);
    enqueueTask(state, 'THRU_LOCO', {
      type: 'move',
      targetEdgeId: 'E_STR',
      targetS: 60,
      label: 'straight past fouled SW',
    });

    // 1. Interlocking MUST reject route through fouled switch
    const blocked = setInterlockedRouteForConsist(state, 'THRU_LOCO', {
      geos: computeAllGeometries(state),
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toContain('警冲标');
    expect(blocked.reason).toContain('侵限');

    // 2. Manual switch throw MUST also be rejected in Stage 2
    expect(commandThrowSwitch(state, 'SW')).toBe(false);

    // 3. Pull freight car strictly outside fouling point -> route & switch throw immediately allowed!
    const car = state.consists.find((c) => c.id === 'FOUL_CAR')!;
    car.headS = divFoul + 2.5 + 13.6;
    const cleared = setInterlockedRouteForConsist(state, 'THRU_LOCO', {
      geos: computeAllGeometries(state),
    });
    expect(cleared.ok).toBe(true);
  });

  it('audits all JR Yokkaichi switches & crossings for valid finite fouling distances and runs 120s ARS smoke', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const compiled = compileMapEdges(map);
    const topo = getFoulingTopology(map, compiled);

    const entries = Object.values(topo.entries);
    expect(entries.length).toBeGreaterThanOrEqual(70 * 2 + 2 * 4);
    for (const e of entries) {
      expect(Number.isFinite(e.foulingDistance)).toBe(true);
      expect(e.foulingDistance).toBeGreaterThanOrEqual(0);
      expect(e.foulingDistance).toBeLessThanOrEqual(60);
    }

    const switches = map.nodes.filter((n) => n.kind === 'switch');
    for (const sw of switches) {
      const post = getFoulingPointWorldPos(topo, sw.id);
      expect(post).not.toBeNull();
      expect(Number.isFinite(post!.pos.x)).toBe(true);
      expect(Number.isFinite(post!.pos.y)).toBe(true);
      const sp = sampleEdge(compiled[post!.straightEdgeId], 0);
      expect(Number.isFinite(sp.x)).toBe(true);
    }

    // 120s multi-train ARS headless smoke check
    const state = createSimulationState(map);
    spawnTestThroughTrain(state, true);
    const de10 = state.consists[0];
    const targetYard = map.edges.find(
      (e) => e.id !== de10.chain[0].edgeId && e.trackType === 'yard'
    );
    if (targetYard) {
      enqueueTask(state, de10.id, {
        type: 'move',
        targetEdgeId: targetYard.id,
        label: '警冲标烟雾测试',
      });
    }
    for (let i = 0; i < 1200; i++) {
      stepSimulation(state, 0.1);
    }
    expect(state.incidents).toHaveLength(0);
  }, 15000);
});
