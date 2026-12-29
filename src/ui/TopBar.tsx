import { AudioPanel } from './AudioSettings';
import type { YardAudio } from '../audio/yardAudio';
import React, { useRef } from 'react';
import {
  InterlockingMode,
  SIGNAL_SYSTEM_IDS,
  SIGNAL_SYSTEM_PRESETS,
  SignalSystemId,
} from '../core';

export interface BuiltinMapOption {
  id: string;
  label: string;
  url: string;
}

interface TopBarProps {
  audio: YardAudio;
  loading: boolean;
  mapId: string;
  mapName: string;
  builtinMaps: BuiltinMapOption[];
  onSelectBuiltinMap: (mapId: string) => void;
  simTimeSec: number;
  paused: boolean;
  timeScale: number;
  funds: number;
  netIncome: number;
  onOpenLedger: () => void;
  interlockingMode: InterlockingMode;
  arsUnlocked: boolean;
  arsMainlineEnabled: boolean;
  arsShuntingEnabled: boolean;
  lockedRouteCount: number;
  routeModeActive: boolean;
  signalSystem: SignalSystemId;
  dispatchedCount: number;
  activeIncidentCount: number;
  devToolsOpen: boolean;
  onToggleDevTools: () => void;
  onTogglePause: () => void;
  onSetTimeScale: (scale: number) => void;
  onToggleRouteMode: () => void;
  onReleaseIdleRoutes: () => void;
  onToggleArsMainline: () => void;
  onToggleArsShunting: () => void;
  onOpenUpgrades: () => void;
  onSetSignalSystem: (sys: SignalSystemId) => void;
  onFitView: () => void;
  onAllSignalsRed: () => void;
  resetLabel: string;
  onResetYard: () => void;
  onImportMapFile: (file: File) => void;
  onExportSave: () => void;
  onImportSaveFile: (file: File) => void;
}

