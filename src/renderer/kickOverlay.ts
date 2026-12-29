import { sampleEdge, type KickOverlay, type CompiledEdge } from '../core';

export function drawKickOverlay(ctx: CanvasRenderingContext2D, overlay: KickOverlay,
  tracks: Record<string, CompiledEdge>, zoom: number) {
  const { steps, motion, forecast } = overlay;
  if (!tracks[forecast.edgeId] || !steps.every((s) => tracks[s.edgeId])) return;
  ctx.save();
  ctx.setLineDash([8 / zoom, 5 / zoom]);
  ctx.beginPath();
  for (const [i, st] of steps.entries()) {
    const t = tracks[st.edgeId];
    const start = i === 0 ? motion.releaseS : st.dir > 0 ? 0 : t.length;
    const end = st.edgeId === forecast.edgeId ? forecast.s : st.dir > 0 ? t.length : 0;
    for (let d = start; (end - d) * st.dir > 0; d += 2 * st.dir) {
      const p = sampleEdge(t, d);
      ctx.lineTo(p.x, p.y);
    }
    const last = sampleEdge(t, end);
    ctx.lineTo(last.x, last.y);
    if (st.edgeId === forecast.edgeId) break;
  }
  ctx.strokeStyle = '#41362a';
  ctx.lineWidth = 4.2 / zoom;
  ctx.stroke();
  ctx.strokeStyle = '#e3ac59';
  ctx.lineWidth = 2.4 / zoom;
  ctx.stroke();
  ctx.setLineDash([]);
  const p = sampleEdge(tracks[forecast.edgeId], forecast.s);
  ctx.translate(p.x, p.y);
  ctx.scale(1 / zoom, 1 / zoom);
  ctx.save();
  ctx.rotate(p.angle);
  ctx.fillStyle = '#41362a';
  ctx.fillRect(-3, -13, 6, 26);
  ctx.fillStyle = '#f3c37f';
  ctx.fillRect(-1.8, -12, 3.6, 24);
  ctx.restore();
  const speed = forecast.impactMps;
  const text = speed == null ? '预计停点 ' + forecast.s.toFixed(1) + ' m' : '碰钩 ' + speed.toFixed(2) + ' m/s';
  ctx.font = '600 12px monospace';
  const w = ctx.measureText(text).width + 16;
  ctx.fillStyle = !forecast.reached || (speed ?? 0) > 1.4 ? '#894a37' : '#405f4c';
  ctx.beginPath();
  ctx.roundRect(-w / 2, -43, w, 21, 4);
  ctx.fill();
  ctx.fillStyle = '#f4e7cd';
  ctx.textAlign = 'center';
  ctx.fillText(text, 0, -28);
  ctx.restore();
}
