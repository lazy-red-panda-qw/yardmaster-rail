import { getRailNetwork } from '../../src/core/railTopology';
import { mapForVehicleRules, NEW_GAME_VEHICLE_RULES } from '../../src/core/rollingStock';
import { validateMap } from '../../src/core/topology';
import type { SignalDef, YardMapData } from '../../src/core/types';
import { YOKKAICHI_44, YOKKAICHI_51 } from '../../src/core/yokkaichi';

// One decision per line and travel direction. Preserve the original signal
// IDs, including gaps, so the existing device inspector and logs stay useful.
const pairs = [
  ['M2-1',  1, 'SIG_24', 'SIG_1',  '自动闭塞'],
  ['M2-2', -1, 'SIG_25', 'SIG_4',  '自动闭塞'],
  ['M6-1',  1, 'SIG_5',  'SIG_30', '上行接车'],
  ['M6-2', -1, 'SIG_8',  'SIG_31', '反向出发'],
  ['M6-2',  1, 'SIG_7',  'SIG_32', '上行出发'],
  ['M6-3', -1, 'SIG_10', 'SIG_33', '反向接车'],
  ['M10-2',-1, 'SIG_19', 'SIG_42', '进站'],
] as const;

export function buildSignals44(source: YardMapData): YardMapData {
  if (source.id !== YOKKAICHI_51 || source.signals.length !== 51) {
    throw new Error('四日市信号配置需要 51 架原图');
  }
  const base = mapForVehicleRules(source, NEW_GAME_VEHICLE_RULES);
  const network = getRailNetwork(base);
  const signals = new Map(base.signals.map(f => [f.id, { ...f }]));
  function mast(id: string, track: string, direction: 1 | -1): SignalDef {
    const f = signals.get(id);
    if (!f || f.kind !== 'main' || f.direction !== direction ||
        base.edges.find(e => e.id === f.edgeId)?.code !== track) {
      throw new Error('四日市信号与原图不符 ' + id + ' / ' + track);
    }
    return f;
  }
  for (const [line, dir, keep, drop, label] of pairs) {
    const f = mast(keep, line, dir);
    mast(drop, line, dir);
    signals.delete(drop);
    f.role = line.startsWith('M2-') ? 'mainline_block' : 'mainline_home';
    f.name = line + ' ' + label;
    if (line === 'M6-2') f.requestThroughExit = true;
  }
  for (const f of [mast('SIG_6', 'M6-1', -1), mast('SIG_9', 'M6-3', 1)]) {
    const berth = network.berths.get(f.edgeId);
    if (!berth) throw new Error('四日市缺少停车界限 ' + f.id);
    f.s = f.direction > 0 ? berth.sMax : berth.sMin;
    f.sideOverride = 'right';
    f.role = 'mainline_home';
    f.name = f.direction > 0 ? 'M6-3 上行出口' : 'M6-1 反向出口';
  }
  const bookmarks = [
    { id:'north', label:'名古屋口', center:{x:450,y:-7}, zoom:11 },
    { id:'platform', label:'M6 站台', center:{x:-55,y:6}, zoom:5.2 },
    { id:'outer', label:'SW9', center:{x:140,y:-15}, zoom:8 },
    { id:'south', label:'龟山口', center:{x:-822,y:-29}, zoom:5 },
  ];
  const map = {
    ...base, id: YOKKAICHI_44, name: 'JR 四日市站 · 44 架',
    cameraBookmarks: [...bookmarks, ...(base.cameraBookmarks ?? [])],
    description: 'JR 关西本线客货混跑与临港作业。M2 自动闭塞，M6 双向接发，M10 进站防护。',
    signals: [...signals.values()] };
  const result = validateMap(map);
  if (!result.valid || map.signals.length !== 44) {
    throw new Error('四日市 44 架图校验失败 ' + result.errors.join(' / '));
  }
  return map;
}