function formatClock(sec: number): string {
  const s = Math.floor(sec);
  const hh = Math.floor(s / 3600) % 24;
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(hh + 8).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export const TopBar: React.FC<TopBarProps> = ({
  loading, mapId, audio,
  mapName,
  builtinMaps,
  onSelectBuiltinMap,
  simTimeSec,
  paused,
  timeScale,
  funds,
  netIncome, onOpenLedger,
  interlockingMode,
  arsUnlocked,
  arsMainlineEnabled,
  arsShuntingEnabled,
  lockedRouteCount,
  routeModeActive,
  signalSystem,
  dispatchedCount,
  activeIncidentCount,
  devToolsOpen,
  onToggleDevTools,
  onTogglePause,
  onSetTimeScale,
  onToggleRouteMode,
  onReleaseIdleRoutes,
  onToggleArsMainline,
  onToggleArsShunting,
  onOpenUpgrades,
  onSetSignalSystem,
  onFitView,
  onAllSignalsRed,
  resetLabel, onResetYard,
  onImportMapFile,
  onExportSave,
  onImportSaveFile,
}) => {
  const mapInputRef = useRef<HTMLInputElement>(null);
  const saveInputRef = useRef<HTMLInputElement>(null);

  const stageLabel =
    interlockingMode === 'stage2_interlocking'
      ? '阶段 2 · 微机联锁'
      : interlockingMode === 'stage1_track_circuit'
        ? '阶段 1 · 占用锁闭'
        : '阶段 0 · 手动无联锁';
  const stageClass =
    interlockingMode === 'stage2_interlocking'
      ? 'ym-btn-blue-soft'
      : interlockingMode === 'stage1_track_circuit'
        ? 'ym-btn-green-soft'
        : 'ym-btn-danger-soft';

  return (
    <header className="ym-topbar">
      <div className="ym-brand">
        <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
          <rect width="30" height="30" rx="6" fill="var(--ym-amber)" />
          <path d="M9 4v22M15 4v22M5 9h14M5 15h12M5 21h14M15 17Q15 12 21 10Q25 8 25 4"
            fill="none" stroke="#242725" strokeWidth="2" />
        </svg>
        <div className="ym-brand-title">YARDMASTER</div>
      </div>

      <label className="ym-sys-select" title="切换内置车站地图（各自独立自动存档）">
        <select aria-label="地图"
          value={builtinMaps.some((m) => m.id === mapId) ? mapId : '__custom__'}
          onChange={(e) => {
            if (e.target.value !== '__custom__') {
              onSelectBuiltinMap(e.target.value);
            }
          }}
        >
          {builtinMaps.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
          {!builtinMaps.some((m) => m.id === mapId) && (
            <option value="__custom__">{mapName} (自定义)</option>
          )}
        </select>
      </label>
      <div className="ym-group ym-playback" inert={loading}>
        <span className="ym-clock ym-num">{formatClock(simTimeSec)}</span>
        <button
          className={`ym-btn ${paused ? 'ym-btn-amber' : ''}`}
          onClick={onTogglePause}
          title="暂停/继续仿真"
        >
          {paused ? '▶ 继续' : '⏸ 暂停'}
        </button>
        {[1, 2, 4].map((s) => (
          <button
            key={s}
            className={`ym-btn ym-btn-sm ${timeScale === s ? 'ym-btn-active' : ''}`}
            onClick={() => onSetTimeScale(s)}
          >
            {s}×
          </button>
        ))}
      </div>

      <div className="ym-group ym-control" inert={loading}>
        <button className="ym-stat ym-stat-funds ym-funds" onClick={onOpenLedger} title={'查看货主与账本 · 发车 ' + dispatchedCount + ' 列 · 净收益 ¥' + Math.round(netIncome).toLocaleString()}>
          <span><strong>¥{Math.round(funds).toLocaleString()}</strong></span>
        </button>
        <span title={stageLabel} className={`ym-btn ym-btn-sm ym-stage-pill ${stageClass}`}>
          {interlockingMode === 'stage2_interlocking' ? '联锁 2' : interlockingMode === 'stage1_track_circuit' ? '联锁 1' : '手动 0'}
        </span>
        {arsUnlocked && interlockingMode === 'stage2_interlocking' && (
          <>
            <button
              className={`ym-btn ym-btn-sm ${arsMainlineEnabled ? 'ym-btn-green-soft' : ''}`}
              onClick={onToggleArsMainline}
              title="CTC/ARS：自动为过路客货车及出站正线列车排通绿波"
            >
              正线自动{arsMainlineEnabled ? ' ✓' : ''}
            </button>
            <button
              className={`ym-btn ym-btn-sm ${arsShuntingEnabled ? 'ym-btn-green-soft' : ''}`}
              onClick={onToggleArsShunting}
              title="CTC/ARS：自动为调车机与进出站列车逐段排列进路"
            >
              调车自动{arsShuntingEnabled ? ' ✓' : ''}
            </button>
          </>
        )}
        {interlockingMode === 'stage2_interlocking' && (
          <button
            className={`ym-btn ym-btn-sm ${routeModeActive ? 'ym-btn-active' : 'ym-btn-blue-soft'}`}
            onClick={onToggleRouteMode}
            title="点击始端信号机 → 点击终端股道一键排列并锁闭进路"
          >
            {routeModeActive ? '取消排进路' : '排进路'}
          </button>
        )}
        {interlockingMode === 'stage2_interlocking' && lockedRouteCount > 0 && (
          <button
            className="ym-btn ym-btn-sm"
            onClick={onReleaseIdleRoutes}
            title="安全解锁未被任何车辆压占道岔的空闲锁闭进路"
          >
            解锁 {lockedRouteCount}
          </button>
        )}
        <button
          className="ym-btn ym-btn-sm ym-btn-amber"
          onClick={onOpenUpgrades}
        >
          设施升级
        </button>

        {activeIncidentCount > 0 && (
          <div className="ym-pill-alert">⚠ 事故 {activeIncidentCount}</div>
        )}
      </div>

      <div className="ym-group ym-station">
        <button className="ym-btn ym-btn-sm" disabled={loading} onClick={onFitView}>
          居中
        </button>
        <button
          className="ym-btn ym-btn-sm ym-btn-danger-soft"
          disabled={loading}
          onClick={onAllSignalsRed}
          title="将所有信号机紧急关闭为红灯"
        >
          全红
        </button>
        <button className="ym-btn ym-btn-sm" disabled={loading} popoverTarget="ym-settings" title="音频设置、信号制式、地图、存档和开发者调试台">系统 ▾</button>
        <div id="ym-settings" popover="auto" className="ym-settings"
          onClick={(e) => {
            if ((e.target as Element).closest('button')) e.currentTarget.hidePopover();
          }}>
          <label className="ym-sys-select" title="切换信号机外观制式预览（不修改地图与存档）">
            <span>制式</span>
            <select
              value={signalSystem}
              onChange={(e) => onSetSignalSystem(e.target.value as SignalSystemId)}
            >
              {SIGNAL_SYSTEM_IDS.map((id) => (
                <option key={id} value={id}>
                  {SIGNAL_SYSTEM_PRESETS[id].name}
                </option>
              ))}
            </select>
          </label>
          <button className="ym-btn ym-btn-sm" popoverTarget="ym-audio">音频设置</button>
          <button className="ym-btn ym-btn-sm" onClick={onResetYard}>
            {resetLabel}
          </button>
          <button
            className="ym-btn ym-btn-sm"
            onClick={() => mapInputRef.current?.click()}
          >
            导地图
          </button>
          <button className="ym-btn ym-btn-sm" onClick={onExportSave}>
            导出
          </button>
          <button
            className="ym-btn ym-btn-sm"
            onClick={() => saveInputRef.current?.click()}
          >
            导入
          </button>
          <button
            className={`ym-btn ym-btn-sm ${devToolsOpen ? 'ym-btn-amber' : ''}`}
            onClick={onToggleDevTools}
            title="开发者调试台 (快捷键 F9)"
          >
            DEV
          </button>
        </div>

        <AudioPanel audio={audio} />

        <input
          ref={mapInputRef}
          type="file"
          accept=".json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportMapFile(f);
            e.target.value = '';
          }}
        />
        <input
          ref={saveInputRef}
          type="file"
          accept=".json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportSaveFile(f);
            e.target.value = '';
          }}
        />
      </div>
    </header>
  );
};
