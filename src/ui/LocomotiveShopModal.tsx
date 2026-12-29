import React, { useState } from 'react';
import { DepotProfile } from './DepotProfile';
import {
  PurchaseShunterParams,
  PurchasableShunterSpec,
  SimState,
  findSafeShunterSpawnTracks,
  getEdgeCode,
  getPlayerShunters,
  getPurchasableShunters,
  getRetireEligibility,
  getShunterDisplayCode,
  SHUNTER_RETIRE_REFUND_RATE,
  getSuggestedZonePresets,
} from '../core';

interface LocomotiveShopModalProps {
  state: SimState;
  onClose: () => void;
  onSell: (consistId: string) => void;
  onPurchase: (params: PurchaseShunterParams) => void;
}

function SaleList({ state, onSell }: Pick<LocomotiveShopModalProps, 'state' | 'onSell'>) {
  const [pending, setPending] = useState<string | null>(null);
  const fleet = getPlayerShunters(state);
  const { models } = getPurchasableShunters(state);
  const rows = fleet.map(c => {
    const loco = c.vehicles.find(v => v.isLocomotive)!;
    const model = models.find(m => m.modelId === loco.modelId);
    const name = loco.modelId === 'SW-07' ? '紧凑型工矿调机' : model?.name ?? loco.modelId ?? c.name;
    return {
      id: c.id, name, code: getShunterDisplayCode(c),
      track: getEdgeCode(state.map, c.chain[0].edgeId),
      ...getRetireEligibility(state, c.id),
    };
  });
  const selected = rows.find(row => row.id === pending && row.eligible);
  return (
    <>
      <div className="ym-shop-body">
        <div className="ym-shop-subtitle">
          按购入价的 {SHUNTER_RETIRE_REFUND_RATE * 100}% 出售，初始车辆按估价计算。本站至少保留一台可用调机。
        </div>
        {rows.map(row => (
          <div key={row.id} className={`ym-sale-row ${selected === row ? 'selected' : ''}`}>
            <div>
              <strong className="ym-num">{row.code}</strong>
              <span>{row.name} · {row.track}</span>
              {row.reason && <small>{row.reason}</small>}
            </div>
            <b className="ym-num">¥{row.refundAmount.toLocaleString()}</b>
            <button type="button" className="ym-btn" disabled={!row.eligible}
              aria-label={`出售 ${row.code}`} onClick={() => setPending(row.id)}>
              出售
            </button>
          </div>
        ))}
      </div>
      {selected && (
        <div className="ym-shop-footer">
          <div className="ym-sale-confirm" role="status">
            出售 <strong>{selected.code}</strong>，到账 <strong>¥{selected.refundAmount.toLocaleString()}</strong>
            <small>出售后可用 ¥{Math.round(state.funds + selected.refundAmount).toLocaleString()}</small>
          </div>
          <div className="ym-shop-footer-actions">
            <button type="button" className="ym-btn" onClick={() => setPending(null)}>取消</button>
            <button type="button" className="ym-btn ym-btn-danger" onClick={() => {
              setPending(null);
              onSell(selected.id);
            }}>确认出售</button>
          </div>
        </div>
      )}
    </>
  );
}

