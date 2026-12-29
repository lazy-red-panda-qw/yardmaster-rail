import { KickPanel, type KickHooks, type KickPoint } from './KickPanel';
import { BrakePanel } from './BrakePanel';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Consist,
  SimState,
  Vehicle,
  consistHasLocomotive,
  evaluateConsistGeometry,
  getCompiledEdges,
  getConsistContractBadges,
  getConsistTelemetry,
  getEdgeCode,
  getEffectiveShunterZoneLabel,
  getFleetCap,
  getRetireEligibility,
  getShunterDisplayCode,
  getSuggestedZonePresets,
  isDeadEndTrack, type TrackEdge, type YardMapData,
  isPassengerPlatform,
  spottingPlan,
} from '../core';
import {
  IconChevronLeft,
  IconChevronRight,
  IconClear,
  IconFollow,
  IconHold,
  IconLocate,
  IconRoute,
  IconStop,
} from './Icons';

export type ShuntingTab = 'move' | 'couple' | 'uncouple' | 'dispatch' | 'kick';

export function selectableDestination(map: YardMapData, edge: TrackEdge) {
  return !isPassengerPlatform(edge) && (edge.trackType !== 'lead' || isDeadEndTrack(map, edge.id));
}

export type PickMode =
  | { active: false }
  | {
      active: true;
      intent: 'move' | 'push_uncouple' | 'couple' | 'kick';
      preferredEnd?: 'auto' | 'west' | 'east';
    };

interface ShunterPanelProps extends KickHooks {
  state: SimState;
  collapsed: boolean;
  onToggleCollapse: () => void;
  selectedConsistId: string | null;
  followedConsistId: string | null;
  tab: ShuntingTab;
  setTab: (tab: ShuntingTab) => void;
  targetEdgeId: string;
  setTargetEdgeId: (id: string) => void;
  pickMode: PickMode;
  pickedTarget: KickPoint | null;
  onSelectConsist: (id: string) => void;
  onFocusConsist: (id: string) => void;
  onToggleFollowConsist: (id: string) => void;
  onSetConsistRoute: (id: string) => void;
  onToggleHoldSignal: (id: string) => void;
  onOpenShop: () => void;
  onRetireShunter: (consistId: string) => void;
  onSetZoneLabel: (consistId: string, zoneLabel: string) => void;
  onClearPickedTarget: () => void;
  onStartPick: (
    intent: 'move' | 'push_uncouple' | 'couple' | 'kick',
    preferredEnd?: 'auto' | 'west' | 'east'
  ) => void;
  onCancelPick: () => void;
  onDispatchMove: (consistId: string, edgeId: string, s?: number) => void;
  onDispatchCouple: (
    consistId: string,
    targetConsistId: string,
    preferredEnd?: 'auto' | 'west' | 'east'
  ) => void;
  onDispatchPushUncouple: (
    consistId: string,
    edgeId: string,
    s: number | undefined,
    uncoupleCount: number,
    splitAfterIndex?: number
  ) => void;
  onBrakeChange: () => void;
  onUncoupleInPlace: (consistId: string, splitAfterIndex: number, airOnly?: boolean) => void;
  onDispatchPortal: (consistId: string, portalNodeId: string) => void;
  onCancelTasks: (consistId: string) => void;
  onEmergencyStop: (consistId: string) => void;
}

export const AI_STATE_LABELS: Record<Consist['aiState'], string> = {
  idle: '待命',
  moving: '运行',
  reversing: '折返',
  waiting_signal: '等信号',
  waiting_switch: '等道岔',
  waiting_obstacle: '受阻',
  coupling: '连挂',
  derailed: '脱轨',
  dispatched: '已发车',
};

function computeDefaultSplitAfterIndex(vehicles: Vehicle[]): number {
  const n = vehicles.length;
  if (n < 2) return 0;
  const locoIdx = vehicles.findIndex((v) => v.isLocomotive);
  if (locoIdx === 0) return 0;
  if (locoIdx === n - 1) return n - 2;
  if (locoIdx > 0) return Math.min(n - 2, locoIdx);
  return 0;
}

