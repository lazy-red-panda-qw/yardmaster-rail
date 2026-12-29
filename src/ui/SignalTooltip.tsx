import React from 'react';
import {
  SIGNAL_LAMP_HEX,
  SignalAspect,
  SignalAspectInfo,
  SignalDef,
  SignalLampDescriptor,
  SignalSystemId,
  SignalVisualDescriptor,
  getSignalSpeedLimitMs,
  resolveSignalVisual,
} from '../core';

interface SignalFrontSvgProps {
  visual: SignalVisualDescriptor;
  size?: 'sm' | 'md';
}

function renderManualLamp(
  l: SignalLampDescriptor,
  cx: number,
  cy: number,
  r: number
): React.ReactNode {
  const isLit = l.state !== 'off';
  const hex = isLit ? SIGNAL_LAMP_HEX[l.lampColor] : SIGNAL_LAMP_HEX.off;
  const hoodR = r + 1.5;
  return (
    <g key={l.id}>
      <circle
        cx={cx}
        cy={cy}
        r={r + 0.85}
        fill="#0E0D0C"
        stroke="#3B3732"
        strokeWidth="0.85"
      />
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill={hex}
        className={l.state === 'flashing' ? 'ym-lens-flash' : undefined}
      />
      <path
        d={`M ${cx - hoodR} ${cy + 0.7} A ${hoodR} ${hoodR} 0 0 1 ${cx + hoodR} ${cy + 0.7}`}
        fill="none"
        stroke="#0B0A09"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </g>
  );
}

/**
 * Declarative 2D railway regulation-manual front-elevation SVG diagram.
 * Renders all 9 regional housing silhouettes directly from `SignalVisualDescriptor`.
 */
