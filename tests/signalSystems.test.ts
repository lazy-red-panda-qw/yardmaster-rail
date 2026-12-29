import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import yokkaichiData from '../public/maps/yokkaichi_jr_yard.json';
import {
  SIGNAL_SYSTEM_IDS,
  SignalAspect,
  SignalDef,
  SignalHousingKind,
  SignalRole,
  createSimulationState,
  getCompiledEdges,
  getSignalSystemPreset,
  parseMapJson,
  resolveSignalMountType,
  resolveSignalPresentation,
  resolveSignalRole,
  resolveSignalSide,
  resolveSignalVisual,
} from '../src/core';
import {
  computeSignalWorldAnchor,
  computeTurnoutGeometry,
} from '../src/renderer/switchGeometry';

const mainSig: SignalDef = {
  id: 'S_MAIN',
  name: 'X1 主',
  kind: 'main',
  edgeId: 'E_M_W',
  s: 40,
  direction: 1,
  initialAspect: 'red',
};

const shuntSig: SignalDef = {
  id: 'S_SHUNT',
  name: 'T1 调',
  kind: 'shunt',
  edgeId: 'E_Y1_E',
  s: 50,
  direction: 1,
  initialAspect: 'red',
};

describe('regional signal systems', () => {
  it('defaults to CN preset when signalSystem is omitted', () => {
    expect(getSignalSystemPreset(undefined).id).toBe('CN');
    expect(resolveSignalSide(mainSig, undefined)).toBe('right');
  });

  it('defines all 4 presets with authentic sides and lamp mappings', () => {
    expect(SIGNAL_SYSTEM_IDS).toEqual(['CN', 'US', 'JP', 'EU']);
    expect(getSignalSystemPreset('CN').defaultSide).toBe('right');
    expect(getSignalSystemPreset('US').defaultSide).toBe('right');
    expect(getSignalSystemPreset('JP').defaultSide).toBe('left');
    expect(getSignalSystemPreset('EU').defaultSide).toBe('right');

    // CN dwarf shunt signal uses BLUE for stop ('red') and moon-WHITE for proceed ('white')
    const cnStop = resolveSignalPresentation(shuntSig, 'red', 'CN');
    expect(cnStop.display.primaryColor).toBe('blue');
    expect(cnStop.display.aspectName).toBe('蓝灯');
    const cnClear = resolveSignalPresentation(shuntSig, 'white', 'CN');
    expect(cnClear.display.primaryColor).toBe('white');
    expect(cnClear.display.aspectName).toBe('月白灯');

    // US & JP dwarf shunt signals use RED for stop
    expect(resolveSignalPresentation(shuntSig, 'red', 'US').display.primaryColor).toBe('red');
    expect(resolveSignalPresentation(shuntSig, 'red', 'JP').display.primaryColor).toBe('red');
    // EU dwarf shunt signal uses BLUE for stop
    expect(resolveSignalPresentation(shuntSig, 'red', 'EU').display.primaryColor).toBe('blue');
  });

  it('infers mountType automatically and honors explicit overrides', () => {
    expect(resolveSignalMountType(mainSig)).toBe('high');
    expect(resolveSignalMountType(shuntSig)).toBe('dwarf');
    expect(resolveSignalMountType({ ...shuntSig, mountType: 'high' })).toBe('high');

    // JP defaults left, but sideOverride forces right
    expect(resolveSignalSide(mainSig, 'JP')).toBe('left');
    expect(resolveSignalSide({ ...mainSig, sideOverride: 'right' }, 'JP')).toBe('right');
  });

  it('anchors JP signals on opposite side of track compared to CN signals', () => {
    const map = parseMapJson(JSON.stringify(goldenData));
    const compiled = getCompiledEdges(map);
    const sig = map.signals.find((s) => s.id === 'SIG_M_W_IN')!;
    const cnAnchor = computeSignalWorldAnchor(sig, compiled, 'CN')!;
    const jpAnchor = computeSignalWorldAnchor(sig, compiled, 'JP')!;

    expect(cnAnchor.side).toBe('right');
    expect(jpAnchor.side).toBe('left');
    // Mainline E_M_W runs east (+X), so right-hand side is +Y and left-hand side is -Y
    expect(cnAnchor.mastPos.y).toBeGreaterThan(cnAnchor.trackPos.y);
    expect(jpAnchor.mastPos.y).toBeLessThan(jpAnchor.trackPos.y);
    // Facing angle points west (PI) toward oncoming eastbound trains
    expect(Math.abs(Math.cos(cnAnchor.facingAngle) + 1)).toBeLessThan(0.01);
  });

  it('exposes extensible declarative lens arrays and illumination modes', () => {
    const cnHigh = resolveSignalPresentation(mainSig, 'red', 'CN');
    expect(cnHigh.head.lenses.length).toBe(3);
    expect(cnHigh.display.litLenses).toEqual([
      { id: 'bot', color: 'red', mode: 'steady' },
    ]);
    const cnDwarf = resolveSignalPresentation(shuntSig, 'red', 'CN');
    expect(cnDwarf.head.lenses.length).toBe(2);
    expect(cnDwarf.display.litLenses).toEqual([
      { id: 'bot', color: 'blue', mode: 'steady' },
    ]);
  });

  it('ensures every signal in golden map clears adjacent switch sleepers and other track centerlines (>= 1.8m)', () => {
    const map = parseMapJson(JSON.stringify(goldenData));
    const state = createSimulationState(map);
    const compiled = getCompiledEdges(map);

    // Precompute turnout sleeper extent for every switch node
    const switchSleeperExtents = new Map<string, number>();
    for (const node of map.nodes) {
      if (node.kind !== 'switch') continue;
      const geo = computeTurnoutGeometry(node, state.switches[node.id], compiled);
      if (geo) {
        switchSleeperExtents.set(node.id, geo.frogDistStraight + 2.4);
      }
    }

    for (const sig of map.signals) {
      const anchor = computeSignalWorldAnchor(sig, compiled, map.signalSystem)!;
      const selfEdge = compiled[sig.edgeId].edge;

      // 1. Must sit outside adjacent trailing switch extended sleeper zone
      for (const [nodeId, distFromNode] of [
        [selfEdge.fromNodeId, sig.s] as const,
        [selfEdge.toNodeId, compiled[sig.edgeId].length - sig.s] as const,
      ]) {
        const node = map.nodes.find((n) => n.id === nodeId);
        if (node?.kind === 'switch' && node.switchConfig) {
          const isTrailingBranch =
            node.switchConfig.straightEdgeId === sig.edgeId ||
            node.switchConfig.divergingEdgeId === sig.edgeId;
          const sleeperEnd = switchSleeperExtents.get(nodeId) ?? 12.8;
          if (isTrailingBranch) {
            expect(
              distFromNode,
              `${sig.id} (${sig.name}) too close to switch ${nodeId} sleepers (${distFromNode.toFixed(1)}m <= ${sleeperEnd.toFixed(1)}m)`
            ).toBeGreaterThan(sleeperEnd);
          }
        }
      }

      // 2. Mast anchor must be >= 1.8m from EVERY other track centerline
      let minOther = Infinity;
      let nearestEdgeId = '';
      for (const otherEdge of map.edges) {
        if (otherEdge.id === sig.edgeId) continue;
        for (const sp of compiled[otherEdge.id].samples) {
          const d = Math.hypot(sp.x - anchor.mastPos.x, sp.y - anchor.mastPos.y);
          if (d < minOther) {
            minOther = d;
            nearestEdgeId = otherEdge.id;
          }
        }
      }
      expect(
        minOther,
        `${sig.id} (${sig.name}) mast only ${minOther.toFixed(2)}m from ${nearestEdgeId}`
      ).toBeGreaterThanOrEqual(1.8);
    }
  });
});

