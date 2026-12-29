// Offscreen cached film grain pattern & Kodak 5200 warm edge vignette

let cachedGrainCanvas: HTMLCanvasElement | null = null;

function getGrainCanvas(): HTMLCanvasElement {
  if (cachedGrainCanvas) return cachedGrainCanvas;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  // Deterministic PRNG for clean consistent texture
  let seed = 52001979;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < data.length; i += 4) {
    const v = 128 + Math.floor((nextRand() - 0.5) * 68);
    // Warm bias
    data[i] = Math.min(255, v + 6);
    data[i + 1] = v;
    data[i + 2] = Math.max(0, v - 10);
    data[i + 3] = 20; // subtle film grain opacity
  }
  ctx.putImageData(img, 0, 0);
  cachedGrainCanvas = c;
  return c;
}

export function drawFilmOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  // Subtle warm film color wash
  ctx.save();
  ctx.fillStyle = 'rgba(196, 152, 98, 0.045)';
  ctx.fillRect(0, 0, width, height);

  // Subtle film grain tile
  const grain = getGrainCanvas();
  const pat = ctx.createPattern(grain, 'repeat');
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, width, height);
  }

  // Warm vignette around edges
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rInner = Math.min(width, height) * 0.36;
  const rOuter = Math.hypot(cx, cy) * 1.06;
  const grad = ctx.createRadialGradient(cx, cy, rInner, cx, cy, rOuter);
  grad.addColorStop(0, 'rgba(38, 28, 18, 0)');
  grad.addColorStop(0.75, 'rgba(38, 28, 18, 0.09)');
  grad.addColorStop(1, 'rgba(32, 22, 14, 0.30)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}
