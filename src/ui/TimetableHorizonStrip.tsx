import { useEffect, useRef, useState } from 'react';
import {
  type ExternalTrainNotice, type SimState, type Trip,
  delayGraceSec, getEdgeCode, gtfsTime, resolvePortalConnection,
} from '../core';
import { placeTrips, type DispatchBoard, type Service } from './dispatchBoard';
import './timetable.css';

export function direction(state: SimState, trip: Trip) {
  const label = (id: string) => {
    const p = resolvePortalConnection(state.map, id);
    if (!p) return id;
    if (state.map.trafficProfile?.clockface === 'kansai') {
      if (p.edge.code === 'SH1') return '塩浜';
      return p.edge.code === 'M8' ? '南口' : '北口';
    }
    return p.direction === 'west' ? '西口' : '东口';
  };
  return label(trip.entryPortalNodeId) + '→' + label(trip.exitPortalNodeId);
}

function activity(trip: Trip, notice?: ExternalTrainNotice) {
  if (trip.route.serviceClass !== 'mainline_freight') {
    return trip.stopTimes[1].stopBehavior === 'platform_dwell' ? '停' : '通';
  }
  return notice?.kind === 'inbound_dropoff' ? '甩' : notice?.kind === 'outbound_pickup' ? '提' : '货';
}

export function TripInfo({ state, trip, notice }: {
  state: SimState; trip: Trip; notice?: ExternalTrainNotice;
}) {
  const stop = trip.stopTimes[1];
  const platform = notice?.platformEdgeId ?? stop.preferredPlatformEdgeId;
  const dwell = stop.stopBehavior === 'platform_dwell';
  const elapsed = Math.min(stop.minDwellSec, Math.floor(state.simTimeSec - (notice?.actualArrivalSec ?? state.simTimeSec)));
  const delay = notice?.delaySec ?? 0;
  return (
    <div className="ym-trip-info">
      {!notice && <div className="ym-service-line">
        <strong>{trip.trainNumber}</strong><span>{direction(state, trip)}</span>
      </div>}
      <div>
        <span>{platform ? getEdgeCode(state.map, platform) : '正线'} · {dwell ? '停靠' : '通过'}</span>
        {notice && <b className={delay > delayGraceSec ? 'late' : ''}>
          {delay > delayGraceSec ? '晚点 +' + delay + 's' : '准点'}
          {notice.delayPenalty ? '　−¥' + notice.delayPenalty.toLocaleString() : ''}
        </b>}
      </div>
      <div className="ym-schedule">
        <span>进站 <time>{gtfsTime(trip.scheduledEntrySec)}</time></span>
        <span>出站 <time>{gtfsTime(trip.scheduledExitSec)}</time></span>
        {dwell && <>
          <span>到台 <time>{gtfsTime(stop.scheduledArrivalSec)}</time></span>
          <span>发车 <time>{gtfsTime(stop.scheduledDepartureSec)}</time></span>
        </>}
      </div>
      {dwell && notice?.actualArrivalSec != null && notice.actualDepartureSec == null && <>
        <div>{elapsed >= stop.minDwellSec ? '候发' : '上下客'}　{elapsed} / {stop.minDwellSec} s</div>
        <progress value={elapsed} max={stop.minDwellSec} aria-label="上下客进度" />
      </>}
    </div>
  );
}

export function TimetableHorizonStrip({ state, board, onHover, onSelect }: {
  state: SimState; board: DispatchBoard;
  onHover: (trip: Trip | null) => void; onSelect: (trip: Trip) => void;
}) {
  const [folded, setFolded] = useState(() => window.innerHeight <= 620);
  useEffect(() => {
    const short = window.matchMedia('(max-height: 620px)');
    const change = () => setFolded(short.matches);
    short.addEventListener('change', change);
    return () => short.removeEventListener('change', change);
  }, []);
  const [width, setWidth] = useState(1000);
  const track = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!track.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(track.current);
    return () => observer.disconnect();
  }, []);
  const { future, alerts } = board;
  const places = placeTrips(future, state.simTimeSec, width);
  const lanes = Math.min(2, Math.max(1, ...places.map(p => p.lane + 1)));
  const extra = places.filter(p => p.lane >= 2).map(p => p.service);
  const select = (trip: Trip) => {
    document.getElementById('ym-trips-more')?.hidePopover();
    onHover(null);
    onSelect(trip);
  };
  const details = ({ trip, notice, conflict }: Service) => {
    const edge = trip.stopTimes[1].preferredPlatformEdgeId;
    return direction(state, trip) + ' · ' + activity(trip, notice) +
      (edge ? ' ' + getEdgeCode(state.map, edge) : '') + (conflict ? ' · 咽喉冲突' : '');
  };
  const first = future[0]?.trip;
  return (
    <section className="ym-horizon" aria-label="未来十五分钟运行图">
      <button type="button" className="ym-horizon-fold" aria-expanded={!folded}
        onClick={() => { setFolded(!folded); onHover(null); }}>
        到发预告 {folded ? '▸' : '▾'}{!folded && <span>未来 15 分钟</span>}
      </button>
      <div ref={track} className="ym-time-grid">
        {folded ? first ? <button className="ym-next-trip" onClick={() => select(first)}>
          {gtfsTime(first.scheduledEntrySec)}　{first.trainNumber}　{details(future[0])}
        </button> : <small>未来 15 分钟暂无班次</small> : <>
          <div className="ym-time-rule">
            {Array.from({ length: 16 }, (_, i) => <span key={i}>{i % 3 ? '' : i ? '+' + i + 'm' : '现在'}</span>)}
          </div>
          <div className="ym-time-lanes" style={{ height: lanes * 42 }}>
            {places.filter(p => p.lane < 2).map(({ service, x, left, lane, size }) => {
              const { trip, conflict } = service;
              return <button type="button" key={trip.tripId} title={trip.trainNumber + ' · ' + details(service)}
                className={['ym-trip-tag', trip.route.serviceClass, conflict ? 'conflict' : ''].join(' ')}
                style={{ top: lane * 42, left, width: size }}
                onFocus={() => onHover(trip)} onBlur={() => onHover(null)}
                onMouseEnter={() => onHover(trip)} onMouseLeave={() => onHover(null)}
                onClick={() => select(trip)}>
                <i style={{ left: x - left, top: -lane * 42 }} />
                <strong><time>{gtfsTime(trip.scheduledEntrySec)}</time> {trip.trainNumber}</strong>
                <span>{details(service)}</span>
              </button>;
            })}
            {!first && <small>窗口内暂无班次</small>}
          </div>
        </>}
      </div>
      {(alerts.length > 0 || (!folded && extra.length > 0)) && <>
        <button className="ym-more-trips" popoverTarget="ym-trips-more">
          {alerts.length > 0 && <b>预警 {alerts.length}</b>}
          {!folded && extra.length > 0 && <span>另 {extra.length} 列 ▾</span>}
        </button>
        <div id="ym-trips-more" popover="auto">
          {[...new Set([...alerts, ...extra])].map(s => <button key={s.trip.tripId} onClick={() => select(s.trip)}>
            {s.trip.trainNumber}　{gtfsTime(s.trip.scheduledEntrySec)}　{details(s)}
            {s.notice?.delayPenalty ? ' · 晚点 +' + s.notice.delaySec + 's · −¥' + s.notice.delayPenalty : ''}
          </button>)}
        </div>
      </>}
    </section>
  );
}
