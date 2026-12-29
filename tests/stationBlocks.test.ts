import { describe, expect, it } from 'vitest';
import oak from '../public/maps/industrial_branch_yard.json';
import jr from '../public/maps/yokkaichi_jr_yard.json';
import {
  blockDestinations, blockSequence, createSimulationState, devRefreshContracts, evaluateBlockOrder, exportSaveJson,
  importSaveJson, parseMapJson, settleContractOnDeparture, validateHazmatFormation, type Vehicle,
} from '../src/core';

const create = (map: unknown = oak) => createSimulationState(parseMapJson(JSON.stringify(map)));

describe('downstream station blocks', () => {
  it.each([
    ['AABB', 'exact_order', 0.25], ['BBAA', 'grouped_any_order', 0.1],
    ['ABAB', 'scrambled', 0], ['BAAB', 'scrambled', 0],
  ] as const)('settles %s once, reading from either attached end', (letters, grade, rate) => {
    const s = create();
    const order = s.contracts.find((o) => o.flow === 'mixed_manifest')!;
    order.status = 'ready_for_pickup';
    const loco = s.consists[0].vehicles[0];
    const v = s.consists.find((c) => c.id === 'TRAIN_402')!.vehicles[0];
    const cars: Vehicle[] = [...letters].map((x, i) => ({ ...v, id: 'car' + i, contractId: order.id,
      destinationBlockId: x, sequenceIndex: x === 'A' ? 0 : 1 }));
    order.vehicleIds = cars.map((car) => car.id);
    const assessment = evaluateBlockOrder([loco, ...cars], 'CN');
    expect(assessment.grade).toBe(grade);
    expect(evaluateBlockOrder([...cars].reverse().concat(loco), 'CN')).toEqual(assessment);
    const expected = Math.round(order.baseReward * rate);
    const funds = s.funds;
    const payout = settleContractOnDeparture(s, order.id, undefined, assessment);
    expect(s.funds - funds).toBe(payout);
    expect(s.economy!.totals.blockOrderBonus).toBe(expected);
    expect(order.blockOrderBonus).toBe(expected);
    expect(order.status).toBe('completed');
    expect(settleContractOnDeparture(s, order.id, undefined, assessment)).toBe(0);
    expect(s.economy!.totals.blockOrderBonus).toBe(expected);
    expect(s.economy!.totals.reclassificationCost).toBe(0);
  });

  it('exempts only the first later-destination buffer and retains the independent hazmat gate', () => {
    const s = create();
    const loco = s.consists[0].vehicles[0];
    const car = (id: string, sequenceIndex: number, fuel = false): Vehicle => ({
      ...s.consists[1].vehicles[0], id, isLocomotive: false, kind: fuel ? 'tankcar' : 'boxcar',
      cargoType: fuel ? 'fuel' : 'general', cargoLoaded: true, destinationBlockId: 'group' + sequenceIndex, sequenceIndex,
    });
    const front = car('buffer', 1), tank = car('t1', 0, true), tail = car('tail', 1);
    const legal = [loco, front, tank, car('t2', 0, true), tail];
    expect(validateHazmatFormation(legal, 'CN').valid).toBe(true);
    expect(evaluateBlockOrder(legal, 'CN')).toMatchObject({ rate: 0.25, exemptVehicleId: 'buffer' });
    expect(evaluateBlockOrder([...legal, car('late', 0)], 'CN').grade).toBe('scrambled');
    expect(validateHazmatFormation([loco, tank, front], 'CN').valid).toBe(false);
    expect(evaluateBlockOrder([loco, tank, front], 'CN').rate).toBe(0);
    expect(validateHazmatFormation([loco, tank], 'JP').valid).toBe(true);
  });

  it('prices downstream rework only on strict premium orders and upgrades 4A saves', () => {
    const s = create(jr);
    for (const owner of s.economy!.shippers) { owner.tier = 3; owner.reputation = 96; }
    devRefreshContracts(s);
    const o = s.contracts.find((order) => order.flow === 'mixed_manifest')!;
    expect(o.strictBlockOrder).toBe(true);
    expect(blockDestinations(s.map, o.exitPortalNodeId)).toEqual(['富田', '桑名', '稲沢', '南松本']);
    const v = create().consists[1].vehicles[0];
    const formation = evaluateBlockOrder([0, 1, 0].map((i) => ({ ...v, ...blockSequence(s.map, o, i) })), 'JP');
    settleContractOnDeparture(s, o.id, undefined, formation);
    expect(s.economy!.totals.reclassificationCost).toBe(Math.round(o.baseReward * 0.05));
    expect(s.economy!.shippers.find((p) => p.id === o.shipperIds![0])!.reputation).toBe(93);
    const old = JSON.parse(exportSaveJson(create()));
    delete old.skates;
    delete old.economy.totals.reclassificationCost;
    for (const c of old.consists) for (const car of c.vehicles) {
      delete car.destinationBlockId;
      delete car.sequenceIndex;
    }
    const upgraded = importSaveJson(JSON.stringify(old));
    expect(upgraded.consists[1].vehicles[0].destinationBlockId).toBeTruthy();
    expect(upgraded.economy!.totals.reclassificationCost).toBe(0);
  });
});