describe('Phase 4.2b 4-region signal presets (60-matrix, authentic features & role classification)', () => {
  const VALID_HOUSINGS = new Set<SignalHousingKind>([
    'vertical_3',
    'vertical_4',
    'vertical_5',
    'dual_head_us',
    'board_ks_eu',
    'dwarf_2_cn',
    'dwarf_2_us',
    'position_light_jp',
    'dwarf_sh_eu',
  ]);
  const ROLES: SignalRole[] = ['mainline_home', 'mainline_block', 'shunting'];
  const ASPECTS: SignalAspect[] = [
    'red',
    'yellow_diverging',
    'yellow',
    'yellow_green',
    'green',
  ];

  it('covers all 60 (4 regions x 3 roles x 5 aspects) combinations cleanly', () => {
    let count = 0;
    for (const region of SIGNAL_SYSTEM_IDS) {
      for (const role of ROLES) {
        for (const aspect of ASPECTS) {
          count += 1;
          const desc = resolveSignalVisual({
            region,
            role,
            aspect,
            interlockingStage: 2,
          });
          expect(VALID_HOUSINGS.has(desc.housing), `${region}/${role}/${aspect} housing`).toBe(true);
          const lit = desc.lamps.filter((l) => l.state !== 'off');
          expect(lit.length, `${region}/${role}/${aspect} must light >= 1 lamp`).toBeGreaterThanOrEqual(1);
          expect(desc.officialCode.trim().length).toBeGreaterThan(0);
          expect(desc.aspectSummary.trim().length).toBeGreaterThan(0);
          expect(/^#[0-9A-Fa-f]{6}$/.test(desc.coneColor), `${region}/${role}/${aspect} coneColor ${desc.coneColor}`).toBe(true);
        }
      }
    }
    expect(count).toBe(60);
  });

  it('verifies authentic CN, JP, US, and EU signal characteristics', () => {
    // CN: shunting blue / lunar; home diverging double yellow
    const cnShuntStop = resolveSignalVisual({ region: 'CN', role: 'shunting', aspect: 'red' });
    expect(cnShuntStop.housing).toBe('dwarf_2_cn');
    expect(cnShuntStop.lamps.filter((l) => l.state === 'on').map((l) => l.lampColor)).toEqual(['blue']);
    const cnShuntGo = resolveSignalVisual({ region: 'CN', role: 'shunting', aspect: 'green' });
    expect(cnShuntGo.lamps.filter((l) => l.state === 'on').map((l) => l.lampColor)).toEqual(['lunar']);
    const cnHomeDiv = resolveSignalVisual({ region: 'CN', role: 'mainline_home', aspect: 'yellow_diverging' });
    expect(cnHomeDiv.housing).toBe('vertical_5');
    expect(cnHomeDiv.lamps.filter((l) => l.state === 'on').map((l) => l.lampColor)).toEqual(['yellow', 'yellow']);

    // JP: shunting position light horizontal (stop) vs 45° diagonal (proceed), violet only at stage >= 2
    const jpShuntStopS0 = resolveSignalVisual({ region: 'JP', role: 'shunting', aspect: 'red', interlockingStage: 0 });
    expect(jpShuntStopS0.housing).toBe('position_light_jp');
    const jpStopWhites = jpShuntStopS0.lamps.filter((l) => l.lampColor === 'lunar' && l.state === 'on');
    expect(jpStopWhites.length).toBe(2);
    expect(jpStopWhites[0].ny).toBeCloseTo(jpStopWhites[1].ny, 4);
    expect(jpShuntStopS0.lamps.find((l) => l.lampColor === 'violet')?.state).toBe('off');

    const jpShuntGoS2 = resolveSignalVisual({ region: 'JP', role: 'shunting', aspect: 'green', interlockingStage: 2 });
    const jpGoWhites = jpShuntGoS2.lamps.filter((l) => l.lampColor === 'lunar' && l.state === 'on');
    expect(jpGoWhites.length).toBe(2);
    expect(Math.abs(jpGoWhites[0].nx - jpGoWhites[1].nx)).toBeGreaterThan(0.2);
    expect(Math.abs(jpGoWhites[0].ny - jpGoWhites[1].ny)).toBeGreaterThan(0.2);
    expect(jpShuntGoS2.lamps.find((l) => l.lampColor === 'violet')?.state).toBe('on');
    expect(jpShuntGoS2.badgeLabel).toContain('入換信号機');

    // US: dual-head home Approach Medium (yellow/yellow), block yellow_green flashing yellow
    const usHomeYG = resolveSignalVisual({ region: 'US', role: 'mainline_home', aspect: 'yellow_green' });
    expect(usHomeYG.housing).toBe('dual_head_us');
    expect(usHomeYG.officialCode).toBe('Approach Medium');
    expect(usHomeYG.lamps.filter((l) => l.state === 'on').map((l) => l.lampColor)).toEqual(['yellow', 'yellow']);
    const usBlockYG = resolveSignalVisual({ region: 'US', role: 'mainline_block', aspect: 'yellow_green' });
    expect(usBlockYG.mastPlate).toBe('number_plate');
    expect(usBlockYG.lamps.some((l) => l.lampColor === 'yellow' && l.state === 'flashing')).toBe(true);

    // EU: DB Ks board flashing green (Ks 1), diverging Zs 3 routeIndicator, Sperrsignal dual red / diagonal Sh 1
    const euHomeYG = resolveSignalVisual({ region: 'EU', role: 'mainline_home', aspect: 'yellow_green' });
    expect(euHomeYG.housing).toBe('board_ks_eu');
    expect(euHomeYG.mastPlate).toBe('white_red_white');
    expect(euHomeYG.officialCode).toBe('Ks 1');
    expect(euHomeYG.lamps.some((l) => l.lampColor === 'green' && l.state === 'flashing')).toBe(true);
    const euHomeDiv = resolveSignalVisual({ region: 'EU', role: 'mainline_home', aspect: 'yellow_diverging' });
    expect(euHomeDiv.routeIndicator?.text).toBe('3');

    const euShuntStop = resolveSignalVisual({ region: 'EU', role: 'shunting', aspect: 'red' });
    expect(euShuntStop.housing).toBe('dwarf_sh_eu');
    expect(euShuntStop.officialCode).toBe('Hp 0');
    const euRedLit = euShuntStop.lamps.filter((l) => l.lampColor === 'red' && l.state === 'on');
    expect(euRedLit.length).toBe(2);
    expect(euRedLit[0].ny).toBeCloseTo(euRedLit[1].ny, 4);

    const euShuntGo = resolveSignalVisual({ region: 'EU', role: 'shunting', aspect: 'white' });
    expect(euShuntGo.officialCode).toBe('Sh 1');
    const euWhiteLit = euShuntGo.lamps.filter((l) => l.lampColor === 'lunar' && l.state === 'on');
    expect(euWhiteLit.length).toBe(2);
    expect(Math.abs(euWhiteLit[0].nx - euWhiteLit[1].nx)).toBeGreaterThan(0.2);
    expect(Math.abs(euWhiteLit[0].ny - euWhiteLit[1].ny)).toBeGreaterThan(0.2);
  });

  it('auto-classifies signal roles on Oakridge and JR Yokkaichi with zero hardcoding', () => {
    const countRoles = (map: ReturnType<typeof parseMapJson>) => {
      const counts: Record<SignalRole, number> = {
        mainline_home: 0,
        mainline_block: 0,
        shunting: 0,
      };
      for (const s of map.signals) {
        counts[resolveSignalRole(map, s)] += 1;
      }
      return counts;
    };

    const oak = parseMapJson(JSON.stringify(goldenData));
    const oakCounts = countRoles(oak);
    expect(oakCounts).toEqual({
      mainline_home: 4,
      mainline_block: 0,
      shunting: 7,
    });
    expect(resolveSignalRole(oak, oak.signals.find((s) => s.id === 'SIG_M_W_IN')!)).toBe('mainline_home');
    expect(resolveSignalRole(oak, oak.signals.find((s) => s.id === 'SIG_Y1_E_OUT')!)).toBe('shunting');

    const yk = parseMapJson(JSON.stringify(yokkaichiData));
    const ykCounts = countRoles(yk);
    expect(ykCounts.mainline_home + ykCounts.mainline_block + ykCounts.shunting).toBe(51);
    expect(ykCounts.mainline_home).toBeGreaterThan(0);
    expect(ykCounts.mainline_block).toBeGreaterThan(0);
    expect(ykCounts.shunting).toBeGreaterThan(0);
    expect(resolveSignalRole(yk, yk.signals.find((s) => s.id === 'SIG_13')!)).toBe('mainline_home');
    expect(resolveSignalRole(yk, yk.signals.find((s) => s.id === 'SIG_24')!)).toBe('mainline_block');
    expect(resolveSignalRole(yk, yk.signals.find((s) => s.id === 'SIG_17')!)).toBe('shunting');

    console.log(
      '[Phase 4.2b Signal Role Counts]',
      JSON.stringify({ oakridge: oakCounts, yokkaichi: ykCounts })
    );
  });
});