function getRowAlertLevel(c: Consist): 'none' | 'warn' | 'danger' {
  if (c.derailed) return 'danger';
  if (c.aiState === 'waiting_signal' || c.aiState === 'waiting_obstacle') {
    return 'danger';
  }
  if (
    c.aiState === 'waiting_switch' ||
    Boolean(c.holdSignal) ||
    Boolean(c.arsBlockReason)
  ) {
    return 'warn';
  }
  return 'none';
}

export const ShunterPanel: React.FC<ShunterPanelProps> = ({
  state,
  collapsed,
  onToggleCollapse,
  selectedConsistId,
  followedConsistId,
  tab, setTab, targetEdgeId, setTargetEdgeId,
  pickMode,
  pickedTarget, kickHover, onForecast,
  onSelectConsist,
  onFocusConsist,
  onToggleFollowConsist,
  onSetConsistRoute,
  onToggleHoldSignal,
  onOpenShop,
  onRetireShunter,
  onSetZoneLabel,
  onClearPickedTarget,
  onStartPick,
  onCancelPick,
  onDispatchMove,
  onDispatchCouple,
  onDispatchPushUncouple,
  onUncoupleInPlace, onBrakeChange,
  onDispatchPortal,
  onCancelTasks,
  onEmergencyStop,
}) => {
  const [targetCoupleId, setTargetCoupleId] = useState<string>('');
  const [preferredEnd, setPreferredEnd] = useState<'auto' | 'west' | 'east'>('auto');
  const [splitAfterIndex, setSplitAfterIndex] = useState<number>(0);
  const [portalNodeId, setPortalNodeId] = useState<string>('');
  const [editingZone, setEditingZone] = useState(false);
  const [zoneDraft, setZoneDraft] = useState('');
  const [confirmRetireId, setConfirmRetireId] = useState<string | null>(null);

  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const compiled = useMemo(() => getCompiledEdges(state.map), [state.map]);

  const locoConsists = state.consists.filter(
    (c) =>
      !c.dispatched &&
      c.controlMode !== 'external_ai' &&
      consistHasLocomotive(c)
  );
  const fleetCap = getFleetCap(state.map);
  const zonePresets = getSuggestedZonePresets(state.map);
  const selected =
    locoConsists.find((c) => c.id === selectedConsistId) ??
    locoConsists[0] ??
    null;

  useEffect(() => {
    if (!selected) return;
    setSplitAfterIndex(computeDefaultSplitAfterIndex(selected.vehicles));
  }, [selected?.id, selected?.vehicles, selected?.vehicles.length]);

  // Reset inline zone editor / retire confirmation when switching selected shunter
  useEffect(() => {
    setEditingZone(false);
    setConfirmRetireId(null);
  }, [state, selected?.id]);

  // Bidirectional sync: keep canvas-selected shunter scrolled into view in roster
  useEffect(() => {
    if (!selectedConsistId || collapsed) return;
    const el = rowRefs.current[selectedConsistId];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedConsistId, collapsed]);

  // Smart target sorting: unpowered freight cuts ALWAYS first; locomotives last with [机车] tag
  const coupleTargets = state.consists
    .filter((c) => !c.dispatched && !c.externalMission?.platformStop && c.id !== selected?.id)
    .sort((a, b) => {
      const aLoco = consistHasLocomotive(a) ? 1 : 0;
      const bLoco = consistHasLocomotive(b) ? 1 : 0;
      if (aLoco !== bLoco) return aLoco - bLoco;
      return b.vehicles.length - a.vehicles.length;
    });

  const safeCoupleTargetId = coupleTargets.some((t) => t.id === targetCoupleId)
    ? targetCoupleId
    : coupleTargets[0]?.id ?? '';

  const selectableEdges = state.map.edges.filter(e => selectableDestination(state.map,e));
  const portals = state.map.nodes.filter((n) => n.kind === 'portal');

  const safeTargetEdgeId = selectableEdges.some((e) => e.id === targetEdgeId)
    ? targetEdgeId
    : selectableEdges.find((e) => e.trackType === 'platform')?.id ??
      selectableEdges[0]?.id ??
      '';
  const safePortalNodeId = portals.some((p) => p.id === portalNodeId)
    ? portalNodeId
    : portals[0]?.id ?? '';

  const effectiveEdgeId = pickedTarget?.edgeId ?? safeTargetEdgeId;
  const spotting = selected && !pickedTarget && (tab === 'move' || tab === 'uncouple')
    ? spottingPlan(state.map, selected, effectiveEdgeId) : undefined;
  const spottingHint = spotting && (
    !spotting.stops.length ? <div className="ym-wrong-plat-hint">无法安全对位，请分批取送或调整挂车端。</div>
      : <div className="ym-muted">自动对位 · {spotting.pendingCount} 节待作业
        {spotting.needsReposition && ' · 可能需要移位'}
      </div>
  );
  const pickedEdgeObj = pickedTarget
    ? state.map.edges.find((e) => e.id === pickedTarget.edgeId) ?? null
    : null;
  const dropdownEdges =
    pickedEdgeObj && !isPassengerPlatform(pickedEdgeObj) && !selectableEdges.some((e) => e.id === pickedEdgeObj.id)
      ? [...selectableEdges, pickedEdgeObj]
      : selectableEdges;

  const freightCount = selected
    ? selected.vehicles.filter((v) => !v.isLocomotive).length
    : 0;

  // Order vehicle strip strictly West -> East to match canvas visually (live, never memoized on mutable ref)
  const orderedIndices: number[] = [];
  if (selected && selected.vehicles.length > 0) {
    const n = selected.vehicles.length;
    if (n === 1) {
      orderedIndices.push(0);
    } else {
      const geo = evaluateConsistGeometry(selected, compiled);
      const firstX = geo.vehiclePoses[0]?.x ?? 0;
      const lastX = geo.vehiclePoses[n - 1]?.x ?? 0;
      if (firstX <= lastX) {
        for (let i = 0; i < n; i++) orderedIndices.push(i);
      } else {
        for (let i = n - 1; i >= 0; i--) orderedIndices.push(i);
      }
    }
  }

  const splitInfo = (() => {
    if (!selected || selected.vehicles.length < 2) {
      return { valid: false, keepSet: new Set<number>(), dropCount: 0, reason: '' };
    }
    const n = selected.vehicles.length;
    const clamped = Math.max(0, Math.min(n - 2, splitAfterIndex));
    const partA = selected.vehicles.slice(0, clamped + 1);
    const partB = selected.vehicles.slice(clamped + 1);
    const aHasLoco = partA.some((v) => v.isLocomotive);
    const bHasLoco = partB.some((v) => v.isLocomotive);
    const keepSet = new Set<number>();
    if (aHasLoco === bHasLoco) {
      return {
        valid: false,
        keepSet,
        dropCount: 0,
        reason: aHasLoco ? '两侧均含机车' : '两侧均无机车',
      };
    }
    if (aHasLoco) {
      for (let i = 0; i <= clamped; i++) keepSet.add(i);
      return { valid: true, keepSet, dropCount: n - (clamped + 1), reason: '' };
    }
    for (let i = clamped + 1; i < n; i++) keepSet.add(i);
    return { valid: true, keepSet, dropCount: clamped + 1, reason: '' };
  })();

  const effectiveSplitIdx = selected
    ? Math.max(0, Math.min(Math.max(0, selected.vehicles.length - 2), splitAfterIndex))
    : 0;
  const isStationary = selected ? Math.abs(selected.speed) <= 0.05 : false;

  const retireElig = selected ? getRetireEligibility(state, selected.id) : null;
  const selectedTel = selected ? getConsistTelemetry(state, selected) : null;
  const selectedZone = selected ? getEffectiveShunterZoneLabel(selected) : '';
  const selectedCode = selected ? getShunterDisplayCode(selected) : '';

  const switchTab = (next: ShuntingTab) => {
    setTab(next);
    onCancelPick();
    onClearPickedTarget();
  };

  const commitZoneLabel = (nextVal: string) => {
    if (!selected) return;
    onSetZoneLabel(selected.id, nextVal);
    setEditingZone(false);
  };

  const renderPickedChip = () => {
    if (!pickedTarget) return null;
    const code = pickedEdgeObj?.code ?? pickedTarget.edgeId;
    return (
      <div className="ym-picked-chip">
        <span className="ym-num">
          选点 [{code}] {pickedTarget.s.toFixed(0)}m
        </span>
        <button
          type="button"
          className="ym-picked-clear"
          onClick={onClearPickedTarget}
          title="清除画布选点并恢复智能停靠"
        >
          ×
        </button>
      </div>
    );
  };

  const destination = (tab === 'move' || tab === 'uncouple') && (
    <>
      <select
        aria-label="作业目的股道"
        className="ym-select"
        value={effectiveEdgeId}
        onChange={(e) => {
          onCancelPick();
          onClearPickedTarget();
          setTargetEdgeId(e.target.value);
        }}
      >
        {dropdownEdges.map(e => <option key={e.id} value={e.id}>[{e.code}] {e.name}</option>)}
      </select>
      {spottingHint}
      {renderPickedChip()}
      {!pickedTarget && !spotting && (
        <div className="ym-destination-hint" aria-live="polite">
          {targetEdgeId ? '目的地 ' + getEdgeCode(state.map,effectiveEdgeId) + ' · 智能停靠' : '点地图股道号选目的地'}
        </div>
      )}
    </>
  );

  if (collapsed) {
    return (
      <button
        className="ym-collapse-fab ym-collapse-fab-left"
        onClick={onToggleCollapse}
        title="展开机务调度"
      >
        <span>{selected ? selectedCode + ' · ' + getEdgeCode(state.map, selected.chain[0].edgeId) : '机务调度'}</span>
        <IconChevronRight size={13} />
      </button>
    );
  }

  return (
    <aside className="ym-panel ym-panel-left">
      <div className="ym-panel-header">
        <div className="ym-fleet-header-left">
          <span>调机</span>
          <span
            className={`ym-fleet-quota ym-num ${locoConsists.length >= fleetCap ? 'full' : ''}`}
            title="当前在编调机数 / 站场上限"
          >
            {locoConsists.length}/{fleetCap}
          </span>
        </div>
        <div className="ym-fleet-header-actions">
          {selected && <button type="button" className="ym-icon-btn danger" title="紧急制动"
            onClick={() => onEmergencyStop(selected.id)}>
            <IconStop size={13} />
          </button>}
          <button
            type="button"
            className="ym-btn-buy-shunter"
            onClick={onOpenShop}
            title="打开机务段采购或出售调机"
          >
            增购 / 出售
          </button>
          <button
            className="ym-icon-btn"
            onClick={onToggleCollapse}
            title="收起面板以扩大视野"
          >
            <IconChevronLeft size={13} />
          </button>
        </div>
      </div>

      {/* Upper master roster: scrollable fleet list (max 4 visible without scrolling) */}
      {locoConsists.length === 0 ? (
        <div className="ym-empty">当前站场内无可用调机</div>
      ) : (
        <div className="ym-fleet-roster" role="list" aria-label="在编调机列表">
          {locoConsists.map((c, idx) => {
            const isSel = selected?.id === c.id;
            const alert = !isSel ? getRowAlertLevel(c) : 'none';
            const displayCode = getShunterDisplayCode(c);
            const zone = getEffectiveShunterZoneLabel(c);
            const carCount = c.vehicles.filter((v) => !v.isLocomotive).length;
            const trackCode = getEdgeCode(state.map, c.chain[0].edgeId);
            const stateKey = c.holdSignal ? 'hold' : c.aiState;
            const stateLabel = c.holdSignal ? '扣车' : AI_STATE_LABELS[c.aiState];
            const badges = carCount > 0 ? getConsistContractBadges(state, c.id) : [];

            return (
              <div
                key={c.id}
                ref={(el) => {
                  rowRefs.current[c.id] = el;
                }}
                role="listitem"
                tabIndex={0}
                className={`ym-fleet-row ${isSel ? 'active' : ''} ${alert === 'warn' ? 'alert-warn' : ''} ${alert === 'danger' ? 'alert-danger' : ''}`}
                onClick={() => onSelectConsist(c.id)}
                onKeyDown={(e) => {
                  if (e.currentTarget === e.target && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onSelectConsist(c.id);
                  }
                }}
                title={`${displayCode}${zone ? ` (${zone})` : ''} · ${stateLabel} · 快捷键 ${idx + 1}${isSel ? '（再按居中镜头）' : ''}`}
              >
                <div className="ym-fleet-row-left">
                  <span className="ym-hotkey-badge ym-num">
                    {idx < 9 ? idx + 1 : '·'}
                  </span>
                  <span className={`ym-status-dot state-${stateKey}`} />
                </div>

                <div className="ym-fleet-row-main">
                  <div className="ym-fleet-row-top">
                    <span className="ym-fleet-code ym-num">{displayCode}</span>
                    {carCount > 0 && <span className="ym-fleet-comp ym-num">+{carCount}</span>}
                  </div>
                  {(badges.length > 0 || (!isSel && c.waitReason)) && <div className="ym-fleet-row-sub">
                    {badges.length > 0 && (
                      <span className="ym-fleet-dots" title={badges.map((b) => b.code).join(' / ')}>
                        {badges.slice(0, 3).map((b) => (
                          <span
                            key={b.contractId}
                            className="ym-contract-tiny-dot"
                            style={{ backgroundColor: b.colorHex }}
                          />
                        ))}
                      </span>
                    )}
                    {!isSel && c.waitReason && (
                      <span className="ym-fleet-alert-txt">{c.waitReason}</span>
                    )}
                  </div>}
                </div>

                <div className="ym-fleet-row-right">
                  <div className="ym-fleet-row-meta">
                    <span className="ym-fleet-track ym-num">{trackCode}</span>
                    <span className={`ym-mini-badge ym-fleet-state state-${stateKey}`}>
                      {stateLabel}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ym-fleet-locate-btn"
                    title={`定位 ${displayCode}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectConsist(c.id);
                      onFocusConsist(c.id);
                    }}
                  >
                    <IconLocate size={11} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Lower detail command deck */}
      {selected && (
        <>
          <div className="ym-subhead-row">
            <div className="ym-subhead-title">
              <strong className="ym-num">{(Math.abs(selected.speed) * 3.6).toFixed(1)} km/h</strong>
              {selectedTel && <span title={'限速 · ' + selectedTel.sourceLabel}>限 {Math.round(selectedTel.limitKmh)}</span>}
            </div>
            <div className="ym-icon-row">
              <button
                type="button"
                className={`ym-icon-btn ${followedConsistId === selected.id ? 'active' : ''}`}
                title={followedConsistId === selected.id ? '取消镜头跟随' : '锁定镜头跟随'}
                onClick={() => onToggleFollowConsist(selected.id)}
              >
                <IconFollow />
              </button>
              {state.interlockingMode === 'stage2_interlocking' && selected.activeRoute && (
                <button
                  type="button"
                  className="ym-icon-btn accent-teal"
                  title="为当前计划一键排路锁闭"
                  onClick={() => onSetConsistRoute(selected.id)}
                >
                  <IconRoute />
                </button>
              )}
              <button
                type="button"
                className={`ym-icon-btn ${selected.holdSignal ? 'active-warn' : ''}`}
                title={selected.holdSignal ? '解除扣车' : '扣车（暂停 ARS 自动开灯）'}
                onClick={() => onToggleHoldSignal(selected.id)}
              >
                <IconHold />
              </button>
            </div>
          </div>

          <div className="ym-telemetry-bar ym-num">
            <span>{selected.vehicles.length === 1 ? '单机' : selected.vehicles.length + ' 节'}</span>
            {selectedTel && (
              <>
                <span>·</span>
                <span>{Math.round(selectedTel.totalMassTons)}t</span>
              </>
            )}
            {selected.activeRoute && selected.activeRoute.switchbackCount > 0 && (
              <>
                <span>·</span>
                <span className="ym-tag-blue">↺{selected.activeRoute.switchbackCount}折</span>
              </>
            )}
            <div className="ym-telemetry-ops">
              <button
                type="button"
                className="ym-inline-op-btn"
                title="修改分区归属标签"
                onClick={() => {
                  setZoneDraft(selectedZone);
                  setEditingZone((v) => !v);
                  setConfirmRetireId(null);
                }}
              >
                {selectedZone || '+ 分区'}
              </button>
              <button
                type="button"
                className={`ym-inline-op-btn danger ${!retireElig?.eligible ? 'disabled' : ''}`}
                disabled={!retireElig?.eligible}
                title={
                  retireElig?.eligible
                    ? `出售此调机，按 60% 残值收回 ¥${retireElig.refundAmount.toLocaleString()}`
                    : retireElig?.reason ?? '当前不可出售'
                }
                onClick={() => {
                  setEditingZone(false);
                  setConfirmRetireId((prev) =>
                    prev === selected.id ? null : selected.id
                  );
                }}
              >
                出售
              </button>
            </div>
          </div>

          {editingZone && (
            <div className="ym-inline-zone-editor">
              <div className="ym-inline-zone-presets">
                {zonePresets.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`ym-zone-chip sm ${zoneDraft === preset ? 'active' : ''}`}
                    onClick={() => commitZoneLabel(preset)}
                  >
                    {preset}
                  </button>
                ))}
                {selectedZone && (
                  <button
                    type="button"
                    className="ym-zone-chip sm clear"
                    onClick={() => commitZoneLabel('')}
                  >
                    清除
                  </button>
                )}
              </div>
              <div className="ym-inline-zone-input-row">
                <input
                  type="text"
                  className="ym-shop-input sm"
                  maxLength={12}
                  placeholder="输入自定义分区名"
                  value={zoneDraft}
                  onChange={(e) => setZoneDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitZoneLabel(zoneDraft);
                    } else if (e.key === 'Escape') {
                      setEditingZone(false);
                    }
                  }}
                  autoFocus
                />
                <button
                  type="button"
                  className="ym-btn ym-btn-xs ym-btn-primary"
                  onClick={() => commitZoneLabel(zoneDraft)}
                >
                  保存
                </button>
              </div>
            </div>
          )}

          {confirmRetireId === selected.id && retireElig?.eligible && (
            <div className="ym-retire-confirm">
              <span className="ym-num">
                出售 <strong>{selectedCode}</strong>？到账 ¥
                {retireElig.refundAmount.toLocaleString()}
              </span>
              <div className="ym-retire-actions">
                <button
                  type="button"
                  className="ym-btn ym-btn-xs"
                  onClick={() => setConfirmRetireId(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="ym-btn ym-btn-xs ym-btn-danger"
                  onClick={() => {
                    setConfirmRetireId(null);
                    onRetireShunter(selected.id);
                  }}
                >
                  确认出售
                </button>
              </div>
            </div>
          )}

          <BrakePanel state={state} train={selected} refresh={onBrakeChange} driving />
          {selected.vehicles.length > 1 && (
            <div className="ym-block">
              <div className="ym-block-title">
                <span>编组 · {selected.vehicles.length} 节</span>
                <span className="ym-strip-dir-row">← 西　东 →</span>
              </div>
              <div className="ym-car-strip">
                {orderedIndices.map((vehIdx, posIdx) => {
                  const v = selected.vehicles[vehIdx];
                  if (!v) return null;
                  const isDone = !v.isLocomotive && (v.loadingProgress ?? 0) >= 0.999;
                  const isKeep =
                    tab === 'uncouple' && splitInfo.valid && splitInfo.keepSet.has(vehIdx);
                  const isDrop =
                    tab === 'uncouple' && splitInfo.valid && !splitInfo.keepSet.has(vehIdx);
                  const nextVehIdx = orderedIndices[posIdx + 1];
                  const couplerSplitIdx =
                    nextVehIdx !== undefined ? Math.min(vehIdx, nextVehIdx) : -1;
                  const isCutActive =
                    tab === 'uncouple' &&
                    couplerSplitIdx >= 0 &&
                    couplerSplitIdx === effectiveSplitIdx;

                  return (
                    <React.Fragment key={v.id}>
                      <div
                        className={`ym-car-chip ${isKeep ? 'keep' : ''} ${isDrop ? 'drop' : ''}`}
                        style={{ borderTopColor: v.color }}
                        title={`${v.code} (${v.kind})`}
                      >
                        <span className="ym-car-code ym-num">{v.code}</span>
                        <span className="ym-car-hint">
                          {v.isLocomotive
                            ? isKeep
                              ? '保留'
                              : '机车'
                            : `${v.destinationHint ?? v.cargoType}${isDone ? ' ✓' : ''}`}
                        </span>
                      </div>
                      {tab === 'uncouple' && couplerSplitIdx >= 0 && (
                        <button
                          type="button"
                          className={`ym-coupler-btn ${isCutActive ? 'active' : ''}`}
                          title="点击在此处断开/解挂"
                          onClick={() => setSplitAfterIndex(couplerSplitIdx)}
                        >
                          ✂
                        </button>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
              {tab === 'uncouple' && (
                <div className="ym-split-summary">
                  {splitInfo.valid ? (
                    <>
                      <span className="keep-tag">保留机车侧</span>
                      <span className="drop-tag">解挂 {splitInfo.dropCount} 节</span>
                    </>
                  ) : (
                    <span className="ym-wrong-plat-hint">{splitInfo.reason}</span>
                  )}
                </div>
              )}
            </div>
          )}
          {(selected.waitReason || selected.arsBlockReason) && <div className="ym-block">
            {selected.waitReason && (
              <div className="ym-wait-banner">⏸ {selected.waitReason}</div>
            )}
            {selected.arsBlockReason && (
              <div className="ym-ars-hint">⏳ {selected.arsBlockReason}</div>
            )}
          </div>}

          <div className="ym-block ym-command-builder">
            <div className="ym-pill-tray ym-shunting-tabs">
              {([
                ['couple', '连挂'],
                ['uncouple', '推解'],
                ['kick', '溜放'],
                ['move', '移动'],
                ['dispatch', '发车'],
              ] as const).map(([key, lbl]) => (
                <button
                  key={key}
                  type="button"
                  className={tab === key ? 'active' : ''}
                  onClick={() => switchTab(key)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {tab === 'kick' && <KickPanel key={selected.id} state={state} train={selected}
              picked={pickedTarget} picking={pickMode.active && pickMode.intent === 'kick'} kickHover={kickHover}
              pick={() => pickMode.active ? onCancelPick() : onStartPick('kick')}
              clear={onClearPickedTarget} refresh={onBrakeChange} onForecast={onForecast} />}
            {tab === 'couple' && (
              <div className="ym-form">
                <select
                  className="ym-select"
                  value={safeCoupleTargetId}
                  onChange={(e) => setTargetCoupleId(e.target.value)}
                >
                  {coupleTargets.length === 0 ? (
                    <option value="">无可连挂车组</option>
                  ) : (
                    coupleTargets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {consistHasLocomotive(t) ? `[机车] ${t.name}` : t.name}（{t.vehicles.length}节）
                      </option>
                    ))
                  )}
                </select>
                <div className="ym-seg-row">
                  {([
                    ['auto', '自动'],
                    ['west', '西端'],
                    ['east', '东端'],
                  ] as const).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={preferredEnd === val ? 'active' : ''}
                      onClick={() => setPreferredEnd(val)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <div className="ym-row">
                  <button
                    className={`ym-btn ym-btn-sm ${pickMode.active && pickMode.intent === 'couple' ? 'ym-btn-amber' : ''}`}
                    onClick={() =>
                      pickMode.active
                        ? onCancelPick()
                        : onStartPick('couple', preferredEnd)
                    }
                  >
                    {pickMode.active && pickMode.intent === 'couple' ? '取消' : '点选'}
                  </button>
                  <button
                    className="ym-btn ym-btn-primary"
                    disabled={!safeCoupleTargetId}
                    onClick={() => {
                      if (safeCoupleTargetId) {
                        onDispatchCouple(selected.id, safeCoupleTargetId, preferredEnd);
                      }
                    }}
                  >
                    派发连挂
                  </button>
                </div>
              </div>
            )}

            {tab === 'move' && (
              <div className="ym-form">
                {destination}
                <div className="ym-row">
                  <button
                    className={`ym-btn ym-btn-sm ${pickMode.active && pickMode.intent === 'move' ? 'ym-btn-amber' : ''}`}
                    onClick={() =>
                      pickMode.active ? onCancelPick() : onStartPick('move')
                    }
                  >
                    {pickMode.active && pickMode.intent === 'move' ? '取消' : '定点'}
                  </button>
                  <button
                    className="ym-btn ym-btn-primary"
                    onClick={() => {
                      onDispatchMove(
                        selected.id,
                        effectiveEdgeId,
                        pickedTarget ? pickedTarget.s : undefined
                      );
                      onClearPickedTarget();
                    }}
                  >
                    派发移动
                  </button>
                </div>
              </div>
            )}

            {tab === 'uncouple' && (
              <div className="ym-form">
                {destination}
                <div className="ym-row">
                  <button
                    className={`ym-btn ym-btn-sm ${pickMode.active && pickMode.intent === 'push_uncouple' ? 'ym-btn-amber' : ''}`}
                    onClick={() =>
                      pickMode.active
                        ? onCancelPick()
                        : onStartPick('push_uncouple')
                    }
                  >
                    {pickMode.active && pickMode.intent === 'push_uncouple' ? '取消' : '定点'}
                  </button>
                  <button
                    className="ym-btn ym-btn-primary"
                    disabled={freightCount < 1 || !splitInfo.valid}
                    onClick={() => {
                      onDispatchPushUncouple(
                        selected.id,
                        effectiveEdgeId,
                        pickedTarget ? pickedTarget.s : undefined,
                        splitInfo.dropCount,
                        effectiveSplitIdx
                      );
                      onClearPickedTarget();
                    }}
                  >
                    推送并解挂
                  </button>
                </div>
                <button
                  className="ym-btn ym-btn-sm ym-btn-ghost"
                  style={{ width: '100%' }}
                  disabled={
                    freightCount < 1 ||
                    !splitInfo.valid ||
                    !isStationary ||
                    selected.derailed || !!selected.pendingCut || !!selected.charging || !!selected.activeRoute
                  }
                  onClick={() => onUncoupleInPlace(selected.id, effectiveSplitIdx)}
                  title={!isStationary ? '请先停稳车组再原地解挂' : '停稳 3 秒后摘钩并打铁鞋'}
                >
                  原地解挂（{splitInfo.valid ? `${splitInfo.dropCount} 节` : '无效切口'}）· 3 s
                </button>
                {selected.manualThrottle !== undefined && <button className="ym-btn ym-btn-sm ym-btn-amber"
                  disabled={!isStationary || !splitInfo.valid || !!selected.activeRoute || !!selected.pendingCut || !!selected.charging}
                  onClick={() => onUncoupleInPlace(selected.id, effectiveSplitIdx, true)}>
                  不打铁鞋摘钩 · 余风 35 s
                </button>}
              </div>
            )}

            {tab === 'dispatch' && (
              <div className="ym-form">
                <select
                  className="ym-select"
                  value={safePortalNodeId}
                  onChange={(e) => setPortalNodeId(e.target.value)}
                >
                  {portals.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.portalConfig?.label ?? p.name ?? p.id}
                    </option>
                  ))}
                </select>
                <button
                  className="ym-btn ym-btn-primary"
                  disabled={!safePortalNodeId}
                  onClick={() => onDispatchPortal(selected.id, safePortalNodeId)}
                >
                  排列外发进路
                </button>
              </div>
            )}
          </div>

          {selected.tasks.length > 0 && (
            <div className="ym-block">
              <div className="ym-block-title">
                <span>队列 ({selected.tasks.length})</span>
                <div className="ym-icon-row">
                  <button
                    type="button"
                    className="ym-icon-btn"
                    onClick={() => onCancelTasks(selected.id)}
                    title="清空队列"
                  >
                    <IconClear size={12} />
                  </button>
                </div>
              </div>
              <ul className="ym-task-list">
                {selected.tasks.map((t, idx) => (
                  <li key={t.id} className={idx === 0 ? 'current' : ''}>
                    <span className="ym-task-idx ym-num">{idx + 1}</span>
                    <span>{t.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </aside>
  );
};
