import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getSignalSpeedLimitMs, resolveSignalVisual, SignalDef } from '../src/core';
import { SignalTooltip } from '../src/ui/SignalTooltip';

describe('regional signal tooltip', () => {
  it.each(['CN', 'JP', 'US', 'EU'] as const)('renders one speed row with the %s lamp diagram and code', (region) => {
    for (const role of ['mainline_home', 'mainline_block', 'shunting'] as const) {
      const shunt = role === 'shunting';
      const signalDef: SignalDef = {
        id: 'S', name: 'S', kind: shunt ? 'shunt' : 'main', role,
        edgeId: 'E', s: 10, direction: 1, initialAspect: 'red',
      };
      const aspects = shunt ? ['red', 'white'] as const :
        ['red', 'yellow_diverging', 'yellow', 'yellow_green', 'green'] as const;
      for (const aspect of aspects) {
        const visual = resolveSignalVisual({ region, role, aspect });
        const speed = getSignalSpeedLimitMs(aspect);
        const kmh = Number.isFinite(speed) ? Math.round(speed * 3.6) : null;
        const speedText = kmh === null ? '按区间限速通行' : `限速 ${kmh} km/h`;
        const html = renderToStaticMarkup(
          <SignalTooltip
            signalDef={signalDef} visual={visual} aspect={aspect} systemId={region}
            aspectInfo={{
              signalId: 'S', aspect, speedLimitMps: speed, speedLimitKmh: kmh,
              reason: `显示 · 前方站台 · ${speedText}`, shortLabel: visual.officialCode,
            }}
            cursorX={20} cursorY={20} stageWidth={1200} stageHeight={800}
          />
        );
        expect(html).toContain('<svg');
        expect(html).toContain(visual.officialCode.replaceAll('&', '&amp;'));
        expect(html).toContain(`class="ym-signal-limit ym-num">${speedText}<`);
        expect(html.match(/限速/g)).toHaveLength(1);
      }
    }
  });
});
