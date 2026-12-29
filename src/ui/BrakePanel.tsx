import {
  AIR_HOLD_SEC, CUT_SEC, PIPE_KPA, type SimState, type Consist,
  isPowered, isRollingAway, setManualThrottle, setSecurement,
} from '../core';
import './brakes.css';

interface Props {
  state: SimState;
  train: Consist;
  refresh?: () => void;
  driving?: boolean;
}

export function BrakePanel({ state, train: c, refresh, driving }: Props) {
  const now = state.simTimeSec;
  const enabled = !c.derailed && !c.manualThrottle && Math.abs(c.speed) <= 0.001 && !c.pendingCut;
  const manual = c.manualThrottle !== undefined;
  const powered = isPowered(c);
  const chocked = c.securementState === 'chocked';
  const remaining = Math.max(0, (c.airUntilSec ?? 0) - now);
  const operate = (action: Parameters<typeof setSecurement>[2]) => {
    if (setSecurement(state, c, action)) refresh?.();
  };
  const throttle = (value?: number) => {
    if (setManualThrottle(c, value)) refresh?.();
  };
  const cut = c.pendingCut;
  const warning = isRollingAway(c);
  if (c.derailed) return null;
  return <div className={'ym-brake-panel' + (warning ? ' rolling' : '')}>
    <div className="ym-brake-line">
      {powered ? <span>{c.charging ? '试风' : '列车管'} {Math.floor(c.pipePressureKpa ?? PIPE_KPA)}/{PIPE_KPA} kPa</span>
        : <span>{warning ? '溜逸告警' : chocked ? '铁鞋防溜' : remaining ? '余风 ' + Math.ceil(remaining) + ' s' : '未防溜'}</span>}
      {cut ? <b>摘钩 {(Math.max(0, cut.finish - now)).toFixed(1)} s</b>
        : chocked && powered ? <b>铁鞋未撤</b> : c.charging ? <b>充风中</b> : null}
      {refresh && enabled && c.controlMode !== 'external_ai' && (chocked || !powered) &&
        <button type="button" className="ym-btn ym-btn-xs" onClick={() => operate(chocked ? 'remove' : 'chock')}>
          {chocked ? '撤铁鞋' : '打铁鞋'}
        </button>}
      {refresh && enabled && !powered && remaining > 0 &&
        <button type="button" className="ym-btn ym-btn-xs" onClick={() => operate('vent')}>排风松闸</button>}
    </div>
    {c.kick && <strong>{c.kick.phase === 'pushing' ? '已排风 · 推进' :
      c.kick.phase === 'braking' ? '铁鞋制动' : '惯性滑行'} · {c.kick.count} 节</strong>}
    {cut ? <progress max={CUT_SEC} value={CUT_SEC - cut.finish + now} /> :
      c.charging ? <progress max={PIPE_KPA} value={c.pipePressureKpa} /> :
        remaining > 0 && <progress max={AIR_HOLD_SEC} value={remaining} />}
    {driving && <>
      <div className="ym-brake-line">
        <button type="button" className="ym-btn ym-btn-xs" disabled={!!cut || !!c.kick} onClick={() => throttle(manual ? undefined : 0)}>
          {manual ? '恢复自动' : '手动驾驶'}
        </button>
        {manual && <>
          <input type="range" aria-label="牵引手柄" min="0" max="100" step="5" value={c.manualThrottle}
            disabled={!c.activeRoute || c.holdSignal || !!cut} onChange={(e) => throttle(Number(e.target.value))} />
          <span>{c.manualThrottle}%</span>
          <button type="button" className="ym-btn ym-btn-xs" onClick={() => throttle(0)}>制动</button>
        </>}
        {manual && chocked && c.charging && !c.charging.keepChocks &&
          <button type="button" disabled={!enabled} className="ym-btn ym-btn-xs" onClick={() => operate('retain')}>保留铁鞋</button>}
      </div>
      {manual && <small>{c.activeRoute ? '沿任务进路 · 限速 18 km/h' : '请选择移动或连挂任务'}</small>}
    </>}
    {c.dragWarning && <strong role="alert">{c.dragWarning === 'chocks' ? '铁鞋未撤' : '试风未完成'} · 强拖擦伤轮对</strong>}
  </div>;
}

export function RollawayAlert({ state, focus }: { state: SimState; focus: (id: string) => void }) {
  const rolling = state.consists.filter(isRollingAway);
  if (!rolling.length) return null;
  return <div className="ym-rollaway" role="alert">
    {rolling.map((c) => <button type="button" key={c.id} onClick={() => focus(c.id)}>
      溜逸告警 · {c.name}　{(Math.abs(c.speed) * 3.6).toFixed(1)} km/h　定位
    </button>)}
  </div>;
}
