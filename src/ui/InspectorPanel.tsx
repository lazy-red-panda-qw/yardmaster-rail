import { BlockOrderStrip } from './BlockOrderStrip';
import { BrakePanel } from './BrakePanel';
import React, { useState } from 'react';
import { PickupSelector, TrainDesk } from './TrainDesk';
import type { DeskLayout, DispatchBoard } from './dispatchBoard';
import { EconomyPanel, OrderDetails, money } from './EconomyPanel';
import {
  SignalSystemId,
  SimState,
  type Trip,
  activeIndex,
  nodeRoutes,
  routeBadge,
  externalWorkLabel,
  flowNames,
  pickupPrecheck,
  findContractTargetConsist,
  getCompiledEdges,
  getConsistContractBadges,
  getConsistTelemetry,
  getContractBreakdown,
  getContractColorTag,
  getContractLiveSummary,
  getEdgeBaseSpeedLimitKmh,
  getEdgeCode,
  getEdgeEffectiveSpeedLimitKmh,
  getIndustrySummary,
  getInterlockingStageNumber,
  getSignalAspect,
  isDeadEndTrack,
  isPassengerPlatform,
  listPortalConnections,
  resolvePortalConnection,
  resolveSignalRole,
  resolveSignalSide,
  resolveSignalVisual,
} from '../core';
import { SelectionState } from '../renderer/trackRenderer';
import { AI_STATE_LABELS } from './ShunterPanel';
import { SignalFrontSvg } from './SignalTooltip';
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconFollow,
  IconHold,
  IconLocate,
  IconRoute,
} from './Icons';

export type InspectorTab = 'device' | 'contracts' | 'trains' | 'logs' | 'ledger';

export interface InspectorPanelProps {
  onBrakeChange: () => void;
  board: DispatchBoard;
  layout: DeskLayout;
  onLayout: (layout: DeskLayout) => void;
  tab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  onSelectTrip: (trip: Trip) => void;
  onAbandon: (id: string) => void;
  state: SimState;
  collapsed: boolean;
  onToggleCollapse: () => void;
  selection: SelectionState;
  followedConsistId: string | null;
  hoveredContractId: string | null;
  focusedContractId: string | null;
  signalRegionOverride?: SignalSystemId | null;
  onHoverContract: (contractId: string | null) => void;
  onToggleFocusContract: (contractId: string) => void;
  onFocusEdge: (edgeId: string) => void;
  onFocusConsist: (consistId: string) => void;
  onToggleFollowConsist: (consistId: string) => void;
  onSetConsistRoute: (consistId: string) => void;
  onToggleHoldSignal: (consistId: string) => void;
  onThrowSwitch: (nodeId: string) => void;
  onToggleSignal: (signalId: string) => void;
  onCallCrane: (incidentId: string) => void;
  onAcceptContract: (contractId: string) => void;
  onCallPickup: (contractId: string) => void;
  onCancelRoute: (routeId: string) => void;
  onReleaseIdleRoutes: () => void;
  onRecallBlockedLoco: (consistId: string) => void;
  onGrantClearance: (noticeId: string) => void;
  onRerouteExternal: (
    noticeId: string,
    updates: {
      targetYardEdgeId?: string;
      exitPortalNodeId?: string;
      entryPortalNodeId?: string;
      preferredCoupleEnd?: 'auto' | 'west' | 'east';
    }
  ) => void;
  onForceRerouteExternal: (consistId: string) => void;
}