export const SignalFrontSvg: React.FC<SignalFrontSvgProps> = ({
  visual,
  size = 'md',
}) => {
  const scale = size === 'sm' ? 1.15 : 1.35;

  if (visual) {
    const { housing, lamps, region, mastPlate, routeIndicator } = visual;

    // 1. Vertical 3 / 4 / 5-lamp mainline high masts
    if (housing === 'vertical_3' || housing === 'vertical_4' || housing === 'vertical_5') {
      const count = housing === 'vertical_3' ? 3 : housing === 'vertical_4' ? 4 : 5;
      const bodyH = count === 3 ? 58 : count === 4 ? 72 : 86;
      const plateExtra = mastPlate === 'number_plate' ? 14 : 0;
      const vbW = 44;
      const vbH = bodyH + 6 + plateExtra;
      const padTop = 7;
      const usableH = bodyH - padTop * 2;
      const lensR = count === 5 ? 5.2 : count === 4 ? 5.5 : 6.0;

      return (
        <svg
          width={Math.round(vbW * scale)}
          height={Math.round(vbH * scale)}
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="ym-signal-svg"
          aria-label={visual.badgeLabel}
        >
          {region === 'CN' && (
            <rect
              x="9"
              y="3"
              width="26"
              height={bodyH}
              rx="13"
              fill="#171615"
              stroke="#ECE6DA"
              strokeWidth="2.0"
            />
          )}
          {region === 'JP' && (
            <ellipse
              cx="22"
              cy={3 + bodyH * 0.5}
              rx="13.5"
              ry={bodyH * 0.5}
              fill="#171615"
              stroke="#5A554E"
              strokeWidth="1.5"
            />
          )}
          {(region === 'US' || region === 'EU') && (
            <rect
              x="10"
              y="3"
              width="24"
              height={bodyH}
              rx={region === 'EU' ? '2.5' : '11'}
              fill="#1A1816"
              stroke={region === 'EU' ? '#ECE6DA' : '#524D46'}
              strokeWidth={region === 'EU' ? '2.0' : '1.3'}
            />
          )}
          {lamps.map((l) => {
            const cx = 22;
            const cy = 3 + padTop + l.ny * usableH;
            return renderManualLamp(l, cx, cy, lensR * (l.sizeWeight ?? 1));
          })}
          {mastPlate === 'number_plate' && (
            <g>
              <rect x="19" y={bodyH + 3} width="6" height="12" fill="#3C3934" />
              <rect
                x="11"
                y={bodyH + 5.5}
                width="22"
                height="9.5"
                rx="1.2"
                fill="#E8E3D9"
                stroke="#2C2925"
                strokeWidth="0.9"
              />
              <text
                x="22"
                y={bodyH + 12.6}
                textAnchor="middle"
                fontSize="6.5"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill="#1E1C19"
              >
                204
              </text>
            </g>
          )}
        </svg>
      );
    }

    // 2. US Dual-Head GCOR/NORAC interlocking home signal
    if (housing === 'dual_head_us') {
      const vbW = 46;
      const vbH = 104;
      return (
        <svg
          width={Math.round(vbW * scale)}
          height={Math.round(vbH * scale)}
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="ym-signal-svg"
          aria-label={visual.badgeLabel}
        >
          {/* Central mast connecting upper and lower heads */}
          <rect x="20.5" y="42" width="5" height="19" fill="#3C3934" />
          {/* Upper 3-lamp round-hooded head */}
          <rect x="11" y="3" width="24" height="44" rx="12" fill="#171615" stroke="#5A554E" strokeWidth="1.2" />
          {/* Lower 3-lamp round-hooded head */}
          <rect x="11" y="57" width="24" height="44" rx="12" fill="#171615" stroke="#5A554E" strokeWidth="1.2" />
          {lamps.map((l) => {
            const isUpper = l.ny < 0.5;
            const localIdx = isUpper
              ? Math.round((l.ny - 0.12) / 0.13)
              : Math.round((l.ny - 0.62) / 0.13);
            const cy = isUpper ? 12 + localIdx * 13 : 66 + localIdx * 13;
            return renderManualLamp(l, 23, cy, 4.8);
          })}
        </svg>
      );
    }

    // 3. EU DB Ks-System rectangular board + optional Zs 3 route indicator + white-red-white mast plate
    if (housing === 'board_ks_eu') {
      const hasPlate = mastPlate === 'white_red_white';
      const vbW = 48;
      const vbH = hasPlate ? 88 : 66;
      return (
        <svg
          width={Math.round(vbW * scale)}
          height={Math.round(vbH * scale)}
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="ym-signal-svg"
          aria-label={visual.badgeLabel}
        >
          {hasPlate && (
            <g>
              <rect x="20" y="61" width="8" height="24" fill="#E8E3D9" stroke="#2D2A26" strokeWidth="0.8" />
              <rect x="20" y="68" width="8" height="10" fill="#C94D46" />
            </g>
          )}
          <rect
            x="6"
            y="3"
            width="36"
            height="58"
            rx="2.5"
            fill="#171615"
            stroke="#ECE6DA"
            strokeWidth="2.1"
          />
          {lamps.map((l) => {
            const cx = 6 + l.nx * 36;
            const cy = 3 + l.ny * 58;
            return renderManualLamp(l, cx, cy, 5.4);
          })}
          {routeIndicator && (
            <g>
              <rect
                x="15"
                y="45"
                width="18"
                height="13"
                rx="1.2"
                fill="#0D0C0B"
                stroke="#46413B"
                strokeWidth="0.9"
              />
              <text
                x="24"
                y="55"
                textAnchor="middle"
                fontSize="10.5"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill={routeIndicator.color === 'amber' ? SIGNAL_LAMP_HEX.yellow : SIGNAL_LAMP_HEX.lunar}
              >
                {routeIndicator.text}
              </text>
            </g>
          )}
        </svg>
      );
    }

    // 4. JP Circular Position-Light Shunting Disc (+ optional violet identification lamp)
    if (housing === 'position_light_jp') {
      const vbW = 54;
      const vbH = 54;
      return (
        <svg
          width={Math.round(vbW * scale)}
          height={Math.round(vbH * scale)}
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="ym-signal-svg"
          aria-label={visual.badgeLabel}
        >
          <circle
            cx="27"
            cy="27"
            r="23"
            fill="#171615"
            stroke="#6C665D"
            strokeWidth="1.8"
          />
          {lamps.map((l) => {
            const cx = 7 + l.nx * 40;
            const cy = 7 + l.ny * 40;
            const r = l.lampColor === 'violet' ? 3.5 : 5.4 * (l.sizeWeight ?? 1);
            return renderManualLamp(l, cx, cy, r);
          })}
        </svg>
      );
    }

    // 5. EU DB Sperrsignal Dwarf Shunting Board (horizontal dual red / 45° diagonal Sh 1 white)
    if (housing === 'dwarf_sh_eu') {
      const vbW = 52;
      const vbH = 48;
      return (
        <svg
          width={Math.round(vbW * scale)}
          height={Math.round(vbH * scale)}
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="ym-signal-svg"
          aria-label={visual.badgeLabel}
        >
          <rect
            x="4"
            y="4"
            width="44"
            height="40"
            rx="3.2"
            fill="#171615"
            stroke="#ECE6DA"
            strokeWidth="2.0"
          />
          {lamps.map((l) => {
            const cx = 6 + l.nx * 40;
            const cy = 6 + l.ny * 36;
            return renderManualLamp(l, cx, cy, 4.9);
          })}
        </svg>
      );
    }

    // 6. CN / US Compact 2-Lamp Dwarf Box
    const vbW = 42;
    const vbH = 50;
    return (
      <svg
        width={Math.round(vbW * scale)}
        height={Math.round(vbH * scale)}
        viewBox={`0 0 ${vbW} ${vbH}`}
        className="ym-signal-svg"
        aria-label={visual.badgeLabel}
      >
        <rect
          x="6.5"
          y="4"
          width="29"
          height="42"
          rx="4.5"
          fill="#1C1A18"
          stroke={housing === 'dwarf_2_cn' ? '#70695F' : '#5E5850'}
          strokeWidth="1.5"
        />
        {lamps.map((l) => {
          const cx = 21;
          const cy = 4 + l.ny * 42;
          return renderManualLamp(l, cx, cy, 6.2);
        })}
      </svg>
    );
  }

  return null;
};

