import { useEffect, useMemo, useState } from 'react';
import {
  type Consist, type SimState, type KickOverlay, kickBerth, kickCars, kickPreview, planKick, requestKick,
  releaseKick, isPowered, setTargetSkate, getEdgeCode,
} from '../core';
import './kick.css';

export interface KickPoint { edgeId: string; s: number; targetId?: string }
export interface KickHooks {
  onForecast: (v: KickOverlay | null) => void;
  kickHover: KickPoint | null;
}
interface Props extends KickHooks {
  state: SimState;
  train: Consist;
  picked: KickPoint | null;
  picking: boolean;
  pick: () => void;
  clear: () => void;
  refresh: () => void;
}

export function KickPanel({ state, train, picked, picking, pick, clear, refresh, onForecast, kickHover }: Props) {
  const [count, setCount] = useState(1);
  const [slot, setSlot] = useState('');
  const [meter, setMeter] = useState('');
  const [msg, setMsg] = useState('');
  const candidates = state.map.edges.filter((e) => kickBerth(state.map, e.id));
  const target = picking && kickHover ? kickHover : picked;
  const edgeId = target?.edgeId ?? (slot || candidates.find((e) => e.trackType === 'yard')?.id || '');
  const occupants = state.consists.filter((c) => c.id !== train.id && !c.dispatched && c.chain.some((v) => v.edgeId === edgeId));
  const stationary = occupants.find((v) => !isPowered(v) && !v.derailed);
  const targetId = target?.targetId ?? stationary?.id;
  const targetS = target?.s ?? (meter === '' ? undefined : Number(meter));
  const options = { edgeId, count, targetId, targetS };
  const cars = kickCars(train, train.kick?.count ?? count);
  const armed = train.kick;
  const skate = state.skates?.[edgeId];
  const carIds = train.vehicles.map((v) => v.id + Number(v.cargoLoaded)).join('/');
  const layout = occupants.map((c) => c.id + '/' + c.headS.toFixed(1)).join(',');
  const plan = useMemo(() => {
    if (armed || !edgeId || !cars) return;
    return planKick(state, train, options);
  }, [state, train, carIds, train.headS, train.charging, train.activeRoute, train.holdSignal, armed,
    count, edgeId, targetId, targetS, skate, layout]);
  const preview = armed ? kickPreview(state, train) : typeof plan === 'string' ? null : plan;
  useEffect(() => {
    onForecast(preview ?? null);
    return () => onForecast(null);
  }, [onForecast, preview]);
  const result = preview?.forecast;
  const operation = (manual: boolean) => {
    const action = requestKick(state, train.id, { ...options, manual });
    if (action.ok) setCount(1);
    setMsg(action.reason);
    refresh();
  };
  const choose = (value: string) => {
    clear();
    setSlot(value);
    setMeter('');
    setMsg('');
  };

  return <div className="ym-form ym-kick">
    {!armed && <>
      {!cars && <small>可先预置铁鞋。溜放时请让货车端朝向目标股道。</small>}
      <label>尾部节数
        <input className="ym-select" type="number" min={1} max={Math.max(1, train.vehicles.length - 1)} disabled={train.vehicles.length < 2}
          value={count} onChange={(e) => setCount(Math.max(1, Math.min(train.vehicles.length - 1, Number(e.target.value))))} />
      </label>
      <div className="ym-kick-row">
        <select aria-label="溜放目标股道" className="ym-select" value={edgeId} onChange={(e) => choose(e.target.value)}>
          {candidates.map((edge) => <option key={edge.id} value={edge.id}>{edge.code} · {edge.name}</option>)}
        </select>
        <button className="ym-btn ym-btn-sm" onClick={pick}>{picking ? '取消' : '点选'}</button>
      </div>
      {targetId ? <small>连挂 · {stationary?.name ?? '目标已移动'}</small> :
        <div className="ym-kick-row">
          <input aria-label="目标里程" className="ym-select" type="number" step="0.1" placeholder="停点 m · 自动"
            value={target ? target.s.toFixed(1) : meter} onChange={(e) => {
              if (target) { setSlot(edgeId); clear(); }
              setMeter(e.target.value);
            }} />
          <button className="ym-btn ym-btn-sm" disabled={skate == null && targetS == null}
            onClick={() => {
              const ok = setTargetSkate(state, edgeId, skate == null ? targetS : undefined);
              setMsg(ok ? '' : '铁鞋位必须在有效区内，股道须空闲且未锁闭');
              refresh();
            }}>{skate == null ? '此处置鞋' : '撤鞋 ' + skate.toFixed(1) + 'm'}</button>
        </div>}
      {typeof plan === 'string' && <small>{plan}</small>}
    </>}
    {result && preview && <div className="ym-trajectory">
      {armed?.manual ? '当前' : '提钩'} {(armed?.manual ? Math.abs(train.speed) : preview.motion.launchMps).toFixed(2)} m/s
      <br/>{result.impactMps != null ? '预计碰钩' : '预计停点'} · {getEdgeCode(state.map, result.edgeId)} {result.s.toFixed(1)} m
      {result.impactMps != null && <b className={result.impactMps <= 1.4 ? 'safe' : 'rough'}>　{result.impactMps.toFixed(2)} m/s</b>}
      {result.mergedStopS != null && <div>合并后前端 · {result.mergedStopS.toFixed(1)} m</div>}
      {!result.reached && <div>预计停点不在安全范围</div>}
    </div>}
    {!armed && <div className="ym-kick-row">
      <button className="ym-btn ym-btn-primary" disabled={!preview} onClick={() => operation(false)}>自动溜放</button>
      <button className="ym-btn" disabled={!preview} onClick={() => operation(true)}>手动排风</button>
    </div>}
    {armed?.manual && <button className="ym-btn ym-btn-primary" disabled={Math.abs(train.speed) < 0.05}
      onClick={() => { setMsg(releaseKick(state, train.id).reason); refresh(); }}>动态提钩溜放</button>}
    {msg && <small role="status">{msg}</small>}
  </div>;
}