function formatRemaining(deadlineSec: number | undefined, simTimeSec: number): string {
  if (deadlineSec === undefined) return '不限';
  const rem = Math.round(deadlineSec - simTimeSec);
  if (rem < 0) return `超时 ${Math.abs(rem)}s`;
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = (props) => {
  const {
    board, tab, onTab: setTab, layout, onLayout, onAbandon, onBrakeChange,
    state,
    collapsed,
    onToggleCollapse,
    selection,
    followedConsistId,
    hoveredContractId,
    focusedContractId,
    signalRegionOverride,
    onHoverContract,
    onToggleFocusContract,
    onFocusEdge,
    onFocusConsist,
    onToggleFollowConsist,
    onSetConsistRoute,
    onToggleHoldSignal,
    onThrowSwitch,
    onToggleSignal,
    onCallCrane,
    onAcceptContract,
    onCallPickup,
    onCancelRoute,
    onReleaseIdleRoutes,
    onRecallBlockedLoco,
    onRerouteExternal,
    onForceRerouteExternal,
  } = props;
  const ledgerOpen = tab === 'ledger';
  const [showGuide, setShowGuide] = useState(false);
  const compiled = getCompiledEdges(state.map);

  const activeIncidents = state.incidents.filter((i) => !i.resolved);
  const readyContracts = state.contracts.filter((c) => c.status === 'ready_for_pickup');
  const activeContracts = state.contracts.filter(
    (c) => c.status === 'accepted' || c.status === 'in_progress' || c.status === 'ready_for_pickup'
  );
  const availableContracts = state.contracts.filter((c) => c.status === 'available');
  const awaitingCount = board.present.filter(s => s.notice?.status === 'awaiting_clearance').length;
  const industrySummary = getIndustrySummary(state);
  const yardEdges = state.map.edges.filter(
    (e) => e.trackType === 'yard' && !isPassengerPlatform(e) && !isDeadEndTrack(state.map, e.id)
  );
  const allPortals = listPortalConnections(state.map);
  const outboundPortals = allPortals.filter((p) => p.role !== 'inbound');
  const exitPortalOptions = outboundPortals.length > 0 ? outboundPortals : allPortals;
  const portalLabel = (pid: string) =>
    resolvePortalConnection(state.map, pid)?.label ?? pid;

  const deviceBadge = activeIncidents.length;
  const contractBadge = readyContracts.length;
  const trainBadge = board.present.length;

  const selectedNode =
    selection.kind === 'switch'
      ? state.map.nodes.find((n) => n.id === selection.id)
      : null;
  const selectedSwitch = selectedNode ? state.switches[selectedNode.id] : null;
  const activePort = selectedNode && selectedSwitch ? nodeRoutes(selectedNode)[activeIndex(selectedSwitch)] : null;
  const facility = selection.kind === 'facility' ? state.map.facilities?.find((f) => f.id === selection.id) : null;

  const selectedSigDef =
    selection.kind === 'signal'
      ? state.map.signals.find((s) => s.id === selection.id)
      : null;
  const selectedSigState = selectedSigDef ? state.signals[selectedSigDef.id] : null;
  const selectedSigAspectInfo = selectedSigDef
    ? getSignalAspect(state, selectedSigDef.id)
    : null;
  const effectiveSignalRegion: SignalSystemId =
    signalRegionOverride ?? state.map.signalSystem ?? 'CN';
  const selectedSigSide = selectedSigDef
    ? resolveSignalSide(selectedSigDef, effectiveSignalRegion)
    : 'right';
  const selectedSigVisual =
    selectedSigDef && selectedSigState && selectedSigAspectInfo
      ? resolveSignalVisual({
          region: effectiveSignalRegion,
          role: resolveSignalRole(state.map, selectedSigDef),
          aspect: selectedSigAspectInfo.aspect,
          divergingSpeedKmh: selectedSigAspectInfo.speedLimitKmh ?? undefined,
          interlockingStage: getInterlockingStageNumber(state.interlockingMode),
        })
      : null;

  const selectedConsist =
    selection.kind === 'consist'
      ? state.consists.find((c) => c.id === selection.id && !c.dispatched)
      : null;

  const selectedEdge =
    selection.kind === 'edge'
      ? state.map.edges.find((e) => e.id === selection.id)
      : null;

  const renderVehicleStrip = (consist: NonNullable<typeof selectedConsist>) => (
    <>
    <BlockOrderStrip state={state} train={consist} />
    <div className="ym-car-strip" style={{ marginTop: 4 }}>
      {consist.vehicles.map((v) => {
        const isDone = !v.isLocomotive && (v.loadingProgress ?? 0) >= 0.999;
        return (
          <div
            key={v.id}
            className="ym-car-chip"
            style={{ borderTopColor: v.color }}
            title={v.code + ' · ' + (v.destinationBlockId ?? v.kind)}
          >
            <span className="ym-car-code ym-num">{v.code}</span>
            <span className="ym-car-hint">
              {v.isLocomotive
                ? '机车'
                : `${v.cargoLoaded ? '重' : '空'} · ${v.destinationHint ?? v.cargoType}${isDone ? ' ✓' : ''}`}
            </span>
          </div>
        );
      })}
    </div>
    </>
  );

  if (collapsed) {
    return (
      <button
        className="ym-collapse-fab ym-collapse-fab-right"
        onClick={onToggleCollapse}
        title="展开调度中心"
      >
        {layout === 'bottom' ? <IconChevronUp /> : <IconChevronLeft />}
        <span>调度</span>
        {(deviceBadge > 0 || contractBadge > 0 || awaitingCount > 0) && (
          <span className="ym-fab-dot" />
        )}
      </button>
    );
  }

  return (
    <aside className="ym-panel ym-panel-right" aria-label="调度中心">
      <div className="ym-pill-tray ym-inspector-tray">
        {([
          ['trains', '车次', trainBadge], ['contracts', '货单', contractBadge],
          ['device', '设备', deviceBadge], ['logs', '日志', 0],
        ] as const).map(([key, label, count]) => (
          <button key={key} className={tab === key || (key === 'contracts' && ledgerOpen) ? 'active' : ''}
            onClick={() => setTab(key)}>
            {label}{count > 0 && <span className={'ym-tab-badge ' + (key === 'device' ? 'alert' : 'info')}>{count}</span>}
          </button>
        ))}
        <button className="ym-dock-switch" onClick={() => onLayout(layout === 'right' ? 'bottom' : 'right')}
          title={layout === 'right' ? '切换到底栏' : '切换到右栏'}>
          <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" aria-hidden="true">
            <rect x="1" y="1" width="14" height="12" rx="1" />
            <path d={layout === 'right' ? 'M1 9h14' : 'M10 1v12'} />
          </svg>
          {layout === 'right' ? '底栏' : '右栏'}
        </button>
        <button onClick={onToggleCollapse} title="收起调度中心">
          {layout === 'right' ? <IconChevronRight /> : <IconChevronDown />}
        </button>
      </div>
      <div className="ym-inspector-body" data-page={tab} key={tab}>
      {/* TAB 1: DEVICE & INCIDENTS */}
      {tab === 'device' && (
        <>
          {activeIncidents.length > 0 && (
            <div className="ym-block ym-alert-block">
              <div className="ym-block-title">⚠ 活跃事故 ({activeIncidents.length})</div>
              {activeIncidents.map((inc) => (
                <div key={inc.id} className="ym-incident-card">
                  <strong>{inc.title}</strong>
                  <p>{inc.detail}</p>
                  <button
                    className="ym-btn ym-btn-danger ym-btn-sm"
                    onClick={() => onCallCrane(inc.id)}
                  >
                    呼叫救援吊车 (-¥{inc.recoveryFee.toLocaleString()})
                  </button>
                </div>
              ))}
            </div>
          )}

          {state.lockedRoutes.length > 0 && (
            <div className="ym-block">
              <div className="ym-block-title">
                <span>已锁闭进路 ({state.lockedRoutes.length})</span>
                <button
                  type="button"
                  className="ym-btn ym-btn-xs"
                  onClick={onReleaseIdleRoutes}
                  title="仅解锁当前未被车辆压占道岔的空闲进路"
                >
                  解锁空闲进路
                </button>
              </div>
              {state.lockedRoutes.map((r) => (
                <div key={r.id} className="ym-route-chip">
                  <span>{r.label}</span>
                  <button
                    className="ym-btn ym-btn-xs"
                    onClick={() => onCancelRoute(r.id)}
                  >
                    解锁
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="ym-block">
            <div className="ym-block-title">当前选中</div>

            {facility?.kind === 'buffer_stop' && (
              <div className="ym-detail-card">
                <strong>{facility.type === 'fixed' ? '固定式车挡' : '摩擦液压车挡'}</strong>
                <div className="ym-kv"><span>止挡退距</span><strong>{facility.setbackM} m</strong></div>
                <div className="ym-kv"><span>撞击容差</span><strong>{facility.impactToleranceMps} m/s</strong></div>
              </div>
            )}
            {facility && facility.kind !== 'buffer_stop' && (
              <div className="ym-detail-card">
                <strong>{facility.name ?? '脱轨器'}</strong>
                <div className="ym-kv"><span>工务位置</span>
                  <strong className="ym-num">{getEdgeCode(state.map, facility.edgeId)} · {facility.s.toFixed(2)} m</strong>
                </div>
                {facility.kind === 'expansion_joint' ? facility.inspection :
                  state.derailers[facility.id].position === 'engaged' ? '上轨防护' : '撤除放行'}
              </div>
            )}
            {selectedNode && selectedSwitch && activePort && (
              <div className="ym-detail-card">
                <div className="ym-kv">
                  <span>道岔</span>
                  <strong className="ym-num">{selectedNode.name ?? selectedNode.id}</strong>
                </div>
                <div className="ym-kv">
                  <span>开通状态</span>
                  <strong>
                    {selectedSwitch.moving
                      ? `扳动中 (${Math.round(selectedSwitch.progress * 100)}%)`
                      : routeBadge(selectedNode, selectedSwitch)}
                  </strong>
                </div>
                <div className="ym-kv">
                  <span>{activePort.kind === 'through' ? '贯通' : '分歧'}</span>
                  <strong className="ym-num">{activePort.edgePair.map((id) => getEdgeCode(state.map, id)).join(' ↔ ')}</strong>
                </div>
                <div className="ym-kv">
                  <span>路由限速</span>
                  <strong className="ym-num">{activePort.maxSpeedKmh ? `${activePort.maxSpeedKmh} km/h` : '按线路限速'}</strong>
                </div>
                <div className="ym-kv">
                  <span>扳动耗时</span>
                  <strong className="ym-num">{selectedSwitch.throwDurationSec.toFixed(1)} s</strong>
                </div>
                <button
                  className="ym-btn ym-btn-primary"
                  style={{ marginTop: 4 }}
                  onClick={() => onThrowSwitch(selectedNode.id)}
                >
                  扳动道岔
                </button>
              </div>
            )}

            {selectedSigDef && selectedSigState && selectedSigVisual && (
              <div className="ym-detail-card">
                <div className="ym-sig-inspector-preview">
                  <SignalFrontSvg visual={selectedSigVisual} size="md" />
                </div>
                <div className="ym-kv">
                  <span>信号机</span>
                  <strong>{selectedSigDef.name}</strong>
                </div>
                <div className="ym-kv">
                  <span>规章灯显</span>
                  <strong>{selectedSigVisual.officialCode}</strong>
                </div>
                <div className="ym-kv">
                  <span>制式 / 类别</span>
                  <strong>
                    {selectedSigVisual.badgeLabel} ·{' '}
                    {selectedSigSide === 'right' ? '右侧' : '左侧'}
                  </strong>
                </div>
                {selectedSigAspectInfo && (
                  <>
                    <div className="ym-kv">
                      <span>信号限速</span>
                      <strong className="ym-num">{selectedSigAspectInfo.shortLabel}</strong>
                    </div>
                    <div className="ym-muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                      {selectedSigVisual.aspectSummary}
                    </div>
                  </>
                )}
                <button
                  className="ym-btn ym-btn-primary"
                  style={{ marginTop: 4 }}
                  onClick={() => onToggleSignal(selectedSigDef.id)}
                >
                  {selectedSigState.aspect === 'red' ? '开放信号' : '关闭信号'}
                </button>
              </div>
            )}

            {selectedConsist && (
              <div className="ym-detail-card">
                <div className="ym-subhead-row" style={{ padding: 0 }}>
                  <div className="ym-subhead-title">
                    <strong>{selectedConsist.name}</strong>
                    <span className={`ym-mini-badge state-${selectedConsist.externalMission?.awaitingHazmatFix ? 'awaiting' : selectedConsist.holdSignal ? 'hold' : selectedConsist.aiState}`}>
                      {selectedConsist.externalMission?.awaitingHazmatFix || selectedConsist.externalMission?.phase === 'servicing'
                        ? externalWorkLabel(selectedConsist.externalMission)
                        : selectedConsist.holdSignal ? '扣车' : AI_STATE_LABELS[selectedConsist.aiState]}
                    </span>
                  </div>
                  <div className="ym-icon-row">
                    <button
                      type="button"
                      className="ym-icon-btn"
                      title="定位"
                      onClick={() => onFocusConsist(selectedConsist.id)}
                    >
                      <IconLocate />
                    </button>
                    <button
                      type="button"
                      className={`ym-icon-btn ${followedConsistId === selectedConsist.id ? 'active' : ''}`}
                      title="跟随"
                      onClick={() => onToggleFollowConsist(selectedConsist.id)}
                    >
                      <IconFollow />
                    </button>
                    {state.interlockingMode === 'stage2_interlocking' && selectedConsist.activeRoute && (
                      <button
                        type="button"
                        className="ym-icon-btn accent-teal"
                        title="一键排路"
                        onClick={() => onSetConsistRoute(selectedConsist.id)}
                      >
                        <IconRoute />
                      </button>
                    )}
                    <button
                      type="button"
                      className={`ym-icon-btn ${selectedConsist.holdSignal ? 'active-warn' : ''}`}
                      title={selectedConsist.holdSignal ? '解除扣车' : '扣车'}
                      onClick={() => onToggleHoldSignal(selectedConsist.id)}
                    >
                      <IconHold />
                    </button>
                  </div>
                </div>

                <BrakePanel state={state} train={selectedConsist} refresh={onBrakeChange} />
                {(() => {
                  const selTel = getConsistTelemetry(state, selectedConsist);
                  return (
                    <>
                      <div className="ym-telemetry-bar ym-num" style={{ padding: '4px 0' }}>
                        <span>{(Math.abs(selectedConsist.speed) * 3.6).toFixed(1)} km/h</span>
                        <span>·</span>
                        <span>位置 {getEdgeCode(state.map, selectedConsist.chain[0].edgeId)}</span>
                        <span>·</span>
                        <span>{selectedConsist.vehicles.length} 节</span>
                        <span>·</span>
                        <span>{Math.round(selTel.totalMassTons)}t</span>
                        <span>·</span>
                        <span>{selectedConsist.controlMode === 'external_ai' ? '外部干线' : '本场'}</span>
                      </div>
                      <div className="ym-muted ym-num" style={{ fontSize: 10.5, marginBottom: 4 }}>
                        限速 {Math.round(selTel.limitKmh)} km/h · {selTel.sourceLabel}
                      </div>
                    </>
                  );
                })()}

                {(() => {
                  const ordBadges = getConsistContractBadges(state, selectedConsist.id);
                  if (ordBadges.length === 0) return null;
                  return (
                    <div className="ym-contract-links" style={{ marginBottom: 4 }}>
                      {ordBadges.map((b) => (
                        <button
                          key={b.contractId}
                          type="button"
                          className="ym-train-ord-pill ym-num"
                          style={{
                            borderColor: b.colorHex,
                            color: b.colorHex,
                            backgroundColor: `${b.colorHex}20`,
                          }}
                          title="点击聚焦/高亮关联运单（Esc取消）"
                          onMouseEnter={() => onHoverContract(b.contractId)}
                          onMouseLeave={() => onHoverContract(null)}
                          onClick={() => onToggleFocusContract(b.contractId)}
                        >
                          {b.code}
                          {b.carCount > 0 ? ` · ${b.carCount}节` : ''}
                        </button>
                      ))}
                    </div>
                  );
                })()}

                {selectedConsist.tasks[0] && (
                  <div className="ym-kv">
                    <span>当前任务</span>
                    <strong>{selectedConsist.tasks[0].label}</strong>
                  </div>
                )}

                {selectedConsist.waitReason && (
                  <div className="ym-wait-banner">⏸ {selectedConsist.waitReason}</div>
                )}
                {selectedConsist.arsBlockReason && (
                  <div className="ym-ars-hint">⏳ {selectedConsist.arsBlockReason}</div>
                )}

                {selectedConsist.externalMission?.phase === 'servicing' &&
                  !selectedConsist.externalMission.hazmatBlockedReason && (
                    <div className="ym-wait-banner ym-servicing-banner">
                      ⚙ {externalWorkLabel(selectedConsist.externalMission)}
                    </div>
                  )}

                {selectedConsist.externalMission && (() => {
                  const em = selectedConsist.externalMission;
                  const linkedNotice = state.externalTrains.find(
                    (t) => t.consistId === selectedConsist.id
                  );
                  const canRerouteYard =
                    linkedNotice &&
                    em.kind === 'inbound_dropoff' &&
                    em.phase === 'entering_yard';
                  const canPickCoupleEnd =
                    linkedNotice &&
                    em.kind === 'outbound_pickup' &&
                    em.phase === 'entering_yard';
                  const curCoupleEnd =
                    em.preferredCoupleEnd ?? linkedNotice?.preferredCoupleEnd ?? 'auto';
                  return (
                    <>
                      {linkedNotice && (
                        <div className="ym-flow-bar">
                          <span className="ym-flow-node">{portalLabel(linkedNotice.entryPortalNodeId)}</span>
                          <span className="ym-flow-arrow">→</span>
                          {canRerouteYard ? (
                            <select
                              className="ym-select-inline"
                              value={linkedNotice.targetYardEdgeId ?? yardEdges[0]?.id ?? ''}
                              onChange={(e) =>
                                onRerouteExternal(linkedNotice.id, {
                                  targetYardEdgeId: e.target.value,
                                })
                              }
                            >
                              {yardEdges.map((ye) => (
                                <option key={ye.id} value={ye.id}>
                                  {ye.code}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="ym-flow-node strong">
                              {em.targetYardEdgeId ? getEdgeCode(state.map, em.targetYardEdgeId) : '正线'}
                            </span>
                          )}
                          <span className="ym-flow-arrow">→</span>
                          <select
                            className="ym-select-inline"
                            value={linkedNotice.exitPortalNodeId}
                            onChange={(e) =>
                              onRerouteExternal(linkedNotice.id, {
                                exitPortalNodeId: e.target.value,
                              })
                            }
                          >
                            {exitPortalOptions.map((po) => (
                              <option key={po.nodeId} value={po.nodeId}>
                                {po.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {linkedNotice && canPickCoupleEnd && (
                        <PickupSelector
                          check={pickupPrecheck(state, linkedNotice, curCoupleEnd)}
                          value={curCoupleEnd}
                          onChange={(preferredCoupleEnd) => onRerouteExternal(linkedNotice.id, { preferredCoupleEnd })}
                        />
                      )}
                      {em.awaitingHazmatFix && (
                        <div className="ym-pickup-warning">{em.hazmatBlockedReason}</div>
                      )}
                      {em.hazmatBlockedReason && (
                        <button
                          className="ym-btn ym-btn-danger ym-btn-sm"
                          style={{ marginTop: 4 }}
                          onClick={() => onRecallBlockedLoco(selectedConsist.id)}
                        >
                          撤回机车以重编隔离车
                        </button>
                      )}
                      {!em.awaitingHazmatFix && (selectedConsist.aiState === 'waiting_signal' ||
                        selectedConsist.aiState === 'waiting_switch' ||
                        selectedConsist.aiState === 'waiting_obstacle' ||
                        Boolean(selectedConsist.arsBlockReason) ||
                        Boolean(
                          state.activeDeadlocks?.some((d) =>
                            d.consistIds.includes(selectedConsist.id)
                          )
                        )) && (
                        <button
                          type="button"
                          className="ym-btn ym-btn-sm ym-btn-reroute-emergency"
                          style={{ width: '100%', marginTop: 4 }}
                          onClick={() => onForceRerouteExternal(selectedConsist.id)}
                        >
                          重算避让路径
                        </button>
                      )}
                    </>
                  );
                })()}

                {/* Full horizontal consist vehicle strip */}
                {renderVehicleStrip(selectedConsist)}
              </div>
            )}

            {selectedEdge && (
              <div className="ym-detail-card">
                <div className="ym-kv">
                  <span>股道</span>
                  <strong className="ym-num">[{selectedEdge.code}] {selectedEdge.name}</strong>
                </div>
                <div className="ym-kv">
                  <span>纵坡 · 起点至终点</span>
                  <strong className="ym-num">{selectedEdge.gradePermille ?? 0}‰</strong>
                </div>
                <div className="ym-kv">
                  <span>有效长度</span>
                  <strong className="ym-num">{compiled[selectedEdge.id]?.length.toFixed(1)} m</strong>
                </div>
                <div className="ym-kv">
                  <span>属性 / 限速</span>
                  <strong className="ym-num">
                    {(() => {
                      const baseKmh = Math.round(getEdgeBaseSpeedLimitKmh(selectedEdge));
                      const effKmh = Math.round(
                        getEdgeEffectiveSpeedLimitKmh(selectedEdge, compiled[selectedEdge.id])
                      );
                      return effKmh < baseKmh
                        ? `${selectedEdge.trackType} · ${effKmh} km/h (弯道, 线路${baseKmh})`
                        : `${selectedEdge.trackType} · ${effKmh} km/h`;
                    })()}
                  </strong>
                </div>
              </div>
            )}

            {!facility && !selectedNode && !selectedSigDef && !selectedConsist && !selectedEdge && (
              <div className="ym-empty">点击画布中的道岔、信号机、列车或股道查看详情</div>
            )}
          </div>
        </>
      )}

      {/* TAB 2: CONTRACTS */}
      {(tab === 'contracts' || ledgerOpen) && (
        <div className="ym-block">
          <div className="ym-economy-nav">
            <button aria-pressed={!ledgerOpen} onClick={() => setTab('contracts')}>运输委托</button>
            <button aria-pressed={ledgerOpen} onClick={() => setTab('ledger')}>货主与账本</button>
          </div>
          {ledgerOpen ? <EconomyPanel state={state} onFocusEdge={onFocusEdge}
            onToggleFocusContract={onToggleFocusContract} /> : <>
          <div className="ym-current-orders">
            {industrySummary.length > 0 && (
              <div className="ym-industry-strip">
                {industrySummary.map((d) => (
                  <div key={d.id} className="ym-ind-pill" title={`${d.label}: ${d.stock}/${d.capacity}`}>
                    <span>{d.displayLabel}</span>
                    <strong
                      className={`ym-num ${
                        d.role === 'raw_input' && d.pct < 35
                          ? 'low'
                          : d.role === 'product_output' && d.pct >= 65
                            ? 'high'
                            : ''
                      }`}
                    >
                      {d.pct}%
                    </strong>
                  </div>
                ))}
              </div>
            )}

            <div className="ym-block-title">
              <span>进行中 ({activeContracts.length})</span>
              {focusedContractId && (
                <button
                  type="button"
                  className="ym-btn ym-btn-xs ym-btn-ghost"
                  onClick={() => onToggleFocusContract(focusedContractId)}
                  title="取消运单高亮（Esc）"
                >
                  取消聚焦
                </button>
              )}
            </div>
            {activeContracts.length === 0 ? (
              <div className="ym-empty">暂无进行中货单</div>
            ) : (
              activeContracts.map((c) => {
                const pickupCheck =
                  c.status === 'ready_for_pickup'
                    ? findContractTargetConsist(state, c)
                    : null;
                const breakdown = getContractBreakdown(state, c);
                const summary = getContractLiveSummary(state, c.id);
                const colorHex = summary?.colorHex ?? getContractColorTag(c.id);
                const isFocused = focusedContractId === c.id;
                const isHovered = hoveredContractId === c.id;
                const linkedTrainConsistIds = new Set(
                  (summary?.linkedTrains ?? [])
                    .map((tr) => tr.consistId)
                    .filter((id): id is string => Boolean(id))
                );
                const extraYardConsists = (summary?.locatedConsists ?? []).filter(
                  (loc) => !linkedTrainConsistIds.has(loc.consistId)
                );

                return (
                  <div
                    key={c.id}
                    className={`ym-contract-card status-${c.status}${isFocused ? ' is-focused' : ''}${isHovered ? ' is-hovered' : ''}`}
                    style={{ borderLeftColor: colorHex }}
                    onMouseEnter={() => onHoverContract(c.id)}
                    onMouseLeave={() => onHoverContract(null)}
                    onClick={() => onToggleFocusContract(c.id)}
                  >
                    <div className="ym-contract-top">
                      <div className="ym-contract-title-row">
                        <span
                          className="ym-ord-badge ym-num"
                          style={{
                            borderColor: colorHex,
                            color: colorHex,
                            backgroundColor: `${colorHex}1F`,
                          }}
                        >
                          {c.code}
                        </span>
                        <strong className="ym-contract-title">{c.title}</strong>
                      </div>
                      <span className="ym-num ym-muted">
                        {formatRemaining(c.deadlineSec, state.simTimeSec)}
                      </span>
                    </div>

                    <OrderDetails state={state} order={c} onAbandon={onAbandon} />
                    {summary &&
                      (summary.linkedTrains.length > 0 || extraYardConsists.length > 0) && (
                        <div className="ym-contract-links">
                          {summary.linkedTrains.map((tr) => (
                            <button
                              key={tr.noticeId}
                              type="button"
                              className="ym-link-chip ym-num"
                              title={
                                tr.consistId
                                  ? `定位至干线车次 ${tr.trainNumber}`
                                  : '切换至车次页查看'
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                if (tr.consistId) onFocusConsist(tr.consistId);
                                const row = [...board.present, ...board.future].find(s => s.notice?.id === tr.noticeId);
                                if (row) props.onSelectTrip(row.trip);
                                else setTab('trains');
                              }}
                            >
                              <span
                                className="ym-link-dot"
                                style={{ backgroundColor: colorHex }}
                              />
                              <span>
                                {tr.trainNumber} · {tr.etaOrStatus}
                              </span>
                            </button>
                          ))}
                          {extraYardConsists.map((loc) => (
                            <button
                              key={loc.consistId}
                              type="button"
                              className="ym-link-chip ym-num"
                              title={`定位至 ${loc.consistName}（${loc.trackCode}）`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onFocusConsist(loc.consistId);
                              }}
                            >
                              <span
                                className="ym-link-dot"
                                style={{ backgroundColor: colorHex }}
                              />
                              <span>
                                {loc.leadCarLabel} · {loc.carCount}节 @ {loc.trackCode}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                    <div className="ym-contract-meta ym-num">
                      <span>
                        {c.status === 'ready_for_pickup'
                          ? `${c.carCount}节 · 待编至到发线`
                          : `${c.carCount}节 · ${c.flow === 'transit_reblock' ? '直接改编' : breakdown.length > 1 ? '混编分拣' : c.kind === 'outbound' ? '外发装车' : `目标 ${getEdgeCode(state.map, c.targetPlatformEdgeId)}`}`}
                      </span>
                      <span className="ym-reward">¥{c.baseReward.toLocaleString()}</span>
                    </div>
                    <div className="ym-progress-bar">
                      <div
                        className="ym-progress-fill"
                        style={{
                          width: `${Math.round(c.loadingProgress * 100)}%`,
                          backgroundColor: colorHex,
                        }}
                      />
                    </div>
                    {summary?.nextActionHint && (
                      <div
                        className="ym-contract-hint"
                        style={{ borderLeftColor: colorHex }}
                      >
                        {summary.nextActionHint}
                      </div>
                    )}
                    {breakdown.length > 0 && (
                      <div className="ym-platform-pills">
                        {breakdown.map((g) => (
                          <button
                            key={g.platformEdgeId}
                            type="button"
                            className={`ym-platform-pill ym-num ${g.done >= g.total && g.total > 0 ? 'done' : ''}`}
                            title={`点击定位至 ${g.platformCode}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onFocusEdge(g.platformEdgeId);
                            }}
                          >
                            {g.platformCode} {g.done}/{g.total}
                            {g.done >= g.total && g.total > 0 ? '✓' : ''}
                          </button>
                        ))}
                      </div>
                    )}
                    {c.hazmatWarning && (
                      <div className="ym-wrong-plat-hint">⚠ {c.hazmatWarning}</div>
                    )}
                    {c.status === 'ready_for_pickup' && (
                      <button
                        className="ym-btn ym-btn-primary ym-btn-sm"
                        disabled={Boolean(c.pickupCalled) || !pickupCheck?.consist}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCallPickup(c.id);
                        }}
                      >
                        {c.pickupCalled
                          ? '已呼叫干线提货'
                          : !pickupCheck?.consist
                            ? pickupCheck?.reason ?? '等待就绪'
                            : '呼叫干线提货'}
                      </button>
                    )}
                  </div>
                );
              })
            )}

          </div>
          <div className="ym-open-orders">
            <div className="ym-block-title">
              可接取 ({availableContracts.length})
          </div>
          {availableContracts.map((c) => (
            <div key={c.id} className="ym-contract-card available" onClick={() => onToggleFocusContract(c.id)}
              onMouseEnter={() => onHoverContract(c.id)} onMouseLeave={() => onHoverContract(null)}>
              <div className="ym-contract-top">
                <strong>{c.code} · {c.title}</strong>
                <span className="ym-reward ym-num">{money(c.baseReward + (c.surcharge ?? 0))}</span>
              </div>
              <div className="ym-order-line"><b>{c.flow ? flowNames[c.flow] : '既有委托'}</b>
                <span>{c.shipper}</span></div>
              <BlockOrderStrip state={state} order={c} />
              <div className="ym-contract-meta ym-num">
                <span>{c.carCount} 节 · {c.billedTons ?? '—'} t · {c.flow === 'transit_reblock' ? '跨向' :
                  c.flow === 'mixed_manifest' ? '分送' : c.kind === 'inbound' ? '重进空返' : '空进重返'}</span>
                <span>{Math.round(c.windowDurationSec / 60)} 分钟</span>
              </div>
              <button
                className="ym-btn ym-btn-sm ym-btn-primary"
                onClick={(e) => { e.stopPropagation(); onAcceptContract(c.id); }}
              >
                接单
              </button>
            </div>
          ))}
          </div>
          </>}
        </div>
      )}

      {tab === 'trains' && (
        <TrainDesk {...props} yardEdges={yardEdges} exits={exitPortalOptions} renderStrip={renderVehicleStrip} />
      )}

      {/* TAB 4: LOGS */}
      {tab === 'logs' && (
        <div className="ym-block">
          <button
            type="button"
            className="ym-btn ym-btn-xs ym-btn-ghost"
            style={{ width: '100%', marginBottom: 4 }}
            onClick={() => setShowGuide((v) => !v)}
          >
            {showGuide ? '隐藏操作提示' : '查看操作提示'}
          </button>
          {showGuide && (
            <div className="ym-guide-box">
              <div>• 左键道岔/信号机直接扳动；滚轮缩放，中键/右键拖图</div>
              <div>• 底部雷达点击或拖拽可快速跳转全站视角</div>
              <div>• F9 调试台可刷过路测试车、快存快读与回退 15s</div>
            </div>
          )}
          <div className="ym-log-list">
            {state.logs.slice(0, 40).map((entry) => (
              <div key={entry.id} className={`ym-log-row level-${entry.level}`}>
                <span className="ym-log-time ym-num">
                  {String(Math.floor(entry.timeSec / 60) % 60).padStart(2, '0')}:
                  {String(Math.floor(entry.timeSec) % 60).padStart(2, '0')}
                </span>
                <span>{entry.message}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      </div>
      <footer className="ym-desk-footer">
        <span>已发车 {state.dispatchedCount} 列　·　净收益 {money(state.economy?.netIncome ?? 0)}</span>
        <button onClick={() => setTab('ledger')}>经营账本　›</button>
      </footer>
    </aside>
  );
};
