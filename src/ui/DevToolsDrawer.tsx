import { BrakePanel } from './BrakePanel';
import React, { useState } from 'react';
import {
  InterlockingMode, SignalSystemId, SimState, VehicleKind, isDeadEndTrack, getPoolOverview,
  dispatchReason, resolvePortalConnection,
} from '../core';

const poolNames: Record<string, string> = {
  receiving: '货运到发', through: '正线越行', industrial_spot: '厂矿装卸',
  passenger_platform: '旅客站台', classification: '编组存车', headshunt: '牵出折返',
};

interface DevToolsDrawerProps {
  state: SimState;
  selectedConsistId: string | null;
  rewindCount: number;
  hasQuickSave: boolean;
  showBlockOverlay: boolean;
  signalRegionOverride: SignalSystemId | null;
  onSetSignalRegionOverride: (region: SignalSystemId | null) => void;
  onToggleBlockOverlay: () => void;
  onClose: () => void;
  onAddFunds: (amount: number) => void;
  onUnlockAllTech: () => void;
  onSetStage: (mode: InterlockingMode) => void;
  onSetTimeScale: (scale: number) => void;
  onCompleteAllLoading: () => void;
  onRefreshContracts: () => void;
  onSpawnConsist: (edgeId: string, kind: VehicleKind, count: number) => void;
  onSpawnTestThrough: (isPassenger: boolean) => void;
  onDeleteSelectedConsist: () => void;
  onRewind15s: () => void;
  onQuickSave: () => void;
  onQuickLoad: () => void;
  onOpenProvingGround: () => void;
  onBrakeChange: () => void;
  onRollawayTest: () => void;
  onRunDerailerTest: () => void;
}

const KIND_OPTIONS: Array<{ value: VehicleKind; label: string }> = [
  { value: 'shunter', label: '调车机车' },
  { value: 'mainline_loco', label: '干线机车' },
  { value: 'gondola', label: '敞车(煤)' },
  { value: 'boxcar', label: '棚车(百货)' },
  { value: 'tankcar', label: '油罐车' },
  { value: 'flatcar', label: '集装箱平车' },
  { value: 'passenger_coach', label: '客车' },
];

