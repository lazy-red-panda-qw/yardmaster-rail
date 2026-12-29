import {
  clockfaceTrip, createNewGame, scheduleExternalTrain, setInterlockedRoute, stepSimulation,
  type YardMapData,
} from '../core';
import { YOKKAICHI_44 } from '../core/yokkaichi';

export type TrialCase = 'manual' | 'reverse' | 'blocked';

// These starting positions are reproducible runs of the actual timetable.
// They are only used for dedicated, independently saved rehearsal sessions.
export function startTrial(map: YardMapData, scenario: TrialCase) {
  if (map.id !== YOKKAICHI_44) throw new Error('信号演练需要 44 架试验图');
  const state = createNewGame(map);
  const advance = (seconds: number) => {
    for (let i = 0; i < seconds * 4; i++) stepSimulation(state, .25);
  };
  if (scenario === 'blocked') {
    const trip = clockfaceTrip(state, 1, 0);
    const n = scheduleExternalTrain(state, {
      kind:'through_pass', label:'直通演练', isPassenger:true, delaySec:0,
      entryPortalNodeId:trip.entryPortalNodeId, exitPortalNodeId:trip.exitPortalNodeId,
      requireManualClearance:false,
    });
    advance(19);
    const exit = map.edges.find(e => e.code === 'M12')!;
    const lock = setInterlockedRoute(state, 'SIG_19', exit.id);
    if (!lock.ok) throw new Error(lock.reason);
    advance(66);
    const train = state.consists.find(t => t.id === n.consistId);
    if (train?.pbs?.guardId !== 'SIG_9' || Math.abs(train.speed) > .05) {
      throw new Error('直通车未能停在上行出口前');
    }
  } else {
    state.arsMainlineEnabled = scenario !== 'manual';
    const trip = clockfaceTrip(state, 2, 1);
    trip.stopTimes[1].preferredPlatformEdgeId = map.edges.find(e => e.code === 'M6-2')!.id;
    const n = scheduleExternalTrain(state, {kind:'through_pass', label:trip.trainNumber, trip});
    advance(scenario === 'manual' ? 20 : 63);
    const train = state.consists.find(t => t.id === n.consistId);
    if (!train || (scenario === 'manual' && train.aiState !== 'waiting_signal')) {
      throw new Error('反向接车演练未到达起始位置');
    }
  }
  if (state.incidents.length) throw new Error('演练初始运行有事故');
  state.paused = true;
  return state;
}
