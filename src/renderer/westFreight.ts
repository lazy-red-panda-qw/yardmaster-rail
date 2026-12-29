import { createVehiclePen, type Pen } from './vehiclePen';
import { boxBounds, type Stamp } from './vehicleMaterials';
import { wheelGroups } from './underframe';

// Orthographic, in metres. For prototypes and plan-view references see
// tools/vehicle-review/models.json. Trucks sit below this layer.
export function paintWestFreight(c: Pen, stamp: Stamp, fine: boolean): void {
  const { plate, disc, poly, line, shade, ends, sides, thin, ink } = createVehiclePen(c, fine);
  const { modelId, length, width } = stamp;
  const a = length / 2, b = width / 2;
  const steel = '#666863', highlight = '#fbefcf8c', shadow = '#18161388', yellow = '#e8b549';
  const inch = 0.0254;

  function tread(x: number, y: number, w: number, h: number) {
    plate(x, y, w, h, '#444843', 0.01);
    for (let t = x + 0.04; t < x + w - 0.02; t += fine ? 0.069 : 0.125) {
      line(t, y + 0.012, t, y + h - 0.012, '#999b8b', fine ? 0.034 : 0.057);
    }
    if (fine) for (let t = y + 0.1; t < y + h; t += 0.14) line(x, t, x + w, t, '#7c8278');
  }

  function endsill(color: string) {
    ends(() => {
      plate(a - 0.84, -0.29, 0.84, 0.58, steel, 0.025);
      plate(a - 0.22, -b + 0.12, 0.2, width - 0.24, color, 0.018);
      sides(() => {
        plate(a - 0.75, -b + 0.185, 0.65, 0.16, color, 0.02);
        line(a - 0.18, -b + 0.14, a - 0.18, -0.32, highlight);
      });
    });
  }

  // Two tones per fleck, clipped by the inside of the car, not by its outer silhouette.
  function load(x: number, half: number, span: number, ore: boolean) {
    const palette = ore ? ['#40281f', '#8a4f37', '#93583e', '#743f2b', '#41281f']
      : ['#15191a', '#343637', '#393b3b', '#2d3030', '#141716'];
    c.save();
    c.beginPath();
    c.roundRect(x, -half, span, 2 * half, 0.16);
    c.clip();
    c.fillStyle = shade(-half, half, palette);
    c.fillRect(x, -half, span, 2 * half);
    let seed = Math.round(span * 371 + half * 179);
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const grains = fine ? 185 : 77;
    for (let i = 0; i < grains * span; i++) {
      const px = x + random() * span, py = (2 * random() - 1) * half;
      const d = (0.02 + random() * 0.072) * (fine ? 1 : 1.35);
      const tilt = random() * 1.8 - 0.9;
      c.fillStyle = random() > 0.58 ? '#fff1d820' : '#02000035';
      c.beginPath();
      c.moveTo(px - d, py - d * tilt);
      c.lineTo(px - d * tilt * 0.5, py - d);
      c.lineTo(px + d, py + d * tilt);
      c.lineTo(px + d * tilt * 0.3, py + d);
      c.fill();
      if (fine && i % 4 === 0) line(px - d, py - d * tilt, px - d * tilt * 0.5, py - d, '#f9e1c24a');
    }
    c.restore();
  }

  function gondola(type: 'coal' | 'ore' | 'eaos') {
    const aluminium = type === 'coal', ore = type === 'ore';
    const chord = aluminium ? '#adaea3' : ore ? '#96563d' : '#b94432';
    const wall = aluminium ? '#747873' : ore ? '#6b4132' : '#94372e';
    // Clear inside lengths: TrinityRail 36'10", BethGon II 47'9⅛", Eaos 12.80 m.
    const inside = ore ? 442 * inch : aluminium ? 573.125 * inch : 12.80;
    const half = Math.min(inside / 2, a - 0.30);
    const h = Math.min(ore ? 55 * inch : aluminium ? b - 0.19 : 1.38, b - 0.085);
    const rim = Math.min(0.12, b - h - 0.018);
    const count = aluminium ? 18 : ore ? 11 : 12;
    endsill(wall);
    if (!aluminium) {
      ends(() => {
        plate(half, -b + 0.24, a - half - 0.15, width - 0.48, steel);
        tread(half + 0.08, -b + 0.29, a - half - 0.29, width - 0.58);
      });
    }
    const floor = ore ? ['#352c28', '#625044', '#655246', '#635045', '#43372f']
      : ['#342c28', '#685d53', '#706357', '#6c5f54', '#4a3a32'];
    plate(-half, -h, 2 * half, 2 * h, shade(-h, h, floor), 0.035);
    if (aluminium) {
      // The two lengthwise depressions lie either side of the centre sill.
      // The lower tubs must rise to clear the inboard wheelsets.
      const well = Math.min(half - 0.5, wheelGroups(stamp)[1][0] - 0.44);
      sides(() => {
        plate(-well, -h + 0.11, 2 * well, h - 0.2,
          shade(-h, -0.09, ['#878b82', '#535957', '#353b3a', '#252c2c', '#565c56']), 0.28);
        for (let k = -3; k <= 3; k++) line(k * well / 4, -h + 0.17, k * well / 4, -0.12, '#20232280');
      });
      plate(-well, -0.10, 2 * well, 0.20, '#8d9089');
      ends(() => {
        poly([[well - 0.24, -1.05], [well + 0.36, -h], [well + 0.36, h], [well - 0.24, 1.05]], '#75756f');
        plate(well + 0.36, -h, half - well - 0.36, 2 * h, '#898c82');
        line(well + 0.42, 0, half, 0, '#61645c');
      });
    } else {
      const n = ore ? 7 : 10;
      for (let i = 1; i < n; i++) {
        const x = half * (2 * i / n - 1);
        line(x, -h, x, h, '#34271f99');
        line(x + 0.025, -h, x + 0.025, h, '#f0d9b12e');
      }
      if (ore) for (const y of [-0.43, 0.43]) line(-half, y, half, y, shadow);
      // A vertical inside wall casts its shadow across the floor towards +y.
      if (!stamp.loaded) {
        plate(-half, -h, 2*half, 0.30, '#201b1980', 0, ink, 0);
        for (let i=1; i<count; i++) {
          const x = half * (2*i/count - 1);
          poly([[x-0.08,-h+0.28],[x+0.02,-h+0.41],[x+0.14,-h+0.41],[x+0.08,-h+0.28]],
            '#201b1980', ink, 0);
        }
      }
    }
    if (stamp.loaded) load(-half + 0.05, h - 0.045, 2 * half - 0.1, ore);
    ends(() => {
      plate(-half - 0.045, -h, 2 * half + 0.09, 0.12, shadow, 0, ink, 0);
      plate(half - 0.12, -h, 0.12, 2 * h, shadow, 0, ink, 0);
      plate(half, -h - rim, 0.11, 2 * (h + rim), chord, 0.025);
      for (let i = 0; i <= count; i++) {
        const x = half * (2 * i / count - 1);
        plate(x - 0.065, -b + 0.014, 0.13, b - h, wall, 0.018);
      }
      plate(-half - 0.06, -h - rim, 2 * half + 0.12, rim, chord, 0.025);
      line(-half, -h - rim * 0.72, half, -h - rim * 0.72, highlight, thin);
      if (aluminium) {
        for (const dx of [-1, 1]) plate(dx * (half - 1.62) - 0.58, -h - 0.14, 1.16, 0.175, '#868b86');
      }
      if (type === 'eaos') {
        for (const dx of [-1, 1]) {
          const center = dx * half * 0.5;
          plate(center - 0.9, -b + 0.02, 1.8, rim, '#92382a');
          line(center, -b + 0.02, center, -h + 0.02, ink, 0.048);
          for (const t of [-0.9, 0.9]) plate(center + t - 0.057, -b + 0.012, 0.114, rim + 0.035, '#ad7a56');
        }
      }
      sides(() => {
        const d = ore ? 0.22 : 0.13;
        poly([[half + 0.065, -h - rim], [half - d, -h - rim], [half + 0.065, -h + d]], chord);
        disc(half, -h - 0.04, ore ? 0.063 : 0.042, '#cebea0');
      });
    });
    if (aluminium) {
      // Rotary-coupler end stripe.
      sides(() => plate(-half, -b + 0.048, 0.64, 0.135, '#dca641', 0.012));
    }
  }

  function falns() {
    // DB Falns 183: 11.594 × 1.856 m at the top, two 4.95 m outlets per side.
    const hi = Math.min(11.594 / 2, a - 0.86), lo = 0.085, h = 1.856 / 2;
    const gateEnd = Math.min(10.508 / 2, hi);
    const gateStart = gateEnd - 4.95;
    const oxide = '#974733';
    endsill('#623e32');
    ends(() => {
      plate(hi, -b + 0.17, 0.68, width - 0.34, '#574b41', 0.025);
      tread(hi + 0.15, -b + 0.24, 0.50, width - 0.48);
      sides(() => {
        // Long discharge flaps below the bin, two on each side of the car.
        plate(0, -b + 0.09, hi, b - h, '#583226', 0.02);
        plate(gateStart, -b + 0.04, 4.95, 0.29, '#663728', 0.045);
        line(gateStart, -b + 0.11, gateEnd, -b + 0.11, '#bc7650', 0.05);
        for (const i of [0.08, 0.34, 0.66, 0.92]) {
          plate(gateStart + 4.95 * i - 0.09, -b + 0.016, 0.18, 0.27, '#ac674c', 0.018);
        }
        // The shoulders slope out to the closed lower flaps.
        poly([[0,-h],[0,-b+0.22],[gateEnd,-b+0.22],[hi,-h]],
          shade(-b+0.22,-h,['#613427','#874633','#ac6548']));
        for (let i=1; i<6; i++) line(gateEnd*i/6,-b+0.22,gateEnd*i/6,-h,shadow,0.035);
      });
      plate(lo, -h, hi - lo, 2 * h, shade(-h, h, ['#2f201a','#634435','#a87753','#4b3127','#211a17']), 0.12);
      line(lo, 0, hi, 0, '#b58b65', 0.075);
      for (const x of [lo, hi]) {
        const d = x === lo ? 1 : -1;
        poly([[x,-h], [x + d * 0.95,0], [x,h]], '#6e4e39');
      }
      if (stamp.loaded) load(lo, h - 0.05, hi - lo, true);
      sides(() => {
        for (const x of [lo, hi]) {
          const d = x === lo ? 1 : -1;
          poly([[x,-h],[x + d * 0.37,-h],[x,-h + 0.32]], '#7b402b');
        }
        plate(0, -h - 0.11, hi + 0.08, 0.11, oxide, 0.03);
        line(lo, -h - 0.06, hi, -h - 0.06, highlight);
      });
      plate(hi, -h, 0.11, 2 * h, oxide);
      line(hi + 0.66, -h, hi + 0.66, h, '#d9ba82', 0.045);
    });
    plate(-lo, -h, 2 * lo, 2 * h, '#ad5c3e');
    line(-0.04, -h, -0.04, h, highlight);
    plate(-hi - 0.47, -0.33, 0.35, 0.66, '#50504b', 0.03);
    disc(-hi - 0.29, 0.13, 0.092, yellow);
  }

  function highCube() {
    const half = a - 0.23, h = Math.min(114.875 * inch / 2, b - 0.1);
    endsill('#86582d');
    plate(-half, -h, 2 * half, 2 * h,
      shade(-h, h, ['#818078','#ded8c8','#cfccbe','#ada99e','#757874']), 0.055);
    const step = half / 8;
    // Each pressed roof panel has a high spine and shallow diagonal flanks.
    for (let i = -8; i < 8; i++) {
      const x = (i + 0.5) * step;
      line(x - step / 2, -h, x - step / 2, h, '#777875', thin * 1.5);
      sides(() => {
        poly([[x-0.37*step,-0.085],[x-0.21*step,-h+0.1],[x+0.21*step,-h+0.1],[x+0.37*step,-0.085]],
          '#a4a397', '#736f68');
        line(x - 0.26*step, -0.13, x - 0.15*step, -h + 0.16, highlight, 0.055);
        line(x + 0.32*step, -0.13, x + 0.18*step, -h + 0.14, shadow, thin);
      });
    }
    line(-half, -0.02, half, -0.02, '#e8e4d5', 0.057);
    ends(() => {
      plate(half - 0.11, -h, 0.13, 2*h, '#815429');
      plate(-half, -b + 0.045, 2 * half, 0.132, '#bd842e');
      line(-half, -b + 0.08, half, -b + 0.08, '#edc578', 0.028);
      const door = 144 * inch;
      plate(-door/2, -b + 0.018, door, 0.13, '#363731');
      for (const x of [-1.67, -0.40, 0.40, 1.67]) plate(x - 0.064, -b + 0.014, 0.128, 0.153, '#ccad77');
    });
  }

  function hbbins() {
    const half = Math.min(14.236 / 2, a - 0.28), h = b - 0.38;
    endsill('#73362b');
    sides(() => {
      // Two aluminium sliding sections tuck under the fixed roof's eaves.
      for (const d of [-1,1]) {
        const x = d === 1 ? 0.10 : -half;
        plate(x, -b + 0.05, half - 0.10, 0.45,
          shade(-b, -h, ['#633a2c','#a65239','#aa684f','#7d4634']), 0.03);
        for (let i=1; i<6; i++) line(x+i*half/6, -b + 0.08, x+i*half/6, -h, '#5b392e', 0.043);
      }
      plate(-half, -h - 0.14, half * 2, 0.13, '#61554a', 0.018);
      line(-half, -h - 0.11, half, -h - 0.11, '#c59d79', 0.053);
      plate(-0.078, -b + 0.015, 0.156, 0.29, '#6a3728');
    });
    plate(-half, -h, half*2, 2*h, shade(-h,h,['#807e74','#d5d0bf','#e3dfce','#c3bdae','#64645e']), 0.07);
    for (let i=1; i<10; i++) {
      const x = (i-5) * half / 5;
      line(x, -h, x, h, '#6562598c');
      line(x+0.035, -h, x+0.035, h, highlight);
    }
    ends(() => {
      // The sliding-wall actuator sits over the end crossmember.
      plate(half,-b+0.19,a-half-0.17,width-0.38,'#5e4136',0.018);
      for (const y of [-0.875,0.875]) plate(half,y-0.105,a-half-0.14,0.21,'#714739',0.023);
      plate(half - 0.085, -b + 0.13, 0.15, width - 0.26, '#964d34', 0.02);
      line(half + 0.13, -h, half + 0.13, h, '#b7a788', 0.044);
      for (const y of [-h,h]) disc(half+0.13, y, 0.068, yellow);
    });
  }

  // Inset of the painted casting relative to the container's outer corner.
  // Use the actual box layout also on an empty car so it stays put on unload.
  function sockets(count: number, index: number) {
    const box = boxBounds(length, width, count, index, modelId);
    return { left: box.x + 0.117, right: box.x + box.length - 0.117, y: box.y + 0.092 };
  }

  function wellCar() {
    // Greenbrier Maxi-Stack I clear opening 40'2" × 9'1½".
    const half = Math.min(482 * inch / 2, a - 1.22);
    const h = Math.min(109.5 * inch / 2, b - 0.14);
    const box = sockets(1, 0);
    const ochre = '#c48a32', lip = '#f0bf63';
    endsill('#906127');
    // Open steel well: crossbearers sit below the side flanges.
    for (const x of [box.left, -half/2, 0, half/2, box.right]) {
      const w = x === 0 ? 0.34 : 0.21;
      plate(x - w/2, -h, w, 2*h, '#615749');
      line(x - w/2 + 0.04, -h, x - w/2 + 0.04, h, '#94856d');
    }
    ends(() => {
      line(0,-h,half/2,h,ink,0.15);
      line(0,-h,half/2,h,'#766755',0.095);
      line(half/2,h,half,-h,ink,0.15);
      line(half/2,h,half,-h,'#766755',0.095);
      plate(half,-h,a-half-0.16,h*2,'#795b35',0.07);
      plate(half+0.03,-h,0.17,2*h,lip,0.015);
      tread(half+0.22,-h+0.06,a-half-0.50,h*2-0.12);
      plate(half+0.24,-0.17,a-half-0.51,0.34,ochre);
    });
    // Finish both raised ends before the two continuous top chords.
    sides(() => {
      plate(-half, -h+0.018, 2*half, 0.15, '#745630', 0.02);
      for (const x of [box.left, -0.17, 0.17, box.right]) {
        plate(x-0.117,-h,0.234,h+box.y+0.10,'#b18e55',0.025);
        disc(x,box.y,0.049,ink);
      }
      poly([[-a+0.21,-h+0.27],[-half-0.07,-b+0.025],[half+0.07,-b+0.025],[a-0.21,-h+0.27],
        [a-0.21,-h+0.46],[half,-h],[-half,-h],[-a+0.21,-h+0.46]],ochre);
      line(-half,-b+0.09,half,-b+0.09,lip,0.066);
      line(-half,-h+0.02,half,-h+0.02,shadow,0.05);
      for (let i=-4; i<=4; i++) {
        plate(i*half/4-0.049,-b+0.044,0.098,b-h-0.057,'#b18243');
      }
      for (const sign of [-1,1]) {
        const x = sign * (a-0.39);
        line(x,-h+0.2,x,-0.3,lip,0.06);
        for (const y of [-h+0.2,-0.3]) disc(x,y,0.05,lip);
      }
    });
  }

  function sgns() {
    const rim = '#427590', edge = '#83b0bc';
    const [inner, outer] = wheelGroups(stamp)[1];
    const pivot = (inner + outer) / 2;
    const middle = sockets(3, 1), end = sockets(3, 2);
    const joint = (middle.right + end.left) / 2;
    endsill(rim);
    // Continuous centre spine with open bays either side. The railway is
    // visible through the bays and the box layer covers the frame on load.
    plate(-a, -0.29, length, 0.58, '#345367');
    ends(() => {
      line(-a,-0.235,a,-0.235,edge,0.038);
      plate(-a+0.08,-b+0.055,length-0.16,0.16,rim,0.018);
      line(-a+0.15,-b+0.084,a-0.15,-b+0.084,edge,0.037);
      for (const [x,w] of [[joint/2,0.17], [joint,end.left-middle.right+0.31],
        [joint*1.5,0.17], [joint*2,0.17], [end.right,0.39]]) {
        plate(x-w/2,-b+0.1,w,width-0.2,rim,0.02);
        line(x-w/2+0.034,-b+0.12,x-w/2+0.034,b-0.12,edge);
      }
      plate(pivot-0.24,-b+0.14,0.48,width-0.28,'#395969',0.025);
      line(pivot,-b+0.19,pivot,b-0.19,'#62899c',0.25);
      for (const x of [middle.right, end.left, end.right]) {
        sides(() => {
          plate(x-0.15,middle.y-0.22,0.30,0.39,rim,0.018);
          plate(x-0.095,middle.y-0.105,0.19,0.21,yellow,0.04);
          disc(x,middle.y,0.043,ink);
        });
      }
      // Centre brake gear and air receivers remain visible on an empty chassis.
      for (const x of [0.33,1.12]) plate(x-0.03,-0.83,0.135,0.58,'#3a5b6d');
      plate(0.15,-0.78,1.12,0.38,shade(-0.78,-0.4,['#454844','#9a9c91','#3d413e']),0.15);
      line(-0.05,-0.26,0.28,-0.57,steel,0.057);
      for (const x of [0.33,1.12]) plate(x,-0.81,0.075,0.42,'#4f6266');
      line(a-0.14,-1.21,a-0.14,-0.32,yellow,0.049);
    });
  }

  function inspectionCover(x: number, y: number, radius: number, paint: string) {
    disc(x+0.04,y+0.04,radius+0.045,shadow,ink,0);
    disc(x,y,radius,'#88897f');
    disc(x,y,radius*0.76,paint);
    plate(x-radius-0.02,y-0.049,2*radius+0.04,0.098,'#999b8e',0.018);
    if (fine) for (let i=0; i<8; i++) {
      const t = (i+0.5)*Math.PI/4;
      disc(x+radius*0.87*Math.cos(t),y+radius*0.87*Math.sin(t),0.02,'#cfc2a7');
    }
  }

  function tank(american: boolean) {
    // Preserve the DOT-117 jacket's length/diameter ratio on the shorter
    // legacy chassis. Wascosa's 14.64 × 2.93 m shell fits directly.
    const barrel = american ? 648.6875 * inch : 14.64;
    const diameter = american ? 127.9375 * inch : 2.93;
    const scale = Math.min(1, (length - (american ? 1.18 : 0.76)) / barrel, (width - 0.02) / diameter);
    const half = barrel * scale / 2, h = diameter * scale / 2;
    const color = american ? '#353836' : '#235578';
    const rim = american ? '#868783' : '#96adba';
    const ramp = american ? ['#171b19','#525552','#747572','#484946','#2e3332','#111514']
      : ['#143447','#346b92','#5790b3','#35769e','#1f557d','#132b3e'];
    endsill('#393b36');
    ends(() => {
      plate(a-1.48,-b+0.27,1.28,width-0.54,'#393c39',0.06);
      tread(half,-b+0.34,a-half-0.18,width-0.68);
    });
    // Shallow dished ends. Keep the upper quadrant highlight within the jacket.
    const end = half - 0.78;
    c.beginPath();
    c.moveTo(-end,-h);
    c.lineTo(end,-h);
    c.bezierCurveTo(half+0.26,-h,half+0.26,h,end,h);
    c.lineTo(-end,h);
    c.bezierCurveTo(-half-0.26,h,-half-0.26,-h,-end,-h);
    c.closePath();
    c.fillStyle=shade(-h,h,ramp);
    c.fill();
    c.strokeStyle=ink;
    c.lineWidth=american ? 0.044 : 0.02;
    c.stroke();
    ends(() => {
      line(-end,-h+0.06,end,-h+0.06,color,0.06);
      for (let i=1;i<=4;i++) {
        const x=end*i/4;
        line(x,-h+0.03,x,h-0.03,shadow,thin*1.5);
        line(x-0.036,-h+0.06,x-0.036,h-0.06,'#fffae837',thin);
      }
      if (american) {
        // Only the upper edge of the full-height head shield is visible.
        plate(half+0.02,-h+0.07,0.095,2*h-0.14,'#232623',0.035);
        for (let i=-2;i<=2;i++) plate(end*i*0.42-0.16,-h+0.08,0.32,0.054,yellow,0.01);
      }
    });
    const deck = american ? 1.49 : 1.82;
    const guard = american ? 0.87 : 0.77;
    plate(-deck+0.08,-guard+0.09,2*deck,2*guard,shadow,0.07,ink,0);
    sides(() => {
      tread(-deck,-guard,2*deck,0.38);
      for (const x of [-0.28,0.28]) line(x,-h+0.05,x,-guard+0.15,rim,0.058);
      for(let y=-h+0.13;y<-guard;y+=0.13) line(-0.28,y,0.28,y,'#9a9e98',0.045);
      for (const sign of [-1,1]) {
        line(sign*0.32,-guard,sign*deck,-guard,rim,0.052);
        for (const t of [0.32,deck*0.62,deck]) disc(sign*t,-guard,0.044,'#bcc5b8');
      }
    });
    ends(() => {
      tread(deck-0.22,-guard+0.36,0.22,2*guard-0.72);
      line(deck,-guard,deck,guard,rim,0.052);
    });
    if (american) {
      inspectionCover(-0.65,0,0.36,'#313431');
      plate(-0.08,-0.39,0.93,0.78,'#1b1e1b',0.13,'#8a8b81',0.06);
      for (const side of [-1,1]) {
        disc(0.43,side*0.16,0.115,'#97917c');
        disc(0.43,side*0.16,0.055,'#504f4b');
      }
      disc(1.05,0,0.13,'#959588');
      disc(1.05,0,0.08,'#454742');
    } else {
      inspectionCover(0.12,0,0.34,'#447699');
      inspectionCover(-0.81,0,0.22,'#79949f');
      line(0.54,0.27,1.26,0.27,'#a6afa9',0.072);
      for (const x of [0.67,1.15]) {
        line(x,0.27,x,0.04,'#a6afa9',0.066);
        disc(x,0,0.13,'#889b9b');
        disc(x,0,0.075,'#34454b');
        line(x-0.06,0,x+0.06,0,'#d2cbb9',0.029);
        line(x,-0.06,x,0.06,'#d2cbb9',0.029);
      }
      line(-a+0.17,-0.99,-a+0.17,0.99,'#d9c493',0.055);
      plate(-a+0.17,0.49,0.24,0.63,'#505249',0.023);
      disc(-a+0.29,0.76,0.105,yellow);
    }
  }

  switch (modelId) {
    case 'BETHGON': return gondola('coal');
    case 'ORE_GON': return gondola('ore');
    case 'EAOS': return gondola('eaos');
    case 'FALNS': return falns();
    case 'HICUBE_BOX': return highCube();
    case 'HBBINS': return hbbins();
    case 'WELL_CAR': return wellCar();
    case 'SGNS': return sgns();
    case 'DOT_117': return tank(true);
    case 'ZACNS': return tank(false);
    default: throw new Error('未知欧美货车型号 ' + modelId);
  }
}