export const DevToolsDrawer: React.FC<DevToolsDrawerProps> = ({
  state,
  selectedConsistId,
  rewindCount,
  hasQuickSave,
  showBlockOverlay,
  signalRegionOverride,
  onSetSignalRegionOverride,
  onToggleBlockOverlay,
  onClose,
  onAddFunds,
  onUnlockAllTech,
  onSetStage,
  onSetTimeScale,
  onCompleteAllLoading,
  onRefreshContracts,
  onSpawnConsist,
  onSpawnTestThrough,
  onDeleteSelectedConsist,
  onRewind15s,
  onQuickSave,
  onQuickLoad,
  onOpenProvingGround,
  onRunDerailerTest, onRollawayTest, onBrakeChange,
}) => {
  const edges = state.map.edges.filter(
    (e) => e.trackType !== 'lead' || isDeadEndTrack(state.map, e.id)
  );
  const [spawnEdgeId, setSpawnEdgeId] = useState<string>(edges[0]?.id ?? '');
  const [spawnKind, setSpawnKind] = useState<VehicleKind>('gondola');
  const [spawnCount, setSpawnCount] = useState<number>(2);
  const selectedCut = state.consists.find((c) => c.id === selectedConsistId && c.securementState);
  const pools = getPoolOverview(state);
  const waiting = state.consists.filter((c) => c.pbs?.reason && !c.dispatched);

  const safeEdgeId = edges.some((e) => e.id === spawnEdgeId)
    ? spawnEdgeId
    : edges[0]?.id ?? '';

  return (
    <div className="ym-dev-drawer">
      <div className="ym-dev-head">
        <strong>开发者调试台 (F9)</strong>
        <button type="button" className="ym-btn ym-btn-xs" onClick={onClose}>
          关闭 ×
        </button>
      </div>

      <div className="ym-dev-group">
        <div className="ym-dev-title">工务试验</div>
        {selectedCut && <BrakePanel state={state} train={selectedCut} refresh={onBrakeChange} />}
        {state.map.id === 'trackwork_proving_ground' ? (
          <>
            <div className="ym-ars-hint">左键循环扳岔。选中试验机后用「移动」点选本组出口。T18 可在手动阶段测试脱轨器。</div>
            <button className="ym-btn ym-btn-xs ym-btn-amber" type="button"
              disabled={state.interlockingMode !== 'stage0_manual' || state.derailers.DR?.position !== 'engaged'}
              onClick={onRunDerailerTest}>T18 · 脱轨器冒进试验</button>
            <button type="button" className="ym-btn ym-btn-xs ym-btn-amber"
              disabled={state.derailers.DR?.position !== 'engaged'}
              onClick={onRollawayTest}>T18 · 5‰ 余风溜逸试验</button>
          </>
        ) : (
          <button className="ym-btn ym-btn-xs ym-btn-amber" type="button"
            onClick={onOpenProvingGround}>进入工务标准样板靶场</button>
        )}
      </div>

      <div className="ym-dev-group ym-dispatch">
        <div className="ym-dev-title">CTC 驻留池 · PBS 预约 {state.dispatch?.reservations.length ?? 0}</div>
        <div className="ym-pool-table">
          <strong>驻留区</strong><strong>空闲 / 总数</strong><strong>意图</strong>
          {pools.map((p) => (
            <React.Fragment key={p.id}>
              <span>{poolNames[p.id] ?? resolvePortalConnection(state.map, p.id.slice(7))?.label ?? p.id}</span>
              <span className={!p.free ? 'ym-pool-full' : ''}>{p.free} / {p.total}</span>
              <span>{p.incoming}</span>
            </React.Fragment>
          ))}
        </div>
        <div className="ym-dev-title">等待 {waiting.length} · 持续等待环 {state.activeDeadlocks?.length ?? 0}</div>
        {waiting.map((c) => <div key={c.id} className="ym-ars-hint">
          {c.name} · {dispatchReason(c.pbs!.reason!)}
          <div>{c.pbs!.reason}</div>
          {c.pbs!.waits?.map((w) => <div key={w.holder + '/' + w.resource}>
            → {state.consists.find((x) => x.id === w.holder)?.name ?? w.holder} · {w.resource}
          </div>)}
        </div>)}
        {state.activeDeadlocks?.map((cycle) => <div className="ym-ars-hint" key={cycle.id}>
          {cycle.summary} · {cycle.durationSec.toFixed(1)} 秒
        </div>)}
      </div>

      {/* 1. Economy & Tech */}
      <div className="ym-dev-group">
        <div className="ym-dev-title">经济与科技直通</div>
        <div className="ym-dev-row">
          <button type="button" className="ym-btn ym-btn-xs ym-btn-amber" onClick={() => onAddFunds(100000)}>
            +¥100,000
          </button>
          <button type="button" className="ym-btn ym-btn-xs ym-btn-primary" onClick={onUnlockAllTech}>
            一键全解锁科技
          </button>
        </div>
        <div className="ym-dev-row">
          {([
            ['stage0_manual', '阶段 0'],
            ['stage1_track_circuit', '阶段 1'],
            ['stage2_interlocking', '阶段 2'],
          ] as const).map(([mode, lbl]) => (
            <button
              key={mode}
              type="button"
              className={`ym-btn ym-btn-xs ${state.interlockingMode === mode ? 'ym-btn-active' : ''}`}
              onClick={() => onSetStage(mode)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* 2. Time & Platforms */}
      <div className="ym-dev-group">
        <div className="ym-dev-title">时间与站台加速</div>
        <div className="ym-dev-row">
          {[1, 2, 4, 8, 16].map((s) => (
            <button
              key={s}
              type="button"
              className={`ym-btn ym-btn-xs ${state.timeScale === s ? 'ym-btn-active' : ''}`}
              onClick={() => onSetTimeScale(s)}
            >
              {s}×
            </button>
          ))}
        </div>
        <div className="ym-dev-row">
          <button type="button" className="ym-btn ym-btn-xs" onClick={onCompleteAllLoading}>
            瞬间完成全站装卸
          </button>
          <button type="button" className="ym-btn ym-btn-xs" onClick={onRefreshContracts}>
            刷新货单池
          </button>
        </div>
      </div>

      {/* 3. Spawn & Clear */}
      <div className="ym-dev-group">
        <div className="ym-dev-title">任意刷车与清场</div>
        <div className="ym-dev-row">
          <select
            className="ym-select ym-select-xs"
            style={{ flex: 1 }}
            value={safeEdgeId}
            onChange={(e) => setSpawnEdgeId(e.target.value)}
          >
            {edges.map((e) => (
              <option key={e.id} value={e.id}>
                [{e.code}] {e.name}
              </option>
            ))}
          </select>
        </div>
        <div className="ym-dev-row">
          <select
            className="ym-select ym-select-xs"
            style={{ flex: 1 }}
            value={spawnKind}
            onChange={(e) => setSpawnKind(e.target.value as VehicleKind)}
          >
            {KIND_OPTIONS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
          <input
            type="number"
            className="ym-input ym-select-xs"
            style={{ width: 48 }}
            min={1}
            max={12}
            value={spawnCount}
            onChange={(e) => setSpawnCount(Math.max(1, Math.min(12, Number(e.target.value) || 1)))}
          />
          <button
            type="button"
            className="ym-btn ym-btn-xs ym-btn-primary"
            disabled={!safeEdgeId}
            onClick={() => onSpawnConsist(safeEdgeId, spawnKind, spawnCount)}
          >
            生成
          </button>
        </div>
        <div className="ym-dev-row">
          <button
            type="button"
            className="ym-btn ym-btn-xs"
            style={{ flex: 1 }}
            onClick={() => onSpawnTestThrough(false)}
          >
            派发过路货列
          </button>
          <button
            type="button"
            className="ym-btn ym-btn-xs"
            style={{ flex: 1 }}
            onClick={() => onSpawnTestThrough(true)}
          >
            派发客运直通
          </button>
        </div>
        <button
          type="button"
          className="ym-btn ym-btn-xs ym-btn-danger-soft"
          style={{ width: '100%' }}
          disabled={!selectedConsistId}
          onClick={onDeleteSelectedConsist}
        >
          删除当前选中车组
        </button>
      </div>

      {/* 4. Visualization Diagnostics */}
      <div className="ym-dev-group">
        <div className="ym-dev-title">可视化诊断</div>
        <div className="ym-dev-row">
          <button
            type="button"
            className={`ym-btn ym-btn-xs ${showBlockOverlay ? 'ym-btn-active' : ''}`}
            style={{ width: '100%' }}
            onClick={onToggleBlockOverlay}
          >
            {showBlockOverlay ? '✓ 显示闭塞/区段边界' : '显示闭塞/区段边界'}
          </button>
        </div>
        <div className="ym-dev-title" style={{ marginTop: 6 }}>信号制式预览（仅渲染）</div>
        <div className="ym-dev-row">
          {([
            [null, '默认'],
            ['CN', 'CN'],
            ['JP', 'JP'],
            ['US', 'US'],
            ['EU', 'EU'],
          ] as const).map(([val, lbl]) => (
            <button
              key={lbl}
              type="button"
              className={`ym-btn ym-btn-xs ${signalRegionOverride === val ? 'ym-btn-active' : ''}`}
              onClick={() => onSetSignalRegionOverride(val)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* 5. Time Machine */}
      <div className="ym-dev-group">
        <div className="ym-dev-title">时间机器（可回退 {rewindCount}/10 次）</div>
        <div className="ym-dev-row">
          <button
            type="button"
            className="ym-btn ym-btn-xs ym-btn-amber"
            disabled={rewindCount === 0}
            onClick={onRewind15s}
          >
            ⏪ 回退 15s
          </button>
          <button type="button" className="ym-btn ym-btn-xs" onClick={onQuickSave}>
            F5 快存
          </button>
          <button
            type="button"
            className="ym-btn ym-btn-xs"
            disabled={!hasQuickSave}
            onClick={onQuickLoad}
          >
            F8 快读
          </button>
        </div>
      </div>
    </div>
  );
};
