import { hoodLayout } from '../rolling-stock/bodyLayout';
import { createVehiclePen, type Pen } from './vehiclePen';
import type { Stamp } from './vehicleMaterials';

// All coordinates are metres in the current saved body. +x is the long hood.
// Reference vehicles and equipment choices: tools/vehicle-review/models.json.
export function paintOtherPower(c: Pen, stamp: Stamp, fine: boolean) {
  const { length, width, modelId } = stamp;
  const a = length / 2, b = width / 2;
  const { plate, disc, line, poly, shade, grille, fan, sides, ends, endGlass, thin, ink } = createVehiclePen(c, fine);
  const glass = '#243b44', white = '#eee9d9', silver = '#adafa8', shadow = '#211f1c70';
  const metal = (h: number) => shade(-h, h, ['#686d6c', '#c7c8bf', '#bcbbb3', '#717574']);
  const roof = (h: number, paint: string) => shade(-h, h, ['#282c2e', paint, paint, '#34373a']);

  function hatch(x: number, y: number, w: number, h: number, paint = '#999b95') {
    plate(x, y, w, h, paint, 0.045);
    plate(x, y, w, h, shade(y, y+h, ['#ffffff0b', '#ffffff00', '#3a39363b']), 0.045, ink, 0);
    line(x + 0.05, y + 0.04, x + w - 0.05, y + 0.04, '#ffffff74', thin);
    if (w > 0.72 && h > 0.52) {
      line(x + w - 0.13, y + h/2 - 0.11, x + w - 0.13, y + h/2 + 0.11, '#333631ca', 0.045);
      for (const v of [y + h*0.21, y + h*0.79]) {
        plate(x - 0.02, v - 0.054, 0.067, 0.108, '#abaea6', 0.012, ink, thin*0.7);
      }
    }
    if (fine && w > 0.36 && h > 0.32) {
      for (const dx of [0.07, w - 0.07]) for (const dy of [0.07, h - 0.07]) {
        disc(x + dx, y + dy, 0.019, '#e5e3d9', ink, 0.008);
      }
    }
  }

  function stack(x: number, w: number, h: number) {
    plate(x - w/2 + 0.07, -h/2 + 0.08, w, h, shadow, 0.07, ink, 0);
    plate(x - w/2, -h/2, w, h, '#81766b', 0.08, '#403834', 0.053);
    plate(x - w/2 + 0.07, -h/2 + 0.06, w - 0.14, h - 0.12, '#282524', 0.06);
  }

  function horns(x: number, y: number, facing = 1) {
    c.save();
    c.translate(x, y);
    c.scale(facing, 1);
    plate(-0.16, -0.17, 0.16, 0.34, ink, 0.025);
    for (const sign of [-1, 1]) {
      const u = 0.21 + sign*0.045, v = sign*0.102;
      poly([[-0.1,v-0.032],[u,v-0.08],[u,v+0.08],[-0.1,v+0.032]], '#b6b5a8');
      line(u,v-0.078,u,v+0.078,ink,0.037);
    }
    c.restore();
  }

  // Walkways are visible on road-switchers. Equipment above them casts
  // shadows onto the tread. There is no exposed walkway on a carbody unit.
  function platform(paint: string, rail: string) {
    plate(-a, -b, length, width, '#343936', 0.09, ink, 0.042);
    plate(-a+0.15, -b+0.09, length-0.3, width-0.18, '#62645f', 0.05);
    ends(() => {
      const y = -b+0.12;
      if (fine) for (let x = -a+0.42; x < a-0.52; x += 0.12) {
        line(x,y+0.06,x+0.08,-0.71,'#3439378c',0.017);
      }
      plate(a-0.38,-b+0.09,0.34,width-0.18,paint,0.038);
      line(-a+0.54,y+0.05,a-0.49,y+0.05,shadow,0.08);
      line(-a+0.5,y,a-0.52,y,rail,0.045);
      line(a-0.52,y,a-0.52,-0.34,rail,0.05);
      for (let x = -a+0.52; x < a-0.45; x += 1.18) {
        disc(x,y,0.052,rail);
        if (fine) line(x+0.03,y+0.045,x+0.14,y+0.21,shadow,thin*2);
      }
      for (const side of [-1,1]) plate(a-0.3,side*1.08-0.12,0.14,0.24,white,0.027);
    });
  }

  function hood(x: number, end: number, half: number, paint: string, cap: string) {
    const span = end - x;
    plate(x+0.07,-half+0.12,span,2*half+0.045,shadow,0.055,ink,0);
    plate(x,-half,span,2*half,paint,0.075,ink,0.032);
    plate(x+0.06,-half+0.1,span-0.12,2*half-0.2,roof(half,cap),0.05);
    sides(() => {
      line(x+0.11,-half+0.115,end-0.11,-half+0.115,'#ffffff62');
      const n = Math.max(1,Math.floor(span/1.18));
      for (let i=1; i<n; i++) {
        const u=x+i*span/n;
        line(u,-half,u,0,'#2d302fb0');
        if (fine) plate(u+0.07,-half+0.18,0.14,0.041,'#ced0c5',0.012);
      }
    });
  }

  // Only the side returns of a cab window can be seen around a high hood.
  // Keep the roof broad and continuous over the front and rear wall.
  function cab(x: number, w: number, paint: string, top: string, frontMask: number, rearMask: number) {
    const r = b - 0.077, end = x+w;
    const corners: [number, number][] = [
      [x,-r+0.09],[x+0.09,-r],[end-0.09,-r],[end,-r+0.09],
      [end,r-0.09],[end-0.09,r],[x+0.09,r],[x,r-0.09],
    ];
    poly(corners.map(([u,v]) => [u+0.066,v+0.065]),shadow,ink,0);
    poly(corners,paint,ink,0.031);
    sides(() => {
      endGlass(end-0.018,1,frontMask,r-0.14,0.173);
      endGlass(x+0.018,-1,rearMask,r-0.14,0.173);
      line(x+0.27,-r+0.063,end-0.27,-r+0.063,glass,0.096);
      const pillar = x+w*(modelId==='DB_BR294'?0.35:0.53);
      line(pillar,-r+0.02,pillar,-r+0.14,white,0.048);
    });
    const crown = modelId === 'JNR_DE10' || modelId === 'DB_BR294' ? 0.34 : 0.25;
    const left = x+0.228, right = end-0.228;
    poly([[left,-r+crown],[left+0.12,-r+0.085],[right-0.12,-r+0.085],[right,-r+crown],
      [right,r-crown],[right-0.12,r-0.085],[left+0.12,r-0.085],[left,r-crown]],
    roof(r,top),ink,0.029);
    sides(() => {
      line(x+0.24,-r+0.34,end-0.24,-r+0.34,'#343731bb');
      line(x+0.24,-r+0.18,end-0.24,-r+0.18,'#ece8d98a',0.023);
    });
  }

  function de10() {
    const red = '#b84338', m=hoodLayout('JNR_DE10',length);
    const exhaust=length*0.103, fanX=length*0.37;
    platform('#b04b3d','#ddd7c2');
    hood(m.nose,m.cabFace+0.10,0.92,red,'#c75543');
    hood(m.cabBack-0.12,m.tip,0.94,red,'#bd4a3e');
    hatch(m.nose+0.26,-0.63,1.36,1.26,'#b45246');
    sides(()=>line(m.nose+0.15,-0.84,m.cabFace,-0.84,'#e0d8c6',0.056));
    line(m.cabFace-0.55,-0.78,m.cabFace-0.55,0.78);
    const start=m.cabBack+0.12, pitch=(m.bank-start-0.60)/3;
    plate(start,-0.79,3*pitch,1.58,'#ac433a',0.045);
    for (let i=0;i<3;i++) hatch(start+0.035+i*pitch,-0.7,pitch-0.07,1.4,'#c05849');
    stack(exhaust,0.55,0.62);
    grille(m.bank-0.55,-0.70,0.51,1.40);
    fan(fanX,0,0.782);
    line(fanX-0.21,-0.02,fanX+0.21,0.02,'#ebc06d',0.057);
    cab(m.cabFace,m.cabBack-m.cabFace,red,'#c1beb0',0.3,0.26);
    hatch(m.cabFace+0.55,-0.52,1.3,1.04,'#a3a396');
    horns(m.cabBack-0.54,-0.65);
    disc(m.cabFace+0.55,0.82,0.09,'#c8c4b1');
    sides(()=>line(m.cabBack+0.1,-0.88,m.tip-0.13,-0.88,'#e0d8c6',0.056));
  }

  function v90() {
    const red = '#b63032';
    platform('#535953','#d6d6c9');
    const m = hoodLayout('DB_BR294', length);
    hood(m.nose,m.cabFace+0.16,0.81,red,'#b63938');
    hood(m.cabBack-0.19,m.tip,0.815,red,'#bc3936');
    for (let i=0;i<2;i++) hatch(-a+1.01+1.43*i,-0.56,1.36,1.12,'#b73736');
    hatch(0.34,-0.6,2.55,1.2,'#bd3936');
    for (let i=0;i<4;i++) line(0.77+0.54*i,-0.56,0.77+0.54*i,0.56);
    grille(3.13,-0.63,0.95,1.26,false);
    fan((m.bank+m.bankEnd)/2,0,0.68);
    cab(m.cabFace,m.cabBack-m.cabFace,red,'#aaa99e',0.21,0.18);
    plate(m.cabFace+0.37,-0.83,m.cabBack-m.cabFace-0.74,1.66,metal(0.83),0.12);
    stack(length*0.01,0.45,0.52);
    horns(m.cabFace+0.57,0.8,-1);
    sides(()=>line(-a+0.75,-b+0.018,a-0.75,-b+0.018,white,0.033));
  }

  function endSwitcher(emd: boolean) {
    const paint=emd?'#52768c':'#bf8737';
    const m = hoodLayout(emd ? 'EMD_SW1500' : 'SW-07',length);
    const x=m.cabFace, w=m.cabBack-x;
    platform(paint,emd?'#e0bc67':'#e9dbc2');
    hood(x+w-0.06,m.tip,emd?0.83:0.87,paint,emd?'#697b81':'#c89547');
    const start=x+w;
    const span=m.bank-0.10-start;
    for(let j=0;j<4;j++) hatch(start+0.10+j*span/4,-0.58,span/4-0.16,1.16,emd?'#688491':'#c39042');
    if(emd) {
      stack(-length*0.052,0.5,0.48);
      stack(length*0.124,0.5,0.48);
    } else {
      disc(-0.028*length,0,0.31,'#825f3c');
      disc(-0.028*length,0,0.22,'#2f312d');
    }
    grille(m.bank,-0.67,m.bankEnd-m.bank,1.34,false);
    cab(x,w,paint,emd?'#63757a':'#ded0b2',0.76,0.09);
    hatch(x+w*0.5-0.5,-0.43,1,0.86,emd?'#75868a':'#cdbfa2');
    horns(x+w-0.56,0.77);
    if(!emd) for(const d of [-1,1]) {
      for(let i=0;i<4;i++) line(a-0.345,d*(0.15+i*0.31),a-0.08,d*(0.33+i*0.31),ink,0.105);
    }
  }

  function gp38() {
    const m = hoodLayout('EMD_GP38_2',length);
    const at = (f:number) => length*(f-0.5);
    platform('#3d5671','#e2b852');
    hood(m.nose,m.cabFace+0.16,0.82,'#4a6079','#54697c');
    hood(m.cabBack-0.17,m.tip,0.855,'#486580','#506983');
    line(m.nose+0.36,-0.70,m.nose+0.36,0.70,'#83959d',0.07);
    hatch(m.nose+0.52,-0.52,0.83,1.04,'#596e7b');
    cab(m.cabFace,m.cabBack-m.cabFace,'#435d77','#677a86',0.88,0.47);
    horns(m.cabBack-0.57,0.68,-1);
    hatch(m.cabFace+0.37,-0.71,0.85,0.78,'#7c8e99');
    grille(m.cabBack+0.17,-0.65,0.85,1.30);
    hatch(m.cabBack+1.19,-0.63,at(0.456)-m.cabBack-1.27,1.26,'#607587');
    // EMD 8090 p.23, dynamic-brake option. Positions read along the
    // frame; the 48-inch cooler diameter stays absolute in both axes.
    const l=at(0.456), r=at(0.64);
    poly([[l,-0.86],[l+0.31,-1.17],[r-0.31,-1.17],[r,-0.86],
      [r,0.86],[r-0.31,1.17],[l+0.31,1.17],[l,0.86]],roof(1.17,'#52687a'));
    fan(at(0.56),0,0.61);
    sides(()=>grille(l+0.31,-1.072,r-l-0.62,0.25,false));
    for(const f of [0.493,0.626]) stack(at(f),0.43,0.56);
    hatch(r+0.10,-0.62,m.bank-r-0.18,1.24,'#607587');
    for(const f of [0.820,0.904]) fan(at(f),0,48*0.0254/2);
    sides(()=>line(m.cabBack+0.08,-0.81,l-0.12,-0.81,'#e5bc66',0.052));
  }

  function gevo() {
    platform('#cf5f25','#f1ce86');
    // Wide safety nose and angular North American cab overlap the front
    // of the tall equipment compartment. The radiator wings overhang it.
    const m = hoodLayout('GE_ES44AC', length);
    const { nose: front, cabFace: x, cabBack: end }=m;
    hood(end-0.12,m.tip,0.98,'#d36129','#575953');
    poly([[front,-1.09],[front+0.45,-1.38],[x+0.28,-1.38],[x+0.28,1.38],
      [front+0.45,1.38],[front,1.09]],roof(1.38,'#d47236'));
    sides(()=>line(front+0.15,-1.08,x+0.24,-1.29,'#f9c95b',0.068));
    poly([[x-0.36,0],[x,-1.42],[end,-1.42],[end,1.42],[x,1.42]],'#db712d');
    sides(()=>{
      poly([[x-0.32,-0.05],[x+0.01,-1.36],[x+0.36,-1.36],[x+0.03,-0.05]],glass);
      line(x-0.18,-0.14,x+0.11,-1.08,'#728c92',0.046);
    });
    poly([[x+0.02,0],[x+0.34,-1.345],[end-0.24,-1.345],[end-0.24,1.345],[x+0.34,1.345]],
      roof(1.34,'#bc7442'));
    sides(()=>{
      endGlass(end-0.024,1,1.0,1.335,0.184);
      line(x+0.35,-1.38,end-0.26,-1.38,glass,0.087);
    });
    hatch(x+0.49,-0.68,0.95,1.36,'#767872');
    for (const v of [-0.36,0.36]) disc(x+0.90,v,0.117,'#d0cabc');

    hatch(end+0.16,-0.78,1.07,1.56,'#6f706c');
    grille(end+1.38,-0.85,-3.32-end-1.38,1.70);
    hatch(-3.19,-0.76,1.73,1.52,'#737369');
    hatch(-1.35,-0.76,0.84,1.52,'#686a66');
    hatch(-length*0.02,-0.76,length*0.138,1.52,'#585954');
    horns(length*0.058,0,-1);
    stack(length*0.136,0.68,1.23);
    const u=m.bank;
    poly([[u,-0.94],[u+0.63,-1.47],[m.bankEnd-0.35,-1.47],[m.bankEnd,-1.18],
      [m.bankEnd,1.18],[m.bankEnd-0.35,1.47],[u+0.63,1.47],[u,0.94]],'#383c37');
    sides(()=>{
      grille(u+0.69,-1.345,m.bankEnd-u-1.18,1.17);
      for(let i=0;i<5;i++) line(u+0.72+i*0.98,-1.36,u+0.72+i*0.98,-0.14,'#454840',0.067);
      line(u+0.68,-1.42,m.bankEnd-0.35,-1.42,'#d26932',0.08);
    });
  }

  // Twin-cab units have a structural shell. A short exposed return of the
  // windshield is enough to convey the rake in an orthographic plan view.
  function shell(livery: string, color: string, form: 'round' | 'angular' | 'traxx') {
    const snub = form === 'round';
    const w = b-0.055;
    const nose = a-0.10;
    const rake = form === 'traxx' ? length*0.063-0.18 : snub ? 0.45 : 0.64;
    plate(-a,-0.69,2*a,1.38,ink,0.09);
    if (snub) {
      plate(-nose,-w,2*nose,2*w,livery,0.54,ink,0.037);
    } else {
      const cut = form === 'traxx' ? 0.35 : 0.47;
      poly([[-nose,-w+cut],[-nose+rake,-w],[nose-rake,-w],[nose,-w+cut],
        [nose,w-cut],[nose-rake,w],[-nose+rake,w],[-nose,w-cut]],livery,ink,0.037);
    }
    plate(-a+1.04,-w+0.16,2*a-2.08,2*w-0.32,roof(w,color),0.15);
    ends(()=>{
      const shoulder = form === 'traxx' ? a-length*0.163 : form === 'angular' ? a-length*0.208 : a-2.35;
      sides(()=>{
        poly([[nose-0.14,-0.04],[nose-0.14-rake*0.64,-w+0.23],
          [nose-rake-0.24,-w+0.23],[nose-rake-0.13,-0.04]],glass);
        line(nose-0.29,-0.14,nose-0.24-rake*0.64,-w+0.31,'#789496',0.035);
        if (fine) line(nose-0.25,-0.13,nose-rake-0.12,-0.77,'#202824',0.022);
      });
      const cap = nose-rake-0.08;
      poly([[shoulder, -w+0.13],[cap-0.11,-w+0.13],[cap,0],[cap-0.11,w-0.13],
        [shoulder,w-0.13]],roof(w,color));
      line(shoulder,-w+0.20,shoulder,w-0.20,'#343735',0.024);
      line(-a+0.93,-w+0.11,a-0.93,-w+0.11,livery,0.11);
      line(-a+0.93,-w+0.18,a-0.93,-w+0.18,'#d7d4bb',0.035);
      if (fine) for (let x=-a+1.27; x<a-1.5; x+=1.50) {
        plate(x,-w+0.19,0.25,0.06,'#adb0a4',0.021);
      }
      plate(nose-0.23,-0.23,0.17,0.46,livery,0.059);
    });
  }

  function df4d() {
    shell('#396484','#a3a9a6','round');
    ends(()=>{
      const x=a-1.65;
      hatch(x-0.43,-0.56,0.86,1.12,'#aaafae');
      horns(x,0.82);
      line(a-2.28,-b+0.1,a-0.69,-b+0.1,white,0.063);
    });
    // The cooler occupies the No. 2 end, not one fan at either end.
    const u=-a+2.43;
    plate(u,-1.1,3.83,2.2,'#636863',0.08);
    for(const offset of [1.0,2.83]) fan(u+offset,0,0.8);
    sides(()=>{
      line(u+0.15,-1.02,u+3.7,-1.02,'#b0ada4',0.04);
      grille(-2.13,-1.09,4.52,0.235);
    });
    for(let i=0;i<4;i++) hatch(-2.15+i*1.16,-0.72,1.11,1.44,'#95988e');
    stack(0.72,0.65,0.68);
    hatch(2.61,-1.07,1.36,2.14,'#838882');
    grille(2.82,-0.81,0.92,1.62,false);
    hatch(4.12,-1.07,2.09,2.14,'#979c96');
    for(const sign of [-1,1]) grille(4.32,sign*0.52-0.41,1.69,0.82);
  }

  function df200() {
    shell('#bb4338','#777c7e','angular');
    plate(-1.82,-1.04,3.64,2.08,'#4b5456',0.12);
    ends(()=>{
      fan(0.955,0,0.834);
      plate(1.90,-1.10,3.74,2.20,metal(1.1),0.084);
      for (const sign of [-1,1]) {
        hatch(2.3,sign*0.51-0.40,1.16,0.8,'#838686');
        grille(4.71,sign*0.51-0.4,0.72,0.80);
      }
      stack(4.08,0.72,0.83);
      hatch(5.71,-1.04,1.48,2.08,'#747a7c');
      grille(5.9,-0.83,1.11,1.66,false);
      plate(7.49,-1.29,1.31,2.58,roof(1.29,'#c0483e'),0.10);
      hatch(7.73,-0.55,0.72,1.1,'#999990');
      disc(8.52,0.82,0.102,'#c1bdb3');
      line(-a+2.37,-1.35,a-2.37,-1.35,'#414b50',0.13);
      grille(-1.97,-1.26,3.94,0.19);
    });
  }

  function insulator(x: number,y: number) {
    disc(x+0.051,y+0.062,0.151,shadow,ink,0);
    disc(x,y,0.143,'#594239');
    disc(x,y,0.094,'#a0755d');
    disc(x,y,0.05,silver);
  }

  function traxx() {
    shell('#bd3938','#81837f','traxx');
    const bus = '#9c513b';
    ends(()=>{
      for (let i=0;i<3;i++) {
        const x=-7.0+i*1.78;
        grille(x,-1.15,1.68,0.40);
        line(x+0.04,-1.18,x+1.64,-1.18,'#bdb8b1',0.033);
      }
      hatch(-7.02,-0.69,3.23,1.38,'#8c8d85');
      hatch(-3.68,-0.68,2.57,1.36,'#737873');
      hatch(-7.76,-0.61,0.63,1.22,'#94998f');
      for (const x of [-4.58,-3.21,-1.79]) insulator(x,-0.44);
      line(-4.58,-0.44,-1.79,-0.44,bus,0.067);
      line(-1.79,-0.44,-0.53,0,bus,0.063);
      insulator(-0.53,0);
      insulator(-2.8,0.41);
      line(-2.8,0.41,-3.21,-0.44,bus,0.044);
      hatch(-1.58,-1.11,1.34,0.41,'#595954');
    });
    plate(-0.42,-0.23,0.84,0.46,'#474d49',0.087);
    line(-0.51,0,0.51,0,'#c9916c',0.064);
    // Contact strips and horns lie above the knee, bus and support frame.
    ends(()=>{
      c.save();
      c.translate(length*0.321,0);
      sides(()=>{
        for (const x of [-0.99,1.04]) insulator(x,-0.52);
        line(-1.02,-0.52,1.05,-0.52,'#4c443d',0.115);
        line(-1.02,-0.52,1.05,-0.52,'#c7734e',0.058);
        line(-0.98,-0.40,1.02,-0.06,ink,0.092);
        line(-0.98,-0.40,1.02,-0.06,'#c94b37',0.055);
      });
      line(-0.96,-0.53,-0.96,0.53,ink,0.076);
      line(1.03,0,-0.4,0,ink,0.128);
      line(1.03,0,-0.4,0,'#b6624a',0.075);
      disc(1.03,0,0.116,'#a04838');
      for (const x of [-0.5,-0.27]) {
        line(x+0.04,-1.04,x+0.04,1.11,shadow,0.092);
        line(x,-0.96,x,0.96,'#252d2c',0.072);
        for (const d of [-1,1]) line(x,0.96*d,x+0.13,1.10*d,ink,0.049);
      }
      c.restore();
    });
  }

  function coach() {
    const amfleet = modelId === 'AMFLEET_I';
    const yz = modelId === 'YZ25G';
    const color = yz ? '#325944' : amfleet ? '#254668' : '#ede8de';
    const rim = b-0.044;
    const half = rim-(amfleet ? 0.112 : 0.21);
    plate(-a,-0.68,length,1.36,'#383a39',0.083);
    plate(-a+0.18,-rim,length-0.36,2*rim,color,amfleet ? 0.32 : 0.18,ink,0.039);
    const colors = amfleet
      ? ['#50575b','#a2a8a5','#edeee9','#c4c6c3','#b3b9b6','#7e8583','#414847']
      : yz ? ['#515953','#acb1a6','#adafa2','#767a70','#484e48']
        : ['#737977','#c2c6bf','#dadecc','#aeb3ac','#686d68'];
    plate(-a+0.27,-half,length-0.54,2*half,shade(-half,half,colors),0.14);
    ends(()=>{
      const seam = a-(amfleet ? 1.72 : 1.98);
      line(seam,-half+0.04,seam,half-0.04,'#4248449c');
      line(a-0.48,-half+0.11,a-0.48,half-0.11,'#5d625f');
      line(-a+0.4,-rim+0.068,a-0.4,-rim+0.068,yz?'#e0b658':amfleet?'#b0b4b2':'#b63736',amfleet?0.032:0.072);
      sides(()=>{
        plate(a-1.56,-rim+0.042,0.98,0.135,amfleet?'#888e8e':color,0.022);
        line(a-1.48,-rim+0.1,a-0.67,-rim+0.1,white,thin);
      });
    });
    if (amfleet) {
      // Low stainless shell with longitudinal fluting and two vestibules.
      const n=fine ? 15 : 9;
      sides(()=>{
        for(let i=1;i<=n;i++) {
          const y=0.18+(half-0.21)*i/(n+1);
          line(-a+0.42,y,a-0.42,y,'#3d48496e',thin*1.35);
          line(-a+0.42,y-0.025,a-0.42,y-0.025,'#ffffff72',thin);
        }
      });
      ends(()=>grille(a-1.38,-0.48,0.62,0.36,false));
    } else if (yz) {
      for(let x=-3.17;x<3.4;x+=1.06) line(x,-half+0.14,x,half-0.14,'#4347435f');
      ends(()=>{
        const start=a-4.64;
        plate(start+0.05,-0.96,3.56,2.08,shadow,0.17,ink,0);
        plate(start,-1.04,3.54,2.08,metal(1.04),0.12);
        grille(start+0.15,-0.81,0.80,1.62);
        hatch(start+1.05,-0.81,1.16,1.62,'#acb0a8');
        grille(start+2.31,-0.81,1.08,1.62,false);
        plate(a-0.92,-0.33,0.29,0.66,'#81877c',0.038);
      });
    } else {
      // Bpmz smooth central roof with restrained seams between roof sheets.
      for (let x=-a+2.86; x<a-2.2; x+=1.51) {
        line(x,-half+0.02,x,half-0.02,'#60666758');
        if(fine) line(x+0.018,-half+0.02,x+0.018,half-0.02,'#ffffff74',0.012);
      }
      ends(()=>{
        line(-a+0.53,-half+0.15,a-0.53,-half+0.15,'#e4e4d7',0.035);
        hatch(a-1.56,-0.48,0.78,0.96,'#a6aca6');
        grille(a-1.45,-0.32,0.56,0.64,false);
      });
    }
  }

  switch (modelId) {
    case 'SW-07': return endSwitcher(false);
    case 'EMD_SW1500': return endSwitcher(true);
    case 'DB_BR294': return v90();
    case 'JNR_DE10': return de10();
    case 'EMD_GP38_2': return gp38();
    case 'GE_ES44AC': return gevo();
    case 'DF4D-MAIN': return df4d();
    case 'JRF_DF200': return df200();
    case 'DB_BR185': return traxx();
    case 'AMFLEET_I':
    case 'DB_IC_COACH':
    case 'YZ25G': return coach();
    default: throw new Error('未登记的机车或客车 ' + modelId);
  }
}
