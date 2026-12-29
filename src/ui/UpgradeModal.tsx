import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  SimState,
  UpgradeBaselineNode,
  UpgradeEdgeState,
  UpgradeGraphEdge,
  UpgradeGraphNode,
  UpgradeId,
  buildUpgradeGraph,
} from '../core';

interface UpgradeModalProps {
  state: SimState;
  onClose: () => void;
  onPurchase: (id: UpgradeId) => void;
  onFocusEdge?: (edgeId: string) => void;
}

interface MeasuredBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
}

interface WiredSegment {
  key: string;
  fromId: string;
  toId: string;
  state: UpgradeEdgeState;
  d: string;
}

const EDGE_COLOR: Record<UpgradeEdgeState, string> = {
  unlocked: '#5E9A78',
  ready: '#D99B43',
  locked: '#7C7468',
};

function buildOrthoPath(
  pts: Array<{ x: number; y: number }>,
  radius = 5
): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const nxt = pts[i + 1];
    const len1 = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const len2 = Math.hypot(nxt.x - cur.x, nxt.y - cur.y);
    const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
    if (r < 0.5) {
      d += ` L ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`;
      continue;
    }
    const p1x = cur.x - ((cur.x - prev.x) / len1) * r;
    const p1y = cur.y - ((cur.y - prev.y) / len1) * r;
    const p2x = cur.x + ((nxt.x - cur.x) / len2) * r;
    const p2y = cur.y + ((nxt.y - cur.y) / len2) * r;
    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${cur.x.toFixed(1)} ${cur.y.toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

function measureSection(
  container: HTMLDivElement | null,
  refs: Record<string, HTMLDivElement | null>
): { w: number; h: number; boxes: Record<string, MeasuredBox> } {
  if (!container) return { w: 0, h: 0, boxes: {} };
  const cRect = container.getBoundingClientRect();
  const boxes: Record<string, MeasuredBox> = {};
  for (const [id, el] of Object.entries(refs)) {
    if (!el) continue;
    const r = el.getBoundingClientRect();
    const left = r.left - cRect.left;
    const top = r.top - cRect.top;
    const right = r.right - cRect.left;
    const bottom = r.bottom - cRect.top;
    boxes[id] = {
      left,
      top,
      right,
      bottom,
      cx: (left + right) * 0.5,
      cy: (top + bottom) * 0.5,
    };
  }
  return {
    w: Math.max(0, cRect.width),
    h: Math.max(0, cRect.height),
    boxes,
  };
}

export const UpgradeModal: React.FC<UpgradeModalProps> = ({
  state,
  onClose,
  onPurchase,
  onFocusEdge,
}) => {
  // Always derive fresh because `state` mutates in-place in App.tsx
  const graph = buildUpgradeGraph(state);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const sigCanvasRef = useRef<HTMLDivElement>(null);
  const platCanvasRef = useRef<HTMLDivElement>(null);
  const sigCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const platCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [sigWire, setSigWire] = useState<{ w: number; h: number; segs: WiredSegment[] }>({
    w: 0,
    h: 0,
    segs: [],
  });
  const [platWire, setPlatWire] = useState<{ w: number; h: number; segs: WiredSegment[] }>({
    w: 0,
    h: 0,
    segs: [],
  });

  const sigNodes: UpgradeGraphNode[] = [
    graph.nodeMap.track_circuit,
    graph.nodeMap.electric_switches,
    graph.nodeMap.interlocking,
    graph.nodeMap.ars_auto_routing,
  ];
  const sigEdges: UpgradeGraphEdge[] = graph.edges.filter(
    (e) =>
      graph.nodeMap[e.fromId].branch === 'interlocking' &&
      graph.nodeMap[e.toId].branch === 'interlocking'
  );

  const platColumns: Array<{ key: string; title: string; nodes: UpgradeGraphNode[] }> = [
    {
      key: 'bulk',
      title: '散货装卸线',
      nodes: [graph.nodeMap.p1_crane_1, graph.nodeMap.p1_crane_2],
    },
    {
      key: 'general',
      title: '货场与棚车线',
      nodes: [graph.nodeMap.p2_dock_1, graph.nodeMap.p2_dock_2],
    },
    {
      key: 'license',
      title: '集装箱与危化执照',
      nodes: [graph.nodeMap.p3_container, graph.nodeMap.p3_hazmat],
    },
  ];
  const platEdges: UpgradeGraphEdge[] = graph.edges.filter(
    (e) =>
      graph.nodeMap[e.fromId].branch !== 'interlocking' &&
      graph.nodeMap[e.toId].branch !== 'interlocking'
  );

  // Determine hover dependency chain sets
  const upstreamSet = new Set<string>();
  const downstreamSet = new Set<string>();
  if (hoveredId) {
    if (hoveredId === 'baseline_stage0') {
      downstreamSet.add('track_circuit');
      for (const id of graph.nodeMap.track_circuit.downstreamIds) {
        downstreamSet.add(id);
      }
    } else {
      const node = graph.nodeMap[hoveredId as UpgradeId];
      if (node) {
        for (const id of node.upstreamIds) upstreamSet.add(id);
        for (const id of node.downstreamIds) downstreamSet.add(id);
        if (node.branch === 'interlocking') {
          upstreamSet.add('baseline_stage0');
        }
      }
    }
  }

  const getRelationClass = (id: string): string => {
    if (!hoveredId) return '';
    if (id === hoveredId) return 'is-hover-focus';
    if (upstreamSet.has(id)) return 'is-upstream';
    if (downstreamSet.has(id)) return 'is-downstream';
    return 'is-dimmed';
  };

  const getEdgeHighlight = (fromId: string, toId: string): 'active' | 'dim' | 'normal' => {
    if (!hoveredId) return 'normal';
    const inUp =
      (fromId === hoveredId || upstreamSet.has(fromId)) &&
      (toId === hoveredId || upstreamSet.has(toId));
    const inDown =
      (fromId === hoveredId || downstreamSet.has(fromId)) &&
      (toId === hoveredId || downstreamSet.has(toId));
    return inUp || inDown ? 'active' : 'dim';
  };

  const recomputeWires = useCallback(() => {
    // 1. Horizontal interlocking row + bottom bus for skip-tier edge
    const sm = measureSection(sigCanvasRef.current, sigCardRefs.current);
    const sSegs: WiredSegment[] = [];
    const baseBox = sm.boxes['baseline_stage0'];
    const tcBox = sm.boxes['track_circuit'];
    if (baseBox && tcBox) {
      const baseEdgeState: UpgradeEdgeState =
        graph.nodeMap.track_circuit.status === 'unlocked' ? 'unlocked' : 'ready';
      sSegs.push({
        key: 'baseline->track_circuit',
        fromId: 'baseline_stage0',
        toId: 'track_circuit',
        state: baseEdgeState,
        d: buildOrthoPath([
          { x: baseBox.right, y: baseBox.cy },
          { x: tcBox.left - 3, y: tcBox.cy },
        ]),
      });
    }
    for (const e of sigEdges) {
      const fb = sm.boxes[e.fromId];
      const tb = sm.boxes[e.toId];
      if (!fb || !tb) continue;
      const tierDiff = graph.nodeMap[e.toId].tier - graph.nodeMap[e.fromId].tier;
      if (tierDiff > 1) {
        // Dedicated bottom bus lane so skip-tier edge never crosses over intermediate card
        const busY = Math.max(fb.bottom, tb.bottom) + 18;
        sSegs.push({
          key: `${e.fromId}->${e.toId}`,
          fromId: e.fromId,
          toId: e.toId,
          state: e.state,
          d: buildOrthoPath([
            { x: fb.cx, y: fb.bottom },
            { x: fb.cx, y: busY },
            { x: tb.cx, y: busY },
            { x: tb.cx, y: tb.bottom + 3 },
          ]),
        });
      } else {
        const midX = (fb.right + tb.left) * 0.5;
        const pts =
          Math.abs(fb.cy - tb.cy) < 1
            ? [
                { x: fb.right, y: fb.cy },
                { x: tb.left - 3, y: tb.cy },
              ]
            : [
                { x: fb.right, y: fb.cy },
                { x: midX, y: fb.cy },
                { x: midX, y: tb.cy },
                { x: tb.left - 3, y: tb.cy },
              ];
        sSegs.push({
          key: `${e.fromId}->${e.toId}`,
          fromId: e.fromId,
          toId: e.toId,
          state: e.state,
          d: buildOrthoPath(pts),
        });
      }
    }
    setSigWire({ w: sm.w, h: sm.h, segs: sSegs });

    // 2. Vertical platform & license columns
    const pm = measureSection(platCanvasRef.current, platCardRefs.current);
    const pSegs: WiredSegment[] = [];
    for (const e of platEdges) {
      const fb = pm.boxes[e.fromId];
      const tb = pm.boxes[e.toId];
      if (!fb || !tb) continue;
      const midY = (fb.bottom + tb.top) * 0.5;
      const pts =
        Math.abs(fb.cx - tb.cx) < 1
          ? [
              { x: fb.cx, y: fb.bottom },
              { x: tb.cx, y: tb.top - 3 },
            ]
          : [
              { x: fb.cx, y: fb.bottom },
              { x: fb.cx, y: midY },
              { x: tb.cx, y: midY },
              { x: tb.cx, y: tb.top - 3 },
            ];
      pSegs.push({
        key: `${e.fromId}->${e.toId}`,
        fromId: e.fromId,
        toId: e.toId,
        state: e.state,
        d: buildOrthoPath(pts),
      });
    }
    setPlatWire({ w: pm.w, h: pm.h, segs: pSegs });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.map.id, state.upgrades.unlocked.join(','), state.funds]);

  useLayoutEffect(() => {
    recomputeWires();
    const ro = new ResizeObserver(() => recomputeWires());
    if (sigCanvasRef.current) ro.observe(sigCanvasRef.current);
    if (platCanvasRef.current) ro.observe(platCanvasRef.current);
    return () => ro.disconnect();
  }, [recomputeWires]);

  const renderWireSvg = (
    wire: { w: number; h: number; segs: WiredSegment[] },
    prefix: string
  ) => (
    <svg
      className="ym-dag-svg"
      width={wire.w || undefined}
      height={wire.h || undefined}
      viewBox={wire.w > 0 && wire.h > 0 ? `0 0 ${wire.w} ${wire.h}` : undefined}
      aria-hidden="true"
    >
      <defs>
        {(['unlocked', 'ready', 'locked'] as const).map((st) => (
          <marker
            key={st}
            id={`ym-arrow-${prefix}-${st}`}
            markerWidth="7"
            markerHeight="7"
            refX="5.5"
            refY="3.5"
            orient="auto"
          >
            <path d="M 0 0.8 L 6 3.5 L 0 6.2 z" fill={EDGE_COLOR[st]} />
          </marker>
        ))}
      </defs>
      {wire.segs.map((seg) => {
        const hl = getEdgeHighlight(seg.fromId, seg.toId);
        const opacity = hl === 'active' ? 1 : hl === 'dim' ? 0.2 : 0.88;
        const strokeWidth = hl === 'active' ? 2.4 : 1.75;
        return (
          <path
            key={seg.key}
            d={seg.d}
            fill="none"
            stroke={EDGE_COLOR[seg.state]}
            strokeWidth={strokeWidth}
            strokeDasharray={seg.state === 'locked' ? '4 4' : undefined}
            strokeLinecap="round"
            strokeLinejoin="round"
            markerEnd={`url(#ym-arrow-${prefix}-${seg.state})`}
            style={{ opacity, transition: 'opacity 0.14s ease, stroke-width 0.14s ease' }}
          />
        );
      })}
    </svg>
  );

  const renderBaselineCard = (b: UpgradeBaselineNode) => {
    const rel = getRelationClass(b.id);
    return (
      <div
        key={b.id}
        ref={(el) => {
          sigCardRefs.current[b.id] = el;
        }}
        className={`ym-dag-card status-unlocked is-baseline ${rel}`}
        onMouseEnter={() => setHoveredId(b.id)}
        onMouseLeave={() => setHoveredId(null)}
      >
        <div className="ym-dag-card-top">
          <span className="ym-dag-stage-tag">{b.stageTag}</span>
          <span className="ym-dag-status-pill unlocked">基线</span>
        </div>
        <div className="ym-dag-title">{b.displayTitle}</div>
        <div className="ym-dag-metrics">
          <span className="ym-dag-delta">{b.effectDelta}</span>
          {b.affectedTargets.map((t) => (
            <span key={t} className="ym-dag-target-chip">
              {t}
            </span>
          ))}
        </div>
        <p className="ym-dag-desc">{b.displayDescription}</p>
        <div className="ym-dag-foot">
          <span className="ym-dag-equipped">✓ 默认启用</span>
        </div>
      </div>
    );
  };

  const renderNodeCard = (
    u: UpgradeGraphNode,
    refBucket: React.MutableRefObject<Record<string, HTMLDivElement | null>>
  ) => {
    const rel = getRelationClass(u.id);
    const showRelTag = rel === 'is-upstream' ? '前置' : rel === 'is-downstream' ? '后续' : null;
    return (
      <div
        key={u.id}
        ref={(el) => {
          refBucket.current[u.id] = el;
        }}
        className={`ym-dag-card status-${u.status} ${rel}`}
        onMouseEnter={() => setHoveredId(u.id)}
        onMouseLeave={() => setHoveredId(null)}
      >
        <div className="ym-dag-card-top">
          <div className="ym-dag-tag-row">
            <span className="ym-dag-stage-tag">{u.stageTag}</span>
            {showRelTag && (
              <span className={`ym-dag-rel-tag ${rel}`}>{showRelTag}</span>
            )}
          </div>
          <span className={`ym-dag-price ym-num status-${u.status}`}>
            {u.status === 'unlocked' ? '已启用' : `¥${u.cost.toLocaleString()}`}
          </span>
        </div>

        <div className="ym-dag-title">{u.displayTitle}</div>

        <div className="ym-dag-metrics">
          <span className="ym-dag-delta ym-num">{u.effectDelta}</span>
          {u.affectedTargets.map((t) => {
            const matchEdge = u.affectedEdges.find((ae) => ae.code === t);
            if (matchEdge && onFocusEdge) {
              return (
                <button
                  key={t}
                  type="button"
                  className="ym-dag-target-chip clickable"
                  title={`点击关闭面板并定位至 ${t}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onFocusEdge(matchEdge.edgeId);
                  }}
                >
                  {t}
                </button>
              );
            }
            return (
              <span key={t} className="ym-dag-target-chip">
                {t}
              </span>
            );
          })}
        </div>

        <p className="ym-dag-desc">{u.displayDescription}</p>

        <div className="ym-dag-foot">
          {u.status === 'unlocked' && (
            <span className="ym-dag-equipped">
              {u.isInitialEquipped ? '✓ 已配备' : '✓ 已启用'}
            </span>
          )}
          {u.status === 'available' && (
            <button
              type="button"
              className="ym-dag-cta available ym-num"
              onClick={() => onPurchase(u.id)}
            >
              建设 · ¥{u.cost.toLocaleString()}
            </button>
          )}
          {u.status === 'insufficient_funds' && (
            <button
              type="button"
              className="ym-dag-cta insufficient ym-num"
              disabled
            >
              还差 ¥{u.missingFunds.toLocaleString()}
            </button>
          )}
          {u.status === 'locked' && (
            <div className="ym-dag-prereqs">
              {u.prereqDetails.map((p) => (
                <span
                  key={p.id}
                  className={`ym-dag-prereq-chip ${p.met ? 'met' : 'unmet'}`}
                  title={`前置条件：${p.title}`}
                  onMouseEnter={(e) => {
                    e.stopPropagation();
                    setHoveredId(p.id);
                  }}
                  onMouseLeave={() => setHoveredId(u.id)}
                >
                  {p.met ? '✓' : '✗'} {p.title}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="ym-modal-backdrop" onClick={onClose}>
      <div className="ym-modal ym-dag-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ym-modal-header">
          <div className="ym-dag-head-left">
            <strong>站场设施与联锁科技树</strong>
            <span className="ym-dag-map-sub">{state.map.name}</span>
            <span className="ym-modal-funds ym-num">
              可用资金：¥{state.funds.toLocaleString()}
            </span>
          </div>
          <button className="ym-btn ym-btn-xs" onClick={onClose}>
            ✕ 关闭
          </button>
        </div>

        <div className="ym-dag-legend">
          <div className="ym-dag-legend-items">
            <span><i className="sw unlocked" />已启用</span>
            <span><i className="sw available" />可建设</span>
            <span><i className="sw insufficient" />资金不足</span>
            <span><i className="sw locked" />前置未解锁</span>
          </div>
          <span className="ym-dag-legend-hint">悬停节点可查看完整前置与后续链路</span>
        </div>

        <div className="ym-dag-scroll">
          {/* Upper Section: Signaling & Interlocking horizontal ladder DAG */}
          <section className="ym-dag-section">
            <div className="ym-dag-section-head">
              <span>信号与联锁演进路线</span>
              <span className="ym-dag-section-sub">从左至右阶梯升级</span>
            </div>
            <div className="ym-dag-canvas ym-dag-canvas-sig" ref={sigCanvasRef}>
              {renderWireSvg(sigWire, 'sig')}
              <div className="ym-dag-row-interlocking">
                {renderBaselineCard(graph.baselineNode)}
                {sigNodes.map((n) => renderNodeCard(n, sigCardRefs))}
              </div>
            </div>
          </section>

          {/* Lower Section: Industry platforms & freight licenses (3 columns) */}
          <section className="ym-dag-section">
            <div className="ym-dag-section-head">
              <span>装卸设施与货运执照</span>
              <span className="ym-dag-section-sub">按当前站场股道与产业动态映射</span>
            </div>
            <div className="ym-dag-canvas ym-dag-canvas-plat" ref={platCanvasRef}>
              {renderWireSvg(platWire, 'plat')}
              <div className="ym-dag-cols-platform">
                {platColumns.map((col) => (
                  <div key={col.key} className="ym-dag-col">
                    <div className="ym-dag-col-title">{col.title}</div>
                    <div className="ym-dag-col-stack">
                      {col.nodes.map((n) => renderNodeCard(n, platCardRefs))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
