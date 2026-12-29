export type Pen = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Paint = string | CanvasGradient;

// Model-space tools. Lighting runs across the roof. Never stretch a symbol
// along just one axis, especially for old saves with shorter car bodies.
export function createVehiclePen(c: Pen, fine: boolean) {
  const ink = '#32332f';
  const thin = fine ? 0.014 : 0.028;
  c.lineJoin = 'round';
  function fillPath(fill: Paint, stroke: string, weight: number) {
    c.fillStyle = fill;
    c.fill();
    if (weight > 0) {
      c.strokeStyle = stroke;
      c.lineWidth = weight;
      c.stroke();
    }
  }
  function plate(x: number, y: number, w: number, h: number, fill: Paint,
    r = 0, stroke = ink, weight = thin) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    fillPath(fill, stroke, weight);
  }
  function disc(x: number, y: number, r: number, fill: Paint, stroke = ink, weight = thin) {
    c.beginPath();
    c.arc(x, y, r, 0, 2*Math.PI);
    fillPath(fill, stroke, weight);
  }
  function line(x: number, y: number, u: number, v: number, color = ink, width = thin) {
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(u, v);
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }
  function poly(points: [number, number][], fill: Paint, stroke = ink, weight = thin) {
    c.beginPath();
    c.moveTo(...points[0]);
    for (const p of points.slice(1)) c.lineTo(...p);
    c.closePath();
    fillPath(fill, stroke, weight);
  }
  function shade(y1: number, y2: number, colors: string[]) {
    const g = c.createLinearGradient(0, y1, 0, y2);
    colors.forEach((color, i) => g?.addColorStop(i / (colors.length - 1), color));
    return g;
  }
  // Transverse cab glazing, viewed along the vertical axis. Use only
  // the visible strip between a hood (inner) and the corner post (outer).
  // x is the actual end wall and sign points outwards from the cab.
  function endGlass(x: number, sign: number, inner: number, outer: number, depth: number) {
    const y = -outer, span = outer - inner;
    const u = sign > 0 ? x - depth : x;
    plate(u, y, depth, span, '#11242b', 0.028, '#191c1e', 0.028);
    plate(u+0.028, y+0.028, depth-0.056, span-0.056,
      shade(y, y+span, ['#3e6874','#223c46','#19303b']),0.012,ink,0);
    line(u + depth*0.41, y+0.05, u + depth*0.41, y+span-0.05, '#85adb6', fine?0.024:0.035);
    line(x-sign*(depth+0.014), y-0.008, x-sign*(depth+0.014), -inner+0.008, '#cecec4', 0.026);
    if (fine && span>0.6) {
      line(u+depth*0.72,y+0.08,u+depth*0.67,y+span*0.65,'#122228',0.023);
      line(u+depth*0.68,y+span*0.60,u+0.02,y+span*0.32,'#17292f',0.021);
    }
  }
  function grille(x: number, y: number, w: number, h: number, vertical = true) {
    plate(x, y, w, h, '#343934', 0.025);
    const n = Math.max(2, Math.round((vertical ? w : h) / (fine ? 0.061 : 0.097)));
    for (let i = 1; i < n; i++) {
      const d = i / n;
      if (vertical) line(x + d*w, y + 0.026, x + d*w, y+h-0.026, '#92958b', thin*1.17);
      else line(x+0.026, y+d*h, x+w-0.026, y+d*h, '#92958b', thin*1.17);
    }
  }
  function fan(x: number, y: number, r: number) {
    c.save();
    c.translate(x, y);
    disc(0, 0, r, '#6b7068', '#373832', thin*1.5);
    disc(0, 0, r*0.91, '#303633');
    for (let i=0; i<9; i++) {
      c.rotate(Math.PI*2/9);
      c.beginPath();
      c.moveTo(0,0);
      c.quadraticCurveTo(0.55*r,-0.48*r,0.86*r,-0.19*r);
      c.lineTo(0.78*r,0.13*r);
      c.quadraticCurveTo(0.42*r,-0.035*r,0,0);
      fillPath('#6f766e', ink, 0);
    }
    if (fine || r>0.45) {
      for (let d=r*0.27;d<r*0.92;d+=fine?0.059:0.11) {
        c.beginPath();
        c.arc(0,0,d,0,Math.PI*2);
        c.lineWidth=thin;
        c.strokeStyle='#abae9fc9';
        c.stroke();
      }
      for (let i=0;i<6;i++) {
        c.rotate(Math.PI/6);
        line(-r*0.91,0,r*0.91,0,'#43453e',thin*1.7);
      }
    }
    disc(0,0,r*0.17,'#b6b5a4');
    c.restore();
  }
  function sides(draw: () => void) {
    c.save();
    draw();
    c.scale(1,-1);
    draw();
    c.restore();
  }
  function ends(draw: () => void) {
    c.save();
    draw();
    c.rotate(Math.PI);
    draw();
    c.restore();
  }
  return { plate, disc, line, poly, shade, grille, fan, sides, ends, endGlass, thin, ink };
}
