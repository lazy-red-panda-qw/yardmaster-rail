import { BlockOrderStrip } from './BlockOrderStrip';
import { useState } from 'react';
import {
  LEDGER_LIMIT,
  getSpottingZones, ledgerLabels, flowNames, getEdgeCode, TRANSFER_OWNER,
  type FreightContract, type SimState, type Account,
} from '../core';

export const money = (value: number) => '¥' + value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

const revenue: Account[] = ['freightRevenue', 'onTimeBonus', 'surcharge', 'transitFee', 'blockOrderBonus'];
const costs: Account[] = ['demurrageCost', 'impactDamageCost', 'fleetOperatingCost', 'lateCost', 'recoveryCost', 'derailerRecoveryCost', 'wheelWearCost', 'reclassificationCost', 'mainlineDelayPenalty'];

function duration(seconds: number) {
  const t = Math.max(0, Math.ceil(seconds));
  return Math.floor(t / 60) + '分' + String(t % 60).padStart(2, '0') + '秒';
}

interface Props {
  state: SimState;
  onFocusEdge: (id: string) => void;
  onToggleFocusContract: (id: string) => void;
}

export function EconomyPanel({ state, onFocusEdge, onToggleFocusContract }: Props) {
  const ledger = state.economy!;
  const places = [...getSpottingZones(state.map).values()];
  return <div className="ym-economy">
    <div className="ym-balance">
      <div><span>累计经营净收益</span><strong className={ledger.netIncome < 0 ? 'cost' : 'gain'}>
        {money(ledger.netIncome)}
      </strong></div>
      <div><small>经营收入</small><b>{money(revenue.reduce((s, k) => s + ledger.totals[k], 0))}</b></div>
      <div><small>费用与赔付</small><b>{money(costs.reduce((s, k) => s + ledger.totals[k], 0))}</b></div>
    </div>
    <div className="ym-block-title">驻站货主</div>
    {ledger.shippers.map((owner) => {
      const orders = state.contracts.filter((o) => o.shipperIds?.includes(owner.id) &&
        o.status !== 'completed' && o.status !== 'cancelled');
      const order = orders.find((o) => o.status !== 'available') ?? orders[0];
      const zones = places.filter((p) => p.shipper === owner.id);
      return <div key={owner.id} className="ym-owner">
        <button type="button" disabled={!order && !zones.length}
          title={order ? '聚焦 ' + order.code : '定位装卸区'}
          onClick={() => order ? onToggleFocusContract(order.id) : onFocusEdge(zones[0].edgeId)}>
          <strong>{owner.id}</strong><b>Tier {owner.tier}</b><span>{owner.reputation} / 100</span>
        </button>
        <div className="ym-reputation"><i style={{ width: owner.reputation + '%' }} /></div>
        <div className="ym-owner-links">
          {zones.map((z) => <button key={z.edgeId} onClick={() => onFocusEdge(z.edgeId)}>
            {getEdgeCode(state.map, z.edgeId)} · {z.parallelCars} 位
          </button>)}
          {owner.id === TRANSFER_OWNER && <small>直接改编</small>}
          {orders.filter((o) => o.status !== 'available').map((o) =>
            <button key={o.id} onClick={() => onToggleFocusContract(o.id)}>{o.code}</button>)}
          <small>履约 {owner.delivered}</small>
        </div>
      </div>;
    })}
    <div className="ym-block-title">分类损益</div>
    {[...revenue, ...costs].map((account) => <div key={account} className="ym-book-line">
      <span>{ledgerLabels[account]}</span>
      <b className={ledger.totals[account] ? revenue.includes(account) ? 'gain' : 'cost' : ''}>
        {money(ledger.totals[account])}
      </b>
    </div>)}
    <p className="ym-book-note">日租 {money(ledger.rentalCost)} · 燃油 {money(ledger.fuelCost)}<br/>
      牵引耗能 {ledger.tractionKwh.toFixed(2)} kWh · 购置与升级单列资金变动</p>
    <div className="ym-block-title">近期流水 · {ledger.entries.length} / {LEDGER_LIMIT}</div>
    {!ledger.entries.length && <div className="ym-empty">暂无收支</div>}
    {ledger.entries.map((entry, i) => <div key={i} className="ym-book-line">
      <span>{ledgerLabels[entry.account]}<small>{duration(entry.at)} · {entry.label}</small></span>
      <b className={entry.amount < 0 ? 'cost' : 'gain'}>{money(entry.amount)}</b>
    </div>)}
  </div>;
}

export function OrderDetails({ state, order, onAbandon }: {
  state: SimState; order: FreightContract; onAbandon: (id: string) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const cars = state.consists.flatMap((c) => c.dispatched ? [] :
    c.vehicles.filter((v) => v.contractId === order.id));
  const left = (order.handshakeSec ?? 0) + (order.freeTimeSec ?? 0) - state.simTimeSec;
  const canCancel = !order.pickupCalled && !state.externalTrains.some((t) => t.contractId === order.id && t.status === 'active');
  return <div className="ym-order-detail">
    <div className="ym-order-line"><b>{order.flow ? flowNames[order.flow] : '既有委托'}</b>
      <span>{order.shipperIds?.join(' / ')}</span></div>
    <BlockOrderStrip state={state} order={order} />
    {order.handshakeSec !== undefined && <div className={'ym-order-line ' + (left < 120 ? 'cost' : '')}>
      <span>{left > 0 ? '免租剩余 ' + duration(left) : '车时计费中'}</span>
      <span title={money(order.demurrageRate ?? 0) + ' / 车时'}>滞留 {money(order.demurrageCost ?? 0)}</span>
    </div>}
    {!!order.impactDamageCost && <div className="cost">冲撞赔付 {money(order.impactDamageCost)}</div>}
    <div className="ym-order-line"><span>准点 +{money(order.onTimeBonus)}</span>
      <span>附加 +{money(order.surcharge ?? 0)}</span></div>
    {!!cars.length && <details onClick={(event) => event.stopPropagation()}>
      <summary>逐车作业 · {cars.filter((v) => v.cargoLoaded).length} 重 / {cars.filter((v) => !v.cargoLoaded).length} 空</summary>
      {cars.map((v) => <div key={v.id} className="ym-order-car">
        <span>{v.code}</span>
        <span>{v.cargoLoaded ? '重' : '空'} {v.massTons?.toFixed(1)}t</span>
        <span>{v.service === 'transfer' ? '中转' : v.service === 'buffer' ? '隔离' :
          (v.destinationHint ?? '—') + (v.service === 'load' ? '装' : '卸')}</span>
        <span className={v.servicing ? 'gain' : ''}>{Math.floor((v.loadingProgress ?? 0) * 100)}%</span>
      </div>)}
    </details>}
    {canCancel && <div className="ym-owner-links" onClick={(event) => event.stopPropagation()}>
      {confirm ? <>
        <button className="cost" onClick={() => onAbandon(order.id)}>确认弃单 −{money(order.latePenalty)} · 信誉 −15</button>
        <button onClick={() => setConfirm(false)}>返回</button>
      </> : <button onClick={() => setConfirm(true)}>弃单</button>}
    </div>}
  </div>;
}