function getExtraSignalDetail(
  aspectInfo: SignalAspectInfo | undefined,
  visual: SignalVisualDescriptor
): string | null {
  if (!aspectInfo || aspectInfo.aspect === 'red') return null;
  const parts = aspectInfo.reason
    .split('·')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('限速') && !s.startsWith('按区间限速'));
  if (parts.length < 2) return null;
  // Drop leading aspect keyword (e.g. "减速", "注意", "侧股注意", "进行") and keep dynamic context
  const context = parts.slice(1).join(' · ');
  if (!context || visual.aspectSummary.includes(context)) return null;
  return context;
}

interface SignalTooltipProps {
  signalDef: SignalDef;
  aspect: SignalAspect;
  visual?: SignalVisualDescriptor;
  aspectInfo?: SignalAspectInfo;
  systemId?: SignalSystemId;
  cursorX: number;
  cursorY: number;
  stageWidth: number;
  stageHeight: number;
}

const TOOLTIP_WIDTH = 158;

export const SignalTooltip: React.FC<SignalTooltipProps> = ({
  signalDef,
  aspect,
  visual,
  aspectInfo,
  systemId,
  cursorX,
  cursorY,
  stageWidth,
  stageHeight,
}) => {
  const effectiveVisual =
    visual ??
    resolveSignalVisual({
      region: systemId ?? 'CN',
      role: signalDef.kind === 'shunt' ? 'shunting' : 'mainline_home',
      aspect,
      divergingSpeedKmh: aspectInfo?.speedLimitKmh ?? undefined,
      interlockingStage: 0,
    });
  const extraDetail = getExtraSignalDetail(aspectInfo, effectiveVisual);
  const summary = effectiveVisual.aspectSummary
    .split('·')
    .map((text) => text.trim())
    .filter((text) => !/^(限速|按区间限速|按允许速度)/.test(text))
    .join(' · ');
  const limit = aspectInfo?.speedLimitMps ?? getSignalSpeedLimitMs(aspect);
  const speedText = Number.isFinite(limit) ? `限速 ${Math.round(limit * 3.6)} km/h` : '按区间限速通行';
  const estHeight = effectiveVisual.housing === 'dual_head_us' ? 230 : 196;
  const offset = 16;

  let left = cursorX + offset;
  if (left + TOOLTIP_WIDTH > stageWidth - 284) {
    left = cursorX - TOOLTIP_WIDTH - offset;
  }
  if (left < 16) {
    left = Math.max(16, Math.min(stageWidth - TOOLTIP_WIDTH - 16, cursorX + offset));
  }

  let top = cursorY - Math.round(estHeight * 0.5);
  if (top + estHeight > stageHeight - 16) {
    top = stageHeight - estHeight - 16;
  }
  if (top < 12) top = 12;

  return (
    <div
      className="ym-signal-tooltip"
      style={{ left: `${left}px`, top: `${top}px` }}
      role="status"
      aria-live="polite"
    >
      <SignalFrontSvg visual={effectiveVisual} size="sm" />
      <div className="ym-signal-code-plate">{signalDef.name}</div>
      <div className="ym-signal-aspect-meta">
        <div className="ym-signal-region-badge ym-num">{effectiveVisual.badgeLabel}</div>
        <div className="ym-signal-aspect-label ym-num">{effectiveVisual.officialCode}</div>
        <div className="ym-signal-aspect-reason">{summary}</div>
        <div className="ym-signal-limit ym-num">{speedText}</div>
        {extraDetail && <div className="ym-signal-aspect-detail">{extraDetail}</div>}
      </div>
    </div>
  );
};
