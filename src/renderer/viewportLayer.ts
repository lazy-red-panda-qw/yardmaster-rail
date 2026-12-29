// A single last-view surface. Panning and zooming replace pixels, never grow a tile set.
export class ViewportLayer {
  private context?: CanvasRenderingContext2D;
  private source?: object;
  private key?: string;

  paint(ctx: CanvasRenderingContext2D, source: object, revision: string, draw: (pen: CanvasRenderingContext2D) => void) {
    const { width, height } = ctx.canvas;
    if (!width || !height) return;
    if (!this.context) {
      const layer = document.createElement('canvas').getContext('2d');
      if (!layer) throw new Error('无法创建轨道图层');
      this.context = layer;
    }
    const pen = this.context;
    const t = ctx.getTransform();
    const key = [width, height, t.a, t.b, t.c, t.d, t.e, t.f, revision].join('|');
    if (this.source !== source || key !== this.key) {
      if (pen.canvas.width !== width) pen.canvas.width = width;
      if (pen.canvas.height !== height) pen.canvas.height = height;
      pen.resetTransform();
      pen.clearRect(0, 0, width, height);
      pen.setTransform(t);
      pen.save();
      draw(pen);
      pen.restore();
      this.key = key;
      this.source = source;
    }
    ctx.save();
    ctx.resetTransform();
    ctx.drawImage(pen.canvas, 0, 0);
    ctx.restore();
  }
}
