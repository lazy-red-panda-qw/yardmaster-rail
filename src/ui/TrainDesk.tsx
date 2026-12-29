import React, { useLayoutEffect, useRef } from 'react';
import {
  dispatchReason, externalWorkLabel, getEdgeCode, gtfsTime, listPortalConnections, pickupPrecheck,
  resolvePortalConnection, type SimState, type Trip, type Consist,
} from '../core';
import { IconFollow, IconHold, IconLocate, IconRoute } from './Icons';
import type { InspectorPanelProps } from './InspectorPanel';
import { BrakePanel } from './BrakePanel';
import { AI_STATE_LABELS } from './ShunterPanel';
import { direction, TripInfo } from './TimetableHorizonStrip';
import type { Service } from './dispatchBoard';

interface PickupSelectorProps {
  check: ReturnType<typeof pickupPrecheck>;
  value: 'auto' | 'west' | 'east';
  onChange: (side: PickupSelectorProps['value']) => void;
}

export function PickupSelector({ check, value, onChange }: PickupSelectorProps) {
  return (
    <div className="ym-seg-row" style={{ marginTop: 4 }}>
      {([['auto', '自动'], ['west', '挂西端'], ['east', '挂东端']] as const).map(([side, label]) => {
        const reason = side === 'auto' ? undefined :
          check.ends ? check.ends[side].reason : check.reason;
        return (
          <button
            key={side}
            type="button"
            disabled={Boolean(reason)}
            title={reason}
            className={value === side ? 'active' : ''}
            onClick={() => onChange(side)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

type Props = Pick<InspectorPanelProps,
  'state' | 'board' | 'onSelectTrip' | 'onFocusEdge' | 'onFocusConsist' | 'onToggleFollowConsist' |
  'onToggleHoldSignal' | 'onGrantClearance' | 'followedConsistId' | 'onRerouteExternal' |
  'onSetConsistRoute' | 'onForceRerouteExternal' | 'onHoverContract' | 'onToggleFocusContract' |
  'focusedContractId'> & {
    yardEdges: SimState['map']['edges'];
    exits: ReturnType<typeof listPortalConnections>;
    renderStrip: (consist: Consist) => React.ReactNode;
  };

function target({ trip, notice }: Service) {
  return notice?.targetYardEdgeId ?? notice?.platformEdgeId ?? trip.stopTimes[1].preferredPlatformEdgeId;
}

function statusOf({ notice, status }: Service) {
  if (!notice || !status) return '计划';
  const { waiting, live, reason } = status;
  if (waiting) return reason ? '等待处理' : '待放行';
  if (live?.holdSignal) return '扣车';
  if (live?.externalMission?.phase === 'servicing' || live?.externalMission?.awaitingHazmatFix) {
    return externalWorkLabel(live.externalMission);
  }
  if (live) return AI_STATE_LABELS[live.aiState];
  return notice.admissionHoldReason ? '站外待进' : '待进站';
}

function passengerTime(state: SimState, trip: Trip) {
  const remaining = Math.ceil(trip.scheduledEntrySec - state.simTimeSec);
  return (remaining >= 60 ? Math.floor(remaining / 60) + ' 分 ' : '') +
    (remaining % 60 ? remaining % 60 + ' 秒' : '') + '后进站';
}

function Ticket({ service, panel }: { service: Service; panel: Props }) {
  const { state, yardEdges, exits, onRerouteExternal, onFocusEdge } = panel;
  const { trip, notice: t } = service;
  const status = service.status;
  const edge = target(service);
  const track = edge ? getEdgeCode(state.map, edge) : '正线';
  const entry = t?.entryPortalNodeId ?? trip.entryPortalNodeId;
  const exit = t?.exitPortalNodeId ?? trip.exitPortalNodeId;
  const portal = (id: string) => resolvePortalConnection(state.map, id)?.label ?? id;
  const order = t?.contractId && state.contracts.find(c => c.id === t.contractId);
  const cars = t?.carSpecs ?? (order ? order.carSpecs : undefined);
  const summary = cars?.map(c => c.codePrefix + ' × ' + c.count).join(' · ');
  const manifest = summary && order ? order.title + ' · ' + summary : summary;
  const label = t?.kind === 'inbound_dropoff' ? '到达甩车' : t?.kind === 'outbound_pickup' ? '出发提货' :
    trip.stopTimes[1].stopBehavior === 'platform_dwell' ? '停车办客' : '正线通过';
  return <article className="ym-ticket" data-selected="true">
    <div className="ym-ticket-head">
      <div><small>{label}</small><strong>{trip.trainNumber}</strong></div>
      <div>
        <small>{status?.editable ? '更换股道' : '计划股道'}</small>
        {t && status?.editable ? <select aria-label={t.trainNumber + ' 到发线'}
          value={edge ?? ''} onChange={e => onRerouteExternal(t.id, { targetYardEdgeId: e.target.value })}>
          {!edge && <option value="" disabled>待定</option>}
          {yardEdges.map(e => <option key={e.id} value={e.id}>{e.code}</option>)}
        </select> : edge ? <button onClick={() => onFocusEdge(edge)}>{track}</button> : <b>{track}</b>}
      </div>
    </div>
    <div className="ym-ticket-path">
      <span>{portal(entry)}</span><i aria-hidden="true"><span /></i>
      {t && (status?.editable || status?.waiting) ?
        <select aria-label={t.trainNumber + ' 出站口'} value={exit}
          onChange={e => onRerouteExternal(t.id, { exitPortalNodeId: e.target.value })}>
          {exits.map(p => <option key={p.nodeId} value={p.nodeId}>{p.label}</option>)}
        </select> : <span>{portal(exit)}</span>}
    </div>
    <footer>
      <span title={manifest}>{manifest || (status?.live ? status.live.vehicles.length + ' 节' : direction(state, trip))}</span>
      {order ? <button aria-pressed={panel.focusedContractId === order.id} title="高亮关联运单"
        onMouseEnter={() => panel.onHoverContract(order.id)} onMouseLeave={() => panel.onHoverContract(null)}
        onClick={() => panel.onToggleFocusContract(order.id)}>{order.code}　›</button>
        : <time>{gtfsTime(trip.scheduledEntrySec)} 进站</time>}
    </footer>
  </article>;
}

function LiveButtons({ live, panel, label = '' }: { live: Consist; panel: Props; label?: string }) {
  return <>
    <button title={'定位' + label} onClick={() => panel.onFocusConsist(live.id)}><IconLocate /></button>
    <button title={'跟随' + label} aria-pressed={panel.followedConsistId === live.id}
      onClick={() => panel.onToggleFollowConsist(live.id)}><IconFollow /></button>
    <button title={(live.holdSignal ? '解扣' : '扣车') + label} aria-pressed={!!live.holdSignal}
      onClick={() => panel.onToggleHoldSignal(live.id)}><IconHold /></button>
  </>;
}

function ServiceActions({ panel, service }: { panel: Props; service: Service }) {
  const { state, onFocusConsist, onFocusEdge, onGrantClearance, onRerouteExternal } = panel;
  const { trip, notice: t } = service;
  const edge = target(service);
  const status = service.status;
  const { live, waiting, block, pickup, reason, canGrant } = status ?? {};
  const blockingId = block?.blockingConsistId;
  const blocker = blockingId && state.externalTrains.find(n => n.consistId === blockingId);
  const entrance = t && resolvePortalConnection(state.map, t.entryPortalNodeId);
  const occupied = blockingId && entrance && state.consists.find(c => c.id === blockingId &&
    (c.portalExit?.portalNodeId === t?.entryPortalNodeId || c.chain.some(segment => segment.edgeId === entrance.edgeId)));
  const mission = live?.externalMission;
  const bufferWait = mission?.awaitingHazmatFix;
  const deadlock = live && state.activeDeadlocks?.some(d => d.consistIds.includes(live.id));
  const waitingRoute = live?.aiState === 'waiting_signal' || live?.aiState === 'waiting_switch';
  const bypass = live && !bufferWait && !mission?.platformStop && (deadlock || waitingRoute ||
    live.aiState === 'waiting_obstacle' || (live.routeWaitSec ?? 0) >= 6 || live.arsBlockReason);
  return <section className="ym-action-card" data-blocked={!!reason}>
    <header><strong>{waiting ? canGrant ? '可以放行' : blockingId ? '等待入口出清' : '放行受阻' :
      statusOf(service)}</strong>
      {edge && <button onClick={() => onFocusEdge(edge)} title="定位计划股道">
        <IconLocate /> {getEdgeCode(state.map, edge)}
      </button>}</header>
    {pickup && t && status && <PickupSelector check={pickup} value={status.end}
      onChange={preferredCoupleEnd => onRerouteExternal(t.id, { preferredCoupleEnd })} />}
    {reason && <p role="status" title={reason}>{occupied && blocker && !pickup?.reason ?
      blocker.trainNumber + ' 正占用' + entrance.label + '入口。出清后复核股道再放行。' : reason}</p>}
    {blocker && !occupied && !reason?.includes(blocker.trainNumber) && <p>相关车次　{blocker.trainNumber}</p>}
    {!waiting && !live && t?.admissionHoldReason && <p>{t.admissionHoldReason}</p>}
    {service.conflict && <p>咽喉占用或进路冲突</p>}
    {deadlock && <p>处于等待死锁环中，请重算避让或退清咽喉。</p>}
    {bufferWait ? <p>{mission.hazmatBlockedReason}</p> : live?.waitReason && <p>{live.waitReason}</p>}
    {live?.pbs?.reason ? <p>PBS · {dispatchReason(live.pbs.reason)} · {live.pbs.reason}</p> :
      live?.arsBlockReason && <p>自动排路暂缓 · {live.arsBlockReason}</p>}
    {live && <div className="ym-train-ops">
      <span>{getEdgeCode(state.map, live.chain[0].edgeId)}　{(Math.abs(live.speed) * 3.6).toFixed(1)} km/h</span>
      <LiveButtons live={live} panel={panel} />
    </div>}
    {waiting && canGrant && <p>核对进站方向和计划股道后放行。</p>}
    {t && waiting && <div className="ym-grant">
      {blockingId && <button className="ym-btn ym-btn-primary" onClick={() => onFocusConsist(blockingId)}>
        定位占用车{blocker ? ' · ' + blocker.trainNumber : ''}
      </button>}
      <button className={'ym-btn' + (canGrant ? ' ym-btn-primary' : '')} disabled={!canGrant} title={reason}
        onClick={() => onGrantClearance(t.id)}>放行进站</button>
    </div>}
    {live && waitingRoute && live.activeRoute && state.interlockingMode === 'stage2_interlocking' &&
      <button className="ym-btn ym-btn-primary" onClick={() => panel.onSetConsistRoute(live.id)}>
        <IconRoute /> 一键排路
      </button>}
    {live && bypass && <button className="ym-btn ym-btn-reroute-emergency"
      onClick={() => panel.onForceRerouteExternal(live.id)}>重算避让路径</button>}
    {(!t || t.isPassenger || (!live && !waiting)) && <TripInfo state={state} trip={trip} notice={t} />}
    {live && !t?.isPassenger && <BrakePanel state={state} train={live} />}
    {live && <details><summary>编组　{live.vehicles.length} 节</summary>{panel.renderStrip(live)}</details>}
  </section>;
}

export function TrainDesk(panel: Props) {
  const { state, board, onSelectTrip } = panel;
  const root = useRef<HTMLDivElement>(null);
  const { present, future, nextPassenger, selected } = board;
  useLayoutEffect(() => {
    const body = root.current?.parentElement;
    if (body) body.scrollTop = 0;
  }, [selected?.trip.tripId]);
  const deferred = state.serviceClock?.deferredFreight;
  const renderRow = (s: Service) => {
    const { trip, notice } = s;
    const status = s.status;
    const edge = target(s);
    const chosen = selected === s;
    const live = status?.live;
    return <div className="ym-service-row" data-chosen={chosen} key={trip.tripId}>
      <button aria-pressed={chosen} onClick={() => onSelectTrip(trip)}>
        <strong>{trip.trainNumber}</strong>
        <span>{s.conflict ? '咽喉冲突' : statusOf(s)}</span>
        <span>{direction(state, trip)}　{edge && getEdgeCode(state.map, edge)}</span>
        <span>{notice?.delayPenalty ? '晚点 +' + notice.delaySec + 's' : status?.waiting ? '待授权' : status?.live ?
          getEdgeCode(state.map, status.live.chain[0].edgeId) + ' · ' + (Math.abs(status.live.speed) * 3.6).toFixed(1) + ' km/h'
          : gtfsTime(trip.scheduledEntrySec)}</span>
      </button>
      {!chosen && notice && status?.canGrant && <button className="ym-btn" aria-label={trip.trainNumber + ' 放行进站'}
        onClick={() => panel.onGrantClearance(notice.id)}>放行</button>}
      {!chosen && live && <LiveButtons panel={panel} live={live} label={' ' + trip.trainNumber} />}
    </div>;
  };
  const waiting = present.filter(s => s.notice?.status === 'awaiting_clearance').length;
  return <div className="ym-desk" ref={root}>
    {selected && <>
      <div className="ym-desk-ticket">
        <div className="ym-service-section">作业票 <span>{selected.status?.waiting ? '待放行 ' + waiting + ' 列' : selected.status?.live ? '运行详情' : '到发计划'}</span></div>
        <Ticket panel={panel} service={selected} />
      </div>
      <ServiceActions panel={panel} service={selected} key={selected.trip.tripId} />
    </>}
    <div className="ym-service-list">
      <div className="ym-service-section">现场车次 <span>{present.length} 列 · {waiting} 待放行</span></div>
      {deferred && <div className="ym-wait-banner">{deferred.reason} · 顺延 {deferred.count} 列</div>}
      {present.length ? present.map(renderRow) : <div className="ym-empty">暂无待放行或在途车次</div>}
    </div>
    <div className="ym-service-list ym-upcoming">
      {nextPassenger && <>
        <div className="ym-service-section">下一趟客车 <span>{passengerTime(state, nextPassenger.trip)}</span></div>
        {renderRow(nextPassenger)}
      </>}
      {(future.length > Number(!!nextPassenger) || !future.length) &&
        <div className="ym-service-section">后续到发 <span>未来 15 分钟</span></div>}
      {future.length ? future.filter(s => s !== nextPassenger).map(renderRow) :
        <div className="ym-empty">窗口内暂无班次</div>}
    </div>
  </div>;
}
