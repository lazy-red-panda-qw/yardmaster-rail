import { describe, expect, it } from 'vitest';
import jr from '../../../public/maps/yokkaichi_jr_yard.json';
import {
  acceptContract, commandGrantExternalClearance, commandRerouteExternalTrain,
  createNewGame, exportSaveJson, parseMapJson, stepSimulation,
} from '../../core';
import { dispatchBoard, placeTrips, trainStatus } from '../dispatchBoard';

function scene() {
  const s = createNewGame(parseMapJson(JSON.stringify(jr)));
  for (const order of s.contracts.filter(c => c.status === 'available').slice(0, 2)) {
    expect(acceptContract(s, order.id).ok).toBe(true);
  }
  for (let i = 0; i < 828; i++) stepSimulation(s, .25);
  return s;
}

describe('dispatch desk', () => {
  it('keeps waiting trains out of the future strip and separates entry from platform arrival', () => {
    const state = scene();
    const before = exportSaveJson(state);
    const board = dispatchBoard(state, null);
    expect(board.present.map(s => s.trip.trainNumber)).toEqual(['貨4107', '貨4109']);
    expect(board.future.map(s => s.trip.scheduledEntrySec)).toEqual([210, 360, 720, 1080]);
    expect(board.nextPassenger?.trip.scheduledEntrySec).toBe(360);
    expect(board.nextPassenger?.trip.stopTimes[1].scheduledArrivalSec).toBe(427);
    expect(board.selected).toBe(board.present[0]);
    expect(dispatchBoard(state, board.future[1].trip.tripId).selected?.trip.trainNumber).toBe('特急南紀2');
    expect(exportSaveJson(state)).toEqual(before);
  });

  it('tracks the real blocker across a clearance and re-enables release only after clearance', () => {
    const s = scene();
    const [first, second] = s.externalTrains;
    expect(trainStatus(s, first).canGrant).toBe(true);
    expect(commandGrantExternalClearance(s, second.id).ok).toBe(true);
    stepSimulation(s, .25);
    const blocked = trainStatus(s, first);
    expect(blocked.canGrant).toBe(false);
    expect(blocked.block?.blockingConsistId).toBe(second.consistId);
    expect(second.consistId).toBeTruthy();
    for (let i = 0; i < 480 && !trainStatus(s, first).canGrant; i++) stepSimulation(s, .25);
    expect(trainStatus(s, first).block?.blockingConsistId).toBeUndefined();
    expect(commandGrantExternalClearance(s, first.id).ok).toBe(true);
    expect(trainStatus(s, first).canGrant).toBe(false);
  });

  it('preserves a selected trip through reassignment and falls back for a missing selection', () => {
    const s = scene();
    const second = s.externalTrains[1];
    const original = second.targetYardEdgeId;
    const deadEnd = s.map.edges.find(e => e.code === 'Y20')!;
    const denied = commandRerouteExternalTrain(s, second.id, { targetYardEdgeId: deadEnd.id });
    expect(denied.ok).toBe(false);
    expect(denied.reason).toContain('尽头线');
    expect(dispatchBoard(s, second.trip!.tripId).selected?.notice?.targetYardEdgeId).toBe(original);
    const edge = s.map.edges.find(e => e.code === 'Y15')!;
    expect(edge.id).not.toBe(original);
    expect(commandRerouteExternalTrain(s, second.id, { targetYardEdgeId: edge.id }).ok).toBe(true);
    const board = dispatchBoard(s, second.trip!.tripId);
    expect(board.selected?.notice?.targetYardEdgeId).toBe(edge.id);
    expect(dispatchBoard(s, 'missing').selected?.notice).toBe(s.externalTrains[0]);
  });

  it('packs close labels into different rows while their markers keep exact times', () => {
    const state = scene();
    const board = dispatchBoard(state, null);
    for (const width of [350, 750, 1200]) {
      const places = placeTrips(board.future, state.simTimeSec, width);
      for (const [i, p] of places.entries()) {
        expect(p.x).toBeCloseTo(width * (p.service.trip.scheduledEntrySec - state.simTimeSec) / 900);
        expect(p.left).toBeGreaterThanOrEqual(0);
        expect(p.left + p.size).toBeLessThanOrEqual(width);
        for (const other of places.slice(0, i).filter(o => o.lane === p.lane)) {
          expect(other.left + other.size).toBeLessThanOrEqual(p.left);
        }
      }
    }
  });
});
