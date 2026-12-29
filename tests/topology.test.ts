import { describe, expect, it } from 'vitest';
import goldenData from '../public/maps/industrial_branch_yard.json';
import {
  getLegalNextEdges,
  parseMapJson,
  resolveSwitchTraversal,
  validateMap,
} from '../src/core';

const goldenJson = JSON.stringify(goldenData);

describe('topology & golden map', () => {
  const map = parseMapJson(goldenJson);

  it('validates industrial_branch_yard.json with zero errors', () => {
    const res = validateMap(map);
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('forbids straight <-> diverging transitions through switch frog', () => {
    // SW_IND_ROOT has facing=E_HS1, straight=E_HS_CONN, diverging=E_IND_LEAD
    const fromConn = getLegalNextEdges(map, 'E_HS_CONN', 1);
    expect(fromConn.map((o) => o.edgeId)).toEqual(['E_HS1']);

    const fromIndLead = getLegalNextEdges(map, 'E_IND_LEAD', -1);
    expect(fromIndLead.map((o) => o.edgeId)).toEqual(['E_HS1']);

    const fromHS1 = getLegalNextEdges(map, 'E_HS1', -1);
    expect(fromHS1.map((o) => o.edgeId).sort()).toEqual(['E_HS_CONN', 'E_IND_LEAD']);
  });

  it('detects trailing split-switch violation when switch is aligned against entry', () => {
    const swNode = map.nodes.find((n) => n.id === 'SW_IND_ROOT')!;
    const bad = resolveSwitchTraversal(swNode, 'E_IND_LEAD', {
      nodeId: 'SW_IND_ROOT',
      position: 'straight',
      targetPosition: 'straight',
      bladePos: 0,
      moving: false,
      progress: 0,
      throwDurationSec: 2.5,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('split_switch');
    }
  });
});