export const LocomotiveShopModal: React.FC<LocomotiveShopModalProps> = ({
  state,
  onClose,
  onPurchase,
  onSell,
}) => {
  const [selling, setSelling] = useState(false);
  const { fleetCount, fleetCap, models, signalSystem } = getPurchasableShunters(state);
  const zonePresets = getSuggestedZonePresets(state.map);

  const [selectedModelId, setSelectedModelId] = useState<string>(
    models[0]?.modelId ?? ''
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>('');
  const [zoneLabel, setZoneLabel] = useState<string>(zonePresets[0] ?? '');

  const selectedModel: PurchasableShunterSpec | undefined =
    models.find((m) => m.modelId === selectedModelId) ?? models[0];

  // Always compute live safe tracks (never stale-memoize against mutable stateRef)
  const safeTracks = !selling && selectedModel
    ? findSafeShunterSpawnTracks(state, selectedModel.length, selectedModel.width, selectedModel.dimensions)
    : [];
  const effectiveEdgeId = safeTracks.some((t) => t.edgeId === selectedEdgeId)
    ? selectedEdgeId
    : safeTracks[0]?.edgeId ?? '';
  const chosenTrack = safeTracks.find((t) => t.edgeId === effectiveEdgeId) ?? null;

  const atFleetCap = fleetCount >= fleetCap;
  const canAfford = selectedModel ? state.funds >= selectedModel.cost : false;
  const canPurchase =
    Boolean(selectedModel) && !atFleetCap && canAfford && Boolean(chosenTrack);

  return (
    <div
      className="ym-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ym-modal ym-shop-modal" role="dialog" aria-label="机务段调机买卖">
        <div className="ym-modal-header">
          <div>
            <strong>机务段</strong>
            <span className="ym-modal-funds ym-num">
              可用 ¥{Math.round(state.funds).toLocaleString()}
            </span>
            <span className={`ym-shop-quota ym-num ${atFleetCap ? 'full' : ''}`}>
              当前编队 {fleetCount} / {fleetCap}
            </span>
          </div>
          <button type="button" className="ym-btn ym-btn-xs" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="ym-shop-modes">
          <button type="button" aria-pressed={!selling} onClick={() => setSelling(false)}>采购调机</button>
          <button type="button" aria-pressed={selling} onClick={() => setSelling(true)}>出售调机</button>
        </div>
        {selling ? <SaleList state={state} onSell={onSell} /> : (
          <>
            <div className="ym-shop-body">
              <div className="ym-shop-subtitle">
                <span>制式机务段：{signalSystem} · 交付前自动执行警冲标与 SAT 零碰撞核验</span>
              </div>

              <div className="ym-shop-grid">
                {models.map((m) => {
                  const isSelected = m.modelId === selectedModel?.modelId;
                  const affordable = state.funds >= m.cost;
                  return (
                    <button
                      key={m.modelId}
                      type="button"
                      className={`ym-shop-card ${isSelected ? 'selected' : ''} ${!affordable ? 'unaffordable' : ''}`}
                      onClick={() => setSelectedModelId(m.modelId)}
                    >
                      <div className="ym-shop-card-head">
                        <div className="ym-shop-card-title">
                          <strong>{m.name}</strong>
                          <span className="ym-shop-role">{m.roleTag}</span>
                        </div>
                        <span className={`ym-shop-price ym-num ${!affordable ? 'short' : ''}`}>
                          ¥{m.cost.toLocaleString()}
                        </span>
                      </div>

                      <div className="ym-shop-sil-wrap">
                        <DepotProfile model={m} />
                      </div>

                      <p className="ym-shop-desc">{m.description}</p>

                      <div className="ym-shop-specs ym-num">
                        <div>
                          <span className="k">{m.dimensions ? '钩距' : '车长'}</span>
                          <span className="v">{m.dimensions?.overCouplers ?? m.length.toFixed(1)} m</span>
                        </div>
                        <div>
                          <span className="k">极速</span>
                          <span className="v">{(m.maxSpeedMps * 3.6).toFixed(0)} km/h</span>
                        </div>
                        <div>
                          <span className="k">功率</span>
                          <span className="v">{m.powerKw.toLocaleString()} kW</span>
                        </div>
                        <div>
                          <span className="k">牵引</span>
                          <span className="v">{m.tractionClass}</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="ym-shop-delivery">
                <div className="ym-shop-field">
                  <label className="ym-shop-label">安全交付股道</label>
                  {safeTracks.length === 0 ? (
                    <div className="ym-shop-warn">
                      站场暂无空闲股道，请先腾出一条编组线
                    </div>
                  ) : (
                    <div className="ym-shop-track-row">
                      <span className="ym-shop-track-hint ym-num">
                        将安全交付至空闲股道：
                        <strong>[{chosenTrack?.trackCode}]</strong>
                        {chosenTrack ? `（有效长 ${chosenTrack.usableLengthM.toFixed(0)} m）` : ''}
                      </span>
                      <select
                        className="ym-select ym-shop-select"
                        value={effectiveEdgeId}
                        onChange={(e) => setSelectedEdgeId(e.target.value)}
                      >
                        {safeTracks.slice(0, 24).map((t) => (
                          <option key={t.edgeId} value={t.edgeId}>
                            [{t.trackCode}] {t.trackName} · 有效长 {t.usableLengthM.toFixed(0)}m
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="ym-shop-field">
                  <label className="ym-shop-label">初始分区标签（可选）</label>
                  <div className="ym-shop-zone-row">
                    <div className="ym-shop-presets">
                      {zonePresets.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={`ym-zone-chip ${zoneLabel === preset ? 'active' : ''}`}
                          onClick={() =>
                            setZoneLabel((prev) => (prev === preset ? '' : preset))
                          }
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      className="ym-shop-input"
                      maxLength={12}
                      placeholder="自定义标签…"
                      value={zoneLabel}
                      onChange={(e) => setZoneLabel(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="ym-shop-footer">
              <div className="ym-shop-footer-info">
                {atFleetCap ? (
                  <span className="ym-shop-err">已达本站编队上限 ({fleetCount}/{fleetCap})</span>
                ) : !selectedModel ? null : !canAfford ? (
                  <span className="ym-shop-err ym-num">
                    资金不足，还差 ¥{(selectedModel.cost - Math.round(state.funds)).toLocaleString()}
                  </span>
                ) : !chosenTrack ? (
                  <span className="ym-shop-err">请先腾出一条满足警冲标限界的安全空闲股道</span>
                ) : (
                  <span className="ym-muted ym-num">
                    已选：{selectedModel.name} · 支出 ¥{selectedModel.cost.toLocaleString()} → [{chosenTrack.trackCode}]
                  </span>
                )}
              </div>
              <div className="ym-shop-footer-actions">
                <button type="button" className="ym-btn" onClick={onClose}>
                  取消
                </button>
                <button
                  type="button"
                  className="ym-btn ym-btn-primary"
                  disabled={!canPurchase}
                  onClick={() => {
                    if (!selectedModel || !chosenTrack) return;
                    onPurchase({
                      modelId: selectedModel.modelId,
                      preferredEdgeId: chosenTrack.edgeId,
                      zoneLabel: zoneLabel.trim() || undefined,
                    });
                  }}
                >
                  确认采购并交付
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
