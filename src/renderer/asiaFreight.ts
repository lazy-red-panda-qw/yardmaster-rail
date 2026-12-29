import { boxBounds, type Stamp } from './vehicleMaterials';
import { wheelGroups } from './underframe';
import { createVehiclePen, type Pen } from './vehiclePen';

// +x is the hand-brake end. Body lengths follow the current game, including
// legacy saves. See tools/vehicle-review/models.json.
export function paintAsiaFreight(c: Pen, stamp: Stamp, fine: boolean) {
  const { length, width, modelId } = stamp;
  const a = length / 2, b = width / 2;
  const { plate, disc, line, poly, shade, grille, sides, ends, thin, ink } = createVehiclePen(c, fine);
  const rim = '#908e81', black = '#343a39', metal = '#626760', glint = '#ddd8c6', rust = '#765543';

  // Surface wear and aggregate are deterministic at every zoom.
  let seed = (stamp.variant + 3) * 117;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function bolt(x: number, y: number) {
    if (fine) disc(x, y, 0.023, '#dad6be', '#353731', 0.009);
  }
  function rail(x: number, y: number, u: number, v: number, color: string) {
    line(x + 0.025, y + 0.047, u + 0.025, v + 0.047, '#26282160', 0.059);
    line(x, y, u, v, ink, 0.059);
    line(x, y, u, v, color, 0.032);
  }
  function grating(x: number, y: number, w: number, h: number, color: string) {
    plate(x + 0.045, y + 0.066, w, h, '#201f1a51', 0.02, ink, 0);
    plate(x, y, w, h, color, 0.02);
    for (let t = x + 0.065; t < x + w - 0.04; t += fine ? 0.08 : 0.14) {
      line(t, y + 0.035, t, y + h - 0.035, '#26332e9b', fine ? 0.024 : 0.043);
    }
    if (fine) {
      for (let d = y + 0.07; d < y + h; d += 0.14) {
        line(x + 0.03, d, x + w - 0.03, d, '#fffae073', 0.012);
      }
    }
  }
  function wheel(x: number, y: number, color: string) {
    disc(x, y, 0.177, color);
    disc(x, y, 0.131, '#3b3d38');
    for (let i = 0; i < 3; i++) {
      const dx = 0.14 * Math.cos(i * Math.PI / 3), dy = 0.14 * Math.sin(i * Math.PI / 3);
      line(x - dx, y - dy, x + dx, y + dy, color, 0.027);
    }
    disc(x, y, 0.04, color);
  }

  function gondola(improved: boolean) {
    const lip = improved ? '#666b68' : '#615e55';
    // Both bodies have a 13 m interior. The 3 m game envelope is narrower
    // than the factory width, so retain the opening-to-envelope ratio.
    const x = Math.min(a - 0.20, 6.50);
    const y = b * (improved ? 2.890 / 3.180 : 2.892 / 3.242);
    const jamb = x * 1.62 / 13;
    plate(-a, -b + 0.14, length, width - 0.28, black, 0.04, ink, 0.054);
    // Panels are below the top chord. Do not draw transverse stiffeners
    // across the open cavity, or studs through the load.
    plate(-x, -y, 2*x, 2*y, shade(-y, y, ['#262928', '#4f524c', '#55544d', '#3e403b']));
    if (stamp.loaded) {
      const ore = stamp.variant === 1;
      const margin = ore ? 0.18 : 0.068;
      const fill = shade(-y, y, ore
        ? ['#452e21', '#956147', '#7e4932', '#603b2e', '#493327']
        : ['#1b1e20', '#4e5354', '#393e40', '#303234', '#1d2020']);
      const peaks = ore ? 4 : 5;
      const wave = (r: number) => Math.sin(Math.PI * r * peaks) ** 2;
      const profile: [number, number][] = [];
      for (const side of [-1, 1]) {
        for (let i = 0; i <= 120; i++) {
          const r = side < 0 ? i/120 : 1 - i/120;
          const height = y - margin - 0.07 * random() - (ore ? 0.17 : 0.065) * (1 - wave(r));
          profile.push([(2*r - 1) * (x - margin), side * height]);
        }
      }
      poly(profile, fill);
      c.save();
      c.clip();
      // The downhill edge follows an irregular ridge, not separate piles.
      const slope: [number, number][] = [[-x, y], [x, y]];
      for (let i = 120; i >= 0; i--) {
        const r = i / 120;
        slope.push([x * (2*r-1), 0.12 - wave(r)*0.19 + random()*0.17]);
      }
      poly(slope, '#16171822', ink, 0);
      const chips = fine ? 1680 : 710;
      for (let i = 0; i < chips; i++) {
        const u = x * (random()*2 - 1), v = y * (random()*2 - 1);
        const d = (0.024 + random() ** 2 * 0.095) * (ore ? 1.28 : 1);
        const tip = (random() - 0.5) * d;
        const h = d * (0.32 + random()*0.62);
        const lit = random() > 0.56;
        poly([[u-d*0.8,v-tip], [u+tip,v-h], [u+d,v+tip], [u-tip,v+h]],
          lit ? (ore ? '#efbb8154' : '#dce2e136') : '#130f105e', ink, 0);
        if (fine && d > 0.095) line(u-d*0.8, v-tip, u+tip,v-h, '#e4d3b953', 0.011);
      }
      c.restore();
    } else {
      for (let i = 1; i < 6; i++) {
        const u = (i-3)*x/3;
        line(u, -y, u, y, '#292c2a', 0.032);
        if (fine) line(u+0.034,-y,u+0.034,y,'#989586',0.012);
      }
      for (let i = 0; i < 190; i++) {
        const u = (random()*2 - 1)*(x-0.29), v = (random()*2 - 1)*(y-0.08);
        line(u, v, u+random()*0.26, v + 0.04, i%3 ? '#efe7cb20' : '#25252161', thin);
      }
    }
    ends(() => {
      plate(-x,-y,2*x,0.23,'#16191551',0,ink,0);
      plate(-x,-y,0.14,2*y,'#16191544',0,ink,0);
      plate(-x-0.12,-b+0.061,2*x+0.24,0.13,lip,0.013);
      line(-x,-y,x,-y,rim,thin*1.2);
      plate(x, -y-0.09, 0.15, 2*y+0.18, lip, 0.02);
      for (const u of [-x, x]) {
        poly([[u,-y],[u-Math.sign(u)*0.26,-y],[u,-y+0.21]],lip);
        bolt(u-Math.sign(u)*0.059,-y+0.053);
      }
      // The revised C70E has continuous top rails. The earlier C70 retains
      // a pair of central side doors with hinges at either jamb.
      // Seven lower doors on the improved C70E, three on each side of the
      // central pair on the C70. Only post caps are above the upper chord.
      const pitch = improved ? 1.78 * x / 6.50 : (x - jamb) / 3;
      const posts = improved ? [0.5*pitch, 1.5*pitch, 2.5*pitch, x]
        : [jamb, jamb+pitch, jamb+2*pitch, x];
      for (const d of posts) {
        for (const u of [-d,d]) {
          plate(u-0.071,-b+0.009,0.142,0.133,metal,0.015);
          bolt(u,-b+0.075);
        }
      }
      if (!improved) {
        // Keep the two jambs at the opening, below the continuous top rail.
        plate(-jamb-0.04,-b+0.02,2*jamb+0.08,0.124,rust,0.02);
        for (const u of [-jamb,0,jamb]) plate(u-0.036,-b+0.027,0.072,0.15,'#aa9881',0.014);
        line(-jamb,-b+0.15,jamb,-b+0.15,rim,0.032);
      }
      line(-x-0.16,-0.99,-x-0.16,-0.42,glint,0.039);
    });
  }

  function coveredVan(japanese: boolean) {
    const cap = a - (japanese ? 0.27 : 0.17), y = b - 0.13;
    const paint = japanese ? '#8f5543' : '#494a47';
    const crown = japanese
      ? ['#533131','#b47250','#c48160','#b06b51','#945841','#723d31','#4b302b']
      : ['#292e31','#505954','#77817e','#6a7470','#4e5654','#303638'];
    plate(-a,-b+0.15,2*a,2*b-0.3,black,0.055);
    sides(() => {
      // A P70 door occupies the central opening. Both leaves run onto
      // the free lengths of rail on either side. Wamu has four side doors.
      const jamb = japanese ? cap / 2 : cap * 2.539 / 16.094;
      const track = japanese ? cap-0.1 : jamb*2;
      plate(-track,-b+0.022,2*track,0.19,paint,0.034);
      if (!japanese) {
        for (const left of [-jamb,0]) {
          plate(left+0.016,-b+0.024,jamb-0.032,0.106,'#727771',0.014);
        }
      }
      line(-track,-b+0.051,track,-b+0.051,glint,0.019);
      for (const u of [-track,-jamb,0,jamb,track]) {
        plate(u-0.045,-b+0.012,0.09,0.12,black,0.016);
        bolt(u,-b+0.067);
      }
    });
    plate(-cap,-y,2*cap,2*y,shade(-y,y,crown),0.06,ink,0.048);
    const panels = japanese ? 9 : 7;
    for (let i=1; i<panels; i++) {
      const u = cap*(2*i/panels - 1);
      line(u,-y+0.025,u,y-0.025,'#171a185e', japanese ? 0.088 : 0.025);
      line(u-0.026,-y+0.025,u-0.026,y-0.025,'#f0ebd774', japanese ? 0.035 : 0.012);
    }
    if (japanese) {
      sides(() => {
        line(-cap+0.06,-0.83,cap-0.06,-0.83,'#542e2760',0.024);
        line(-cap+0.06,-0.86,cap-0.06,-0.86,'#ffa87683',thin);
      });
    } else {
      // The 2024 roof has fixed louvres close to the ends.
      sides(() => {
        line(-cap+0.08,-0.92,cap-0.08,-0.92,'#d7ddd276',0.03);
        line(-cap+0.08,-1.09,cap-0.08,-1.09,'#17181566',0.037);
        for (const u of [cap-0.83, -cap+0.83]) {
          plate(u-0.48,-y+0.047,0.96,0.37,'#4d5553',0.036);
          grille(u-0.43,-y+0.09,0.86,0.27,false);
        }
      });
    }
    ends(() => {
      line(-cap,-y+0.047,cap,-y+0.047,'#b1a99c',0.023);
      plate(cap-0.078,-y,0.085,2*y,paint,0.013);
      bolt(cap-0.036,-y+0.06);
    });
  }

  function woodDeck() {
    // The dimensioned 15.4 × 2.96 m load bed sits between steel end
    // platforms. The rail lips and pockets cover its outer edges.
    const x = Math.min(a-0.24, 15.40/2), y = Math.min(b-0.02, 2.96/2);
    plate(-a,-b+0.03,length,width-0.06,black,0.04,ink,0.043);
    const tones=['#917557','#a28b6b','#957d61','#87735b','#a0896d'];
    const pieces = Math.max(1,Math.round(x*2/0.26)), pitch=x*2/pieces;
    for (let i=0; i<pieces; i++) {
      const u = -x + pitch*i;
      const tone = tones[Math.floor(random()*tones.length)];
      plate(u,-y,pitch,2*y,tone,0,'#4f463c',0.014);
      line(u+0.027,-y,u+0.027,y,'#dfcdad86',thin);
      if (fine) {
        for (let j=0; j<4; j++) {
          const v = (random()*2-1)*(y-0.5), dx=pitch*(j+0.5)/4;
          line(u+dx,v,u+dx-0.018,v+0.32+0.16*random(),'#4e423a4b',0.012);
        }
        for (const v of [-y+0.23,-0.28,0.28,y-0.23]) bolt(u+pitch/2,v);
      }
    }
    ends(() => {
      plate(-x,-b+0.015,2*x,0.145,'#545956',0.012);
      if (a-x > 0.34) grating(x+0.22,-b+0.17,a-x-0.25,width-0.34,metal);
      plate(x,-b+0.085,0.21,width-0.17,'#505854',0.024);
      for (const v of [-1.1,-0.38,0.38,1.1]) plate(x-0.08,v-0.09,0.21,0.18,rim,0.02);
      for (let i=0; i<12; i++) {
        const u=(x-0.41)*(i/5.5-1);
        plate(u-0.095,-b+0.02,0.19,0.11,'#242a29',0.01,rim);
      }
    });
    sides(() => {
      for (const {u,v} of fittingCenters(2)) {
        plate(u-0.129,v-0.186,0.258,0.372,'#393f40',0.026);
        plate(u-0.08,v-0.12,0.16,0.24,'#b69556',0.036);
        line(u-0.057,v,u+0.057,v,ink,0.032);
      }
    });
  }

  // Use the actual corner castings drawn by paintBody.container. The
  // one-sided Koki platform shifts the entire load and both rows of locks.
  function fittingCenters(count: number) {
    const points: {u: number; v: number}[] = [];
    for (let i=0; i<count; i++) {
      const box = boxBounds(length,width,count,i,modelId);
      const v = box.y + 0.092;
      points.push({u:box.x + 0.116,v}, {u:box.x + box.length - 0.116,v});
    }
    return points;
  }

  function skeleton() {
    const beam = '#869092', highlight = '#bfc4bd';
    const axles = wheelGroups(stamp)[1];
    const bolster = (axles[0] + axles[1])/2;
    function girder(x: number, y: number, u: number, v: number, w: number) {
      line(x,y,u,v,ink,w);
      line(x,y,u,v,beam,w-0.04);
      if (fine) line(x+0.023,y-0.023,u+0.023,v-0.023,highlight,0.016);
    }
    // The air reservoir hangs below the cross-brace and sill. Between
    // members the open bays remain transparent down to the track layer.
    plate(-a+2.73,-0.81,1.06,0.54,shade(-0.81,-0.27,['#353d3e','#858f90','#3e4646']),0.12);
    for(const x of [-a+2.92,-a+3.60]) line(x,-0.87,x,-0.16,black,0.078);
    plate(-a,-0.285,length,0.57,'#677278',0.016);
    ends(() => {
      girder(-a,-b+0.118,a,-b+0.118,0.216);
      girder(-a,-0.214,a,-0.214,0.135);
      girder(a-0.135,-b+0.09,a-0.135,b-0.09,0.235);
      girder(bolster,-b+0.13,bolster,b-0.13,0.32);
      girder(bolster-0.03,-b+0.14,bolster-2.10,-0.18,0.145);
      girder(bolster-0.03,b-0.14,bolster-2.10,0.18,0.145);
      girder(a-0.18,-b+0.13,a-1.42,-0.18,0.14);
      girder(a-0.18,b-0.13,a-1.42,0.18,0.14);
      line(-a,-0.22,a,-0.22,highlight,thin);
      line(-a+0.12,-b+0.061,a-0.12,-b+0.061,highlight,0.021);
      poly([[a-0.51,-b+0.04],[a-0.04,-b+0.04],[a-0.04,-b+0.52]],beam);
    });
    const locks = fittingCenters(5);
    sides(() => {
      for (let i=1; i<locks.length-1; i+=2) {
        const x = (locks[i].u + locks[i+1].u)/2;
        girder(x,-b+0.14,x,-0.18,0.158);
        poly([[x-0.184,-b+0.12],[x+0.184,-b+0.12],[x+0.075,-b+0.48],[x-0.075,-b+0.48]],beam);
      }
      // The outer receptacles are shared. Only intermediate pairs
      // need additional seats for the two- and three-box arrangements.
      for (const pattern of [locks, fittingCenters(3).slice(1,-1), fittingCenters(2).slice(1,-1)]) {
        for (const {u,v} of pattern) {
          // The recessed seat stays inside the side sill. Only the
          // folding tongue projects inboard towards the container corner.
          plate(u-0.084,-b+0.027,0.168,0.18,'#5c666a',0.02);
          plate(u-0.047,v-0.090,0.094,0.180,'#cab068',0.018,ink,0.015);
          bolt(u,v);
        }
      }
    });
    // One brake platform. Its actuator and step sit outside the open bays.
    grating(a-0.64,-1.03,0.53,2.06,beam);
    rail(a-0.116,-1.07,a-0.116,1.07,highlight);
    wheel(a-0.36,-0.74,'#d7ac52');
    for(const v of [-0.08,0.08]) line(-a+0.12,v,a-0.72,v,ink,0.043);
  }

  function hatch(x: number, y: number, r: number, color: string) {
    disc(x+0.043,y+0.065,r+0.042,'#191d1b55',ink,0);
    disc(x,y,r+0.037,'#464e4d');
    disc(x,y,r,color);
    disc(x,y,r*0.79,shade(y-r,y+r,[glint,color,metal]),ink,thin);
    for(let i=0; i<12; i++) {
      const u = Math.cos(i*Math.PI/6)*r*0.9;
      const v = Math.sin(i*Math.PI/6)*r*0.9;
      bolt(x+u,y+v);
    }
    plate(x-r-0.058,y-0.126,0.136,0.252,metal,0.018);
    plate(x-r,y-0.052,2*r+0.094,0.104,'#616662',0.018);
    line(x-r,y-0.024,x+r,y-0.024,glint,thin);
    plate(x+r-0.05,y-0.093,0.16,0.186,rim,0.019);
    bolt(x+r+0.03,y);
  }

  function sideLadder(x: number, paint: string) {
    for(let y=0.71; y<b-0.052; y+=0.16) {
      line(x-0.21,y,x+0.21,y,ink,0.064);
      line(x-0.21,y,x+0.21,y,paint,0.033);
    }
    for (const d of [-0.22,0.22]) rail(x+d,0.606,x+d,b-0.057,paint);
  }

  function tankEnds(color: string) {
    ends(() => {
      // Stub bolster, slotted end platform, brake pipes and corner steps.
      plate(a-2.08,-0.44,1.99,0.88,black,0.035);
      plate(a-0.23,-b+0.12,0.21,width-0.24,metal,0.028);
      grating(a-0.66,-b+0.22,0.56,width-0.44,metal);
      for (const y of [-0.93,0.93]) {
        line(a-2.08,y,a-0.36,y,black,0.14);
        line(a-2.08,y,a-0.36,y,rim,0.063);
      }
      rail(a-0.105,-b+0.26,a-0.105,b-0.26,color);
      for (const d of [-1,1]) {
        rail(a-0.124,d*(b-0.26),a-0.49,d*(b-0.26),color);
        plate(a-0.35,d*(b-0.12)-0.075,0.26,0.15,black,0.024);
      }
    });
    wheel(a-0.38,-0.74,'#cead68');
  }

  function tank() {
    const dry = modelId === 'TAKI_1300';
    const chinese = modelId === 'G70K';
    const green = !dry && !chinese;
    const paint = dry ? '#d7d8ce' : green ? '#598276' : '#acaea6';
    const steel = dry ? '#9ea6a6' : green ? '#415e55' : '#636864';
    tankEnds(steel);
    // Project the G70K barrel from its own 10.7 × 3 m dimensions. The
    // remaining legacy length belongs to the two stub frames, not the tank.
    const rad = chinese ? Math.min(b-0.026, 1.50) : b - (dry ? 0.16 : 0.057);
    const x = chinese ? Math.min(a-0.65, 10.70/2) : a-0.65;
    const side = green ? rad-0.104 : rad;
    const colors = green
      ? ['#696f73','#41675c','#76a290','#699080','#568573','#507762','#426858','#365449','#454f52']
      : ['#6a716e','#b9bdb9','#e3e4d9','#e9e9df','#d7d9d0','#c8c9be','#abb1ae','#838b89','#5e6663'];
    // A pressed shallow end head has much less overhang than a hemisphere.
    // Taki 1000 has a pronounced wider centre barrel over the low frame.
    c.beginPath();
    c.moveTo(-x,0);
    for (const sign of [-1,1]) {
      c.bezierCurveTo(sign*x,sign*side*0.55,sign*(x-0.24),sign*side,sign*(x-0.65),sign*side);
      c.lineTo(sign*(x-2.05),sign*side);
      c.lineTo(sign*(x-2.52),sign*rad);
      c.lineTo(-sign*(x-2.52),sign*rad);
      c.lineTo(-sign*(x-2.05),sign*side);
      c.lineTo(-sign*(x-0.65),sign*side);
      c.bezierCurveTo(-sign*(x-0.24),sign*side,-sign*x,sign*side*0.55,-sign*x,0);
    }
    c.closePath();
    c.fillStyle=shade(-rad,rad,colors);
    c.fill();
    c.lineWidth=0.046;
    c.strokeStyle=ink;
    c.stroke();
    c.save();
    c.clip();
    const band = dry ? '#334d74' : green ? '#a4abac' : '#a14a41';
    ends(() => {
      const pos = -side+0.076;
      line(-x,pos,x,pos,band,dry ? 0.107 : 0.069);
      line(-x,pos+0.062,x,pos+0.062,'#ffffef88',thin);
      for (const u of [x-0.66,x-2.1,1.59]) {
        line(u,-rad,u,rad,'#1f292744',0.031);
        line(u-0.027,-rad,u-0.027,rad,'#fffbe2aa',thin);
      }
      if (fine) for (let i=0; i<47; i++) {
        const u = x * (random()*2 - 1);
        const y = (random()-0.5)*2*side;
        line(u,y,u-0.03,y+0.05+random()*0.14,'#51433522',0.011);
      }
    });
    c.restore();
    // The G70K carries an end ladder and a longitudinal path to the dome.
    if (chinese) {
      grating(1.34,-0.237,x-1.55,0.474,'#979c94');
      for (const y of [-0.215,0.215]) rail(x-0.28,y,a-0.46,y,steel);
      for (let t=x-0.21;t<a-0.44;t+=0.15) line(t,-0.21,t,0.21,steel,0.045);
    }
    const span = dry ? 1.35 : green ? 1.88 : 1.51;
    // Separate catwalks flank the opening. The ladder follows the near
    // side only on Taki 1300, whereas Taki 1000 has both approaches.
    sides(() => {
      grating(-span,-0.73,2*span,0.346,steel);
      if (green) sideLadder(-0.92,paint);
    });
    if (dry) sideLadder(-0.84,paint);
    for (const sign of [-1,1]) grating(sign*(span-0.19)-0.16,-0.382,0.32,0.764,steel);
    if (chinese) {
      for (const u of [-0.83,0.83]) {
        disc(u,0,0.184,steel);
        disc(u,0,0.121,'#a7a598');
        disc(u,0,0.061,ink);
      }
    }
    if (green) {
      for (const u of [-1.23,0.93,1.30]) {
        disc(u,-0.076,0.122,'#2b4c40');
        disc(u,-0.076,0.072,rim);
      }
      line(0.96,0.033,1.24,0.033,'#c5d0b5',0.033);
    }
    hatch(0,0,dry ? 0.47 : 0.40,paint);
    for(const sign of [-1,1]){
      const y=sign*0.69;
      const gap=green || (dry && sign===1);
      const entry=green ? -0.92 : -0.84;
      if (gap) {
        rail(-span,y,entry-0.23,y,glint);
        rail(entry+0.23,y,span,y,glint);
      } else rail(-span,y,span,y,glint);
      for (const t of [-span,-0.39,0.39,span]) disc(t,y,0.042,glint,ink,0.012);
    }
  }

  function coveredHopper() {
    // Hoki 1000 is the covered powder hopper. Its roof conceals the
    // contents and the pneumatic discharge slopes, even on a loaded train.
    tankEnds('#d6d7cc');
    const end = a-0.82, y = b-0.04;
    poly([[-end+0.72,-y],[end-0.72,-y],[end,-y+0.35],[end,y-0.35],
      [end-0.72,y],[-end+0.72,y],[-end,y-0.35],[-end,-y+0.35]],
      shade(-y,y,['#828886','#c6c9c4','#efeee6','#d9d9cf','#bec1bd','#797f80']),ink,0.041);
    ends(() => {
      line(-end+0.69,-y+0.103,end-0.69,-y+0.103,'#426486',0.105);
      line(-end+0.59,-y+0.19,end-0.58,-y+0.19,'#faf5df',0.038);
      line(end-0.72,-y+0.18,end-0.05,-y+0.42,'#436489',0.082);
      for(let i=-2; i<=2; i++){
        const x = (end-0.75)*i/2;
        line(x,-y+0.02,x,0,'#606a645b',0.032);
        line(x-0.029,-y+0.02,x-0.029,0,'#fffbea99',thin);
      }
      grating(-end+0.18,-0.71,2*end-0.36,0.32,'#8e9998');
      rail(-end+0.22,-0.688,end-0.22,-0.688,glint);
      for(let x=-end+0.23;x<end-0.12;x+=0.96) disc(x,-0.688,0.041,glint,ink,0.012);
      for(const v of [-0.26,0.20]) rail(end-0.26,v,a-0.37,v,'#d6d7cc');
      for(let x=end-0.21; x<a-0.39;x+=0.149) line(x,-0.26,x,0.20,metal,0.034);
    });
    // Photographs establish the paired walkways, but not a count or a
    // pitch for the loading lids. Leave the concealed fittings unspecified.
  }

  switch (modelId) {
    case 'C70': case 'C70E': return gondola(modelId === 'C70E');
    case 'P70': case 'WAMU_80000': return coveredVan(modelId === 'WAMU_80000');
    case 'KOKI_107': return skeleton();
    case 'NX70': return woodDeck();
    case 'G70K': case 'TAKI_1000': case 'TAKI_1300': return tank();
    case 'HOKI_1000': return coveredHopper();
    default: throw new Error('没有对应的中日货车图样 ' + modelId);
  }
}
