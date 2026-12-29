import { hoodLayout } from '../rolling-stock/bodyLayout';
import type { Stamp } from './vehicleMaterials';
import { createVehiclePen, type Pen } from './vehiclePen';

// The cab faces the low auxiliary hood at -x. The shoulder of the high
// hood continues into the cab between the two transverse rear windows.
// Photo and section references: tools/vehicle-review/models.json
export function paintLongHood(c: Pen, stamp: Stamp, fine: boolean) {
  const { plate, disc, line, poly, shade, grille, sides, ends, endGlass, thin, ink } = createVehiclePen(c, fine);
  const hx = stamp.modelId === 'HXN3B';
  const a = stamp.length / 2, b = stamp.width / 2;
  const deck = b - 0.025;
  const cab = Math.min(1.47, b - 0.10);
  const hood = hx ? 1.065 : 1.02;
  const short = hx ? 0.967 : 0.925;
  const { nose, cabFace, cabBack: back, bank, bankEnd: ventEnd, tip } = hoodLayout(stamp.modelId!, stamp.length);
  const glass = cabFace + 0.10;
  const engine = bank - back;
  const ivory = '#f1ebdb', trim = hx ? '#e6dfce' : '#962733';
  const base = hx ? '#de6322' : '#af283a';
  const lit = hx ? '#f9964d' : '#dc5861';
  const low = hx ? '#93401f' : '#6f1d2c';
  const upper = hx ? '#f07b32' : '#b53a46';
  const steel = '#514f49';
  const shadow = '#201c1870';

  // Recessed step wells, anti-slip galleries and the top edges of the pilots.
  plate(-a, -deck, 2*a, 2*deck, shade(-b,b,[low,base,'#773329',low]),0.055,ink,0.039);
  ends(()=>{
    plate(-a+0.21,-deck+0.058,2*a-0.42,deck-0.64,
      shade(-deck,-0.7,[steel,'#827c6d','#514d45']),0.035);
    for (let x=-a+0.82; x<a-0.8;x+=0.93) {
      line(x,-deck+0.08,x,-hood+0.06,'#15191b90',thin);
      if (fine) for(let t=0.06;t<0.86;t+=0.09) {
        line(x+t,-deck+0.145,x+t+0.035,-deck+0.206,'#d2c7b36b',0.014);
      }
    }
    plate(a-0.83,-deck+0.055,0.67,2*deck-0.11,'#706b5f',0.022);
    for(const sign of [-1,1]){
      const y=sign*(deck-0.31);
      plate(a-0.74,y-0.245,0.56,0.49,'#242626');
      for(const dx of [0.27,0.44,0.61])line(a-dx,y-0.22,a-dx,y+0.22,'#a19a88',0.034);
      for(let t=0.15;t<deck-0.22;t+=0.33){
        line(a-0.188,t*sign,a-0.038,(t+0.178)*sign,hx?'#232628':ivory,0.105);
      }
      if(hx)for(let t=0.15;t<deck-0.32;t+=0.33){
        line(a-0.188,(t+0.16)*sign,a-0.038,(t+0.336)*sign,'#e9bb55',0.104);
      }
      plate(a-0.35,sign*0.87-0.125,0.14,0.25,'#393933',0.036);
      disc(a-0.292,sign*0.87,0.065,'#e8d5a2');
    }
    const rail = -deck+0.069;
    line(-a+0.41,rail+0.07,a-0.41,rail+0.07,shadow,0.064);
    line(-a+0.41,rail,a-0.41,rail,ink,0.077);
    line(-a+0.41,rail,a-0.41,rail,trim,0.048);
    line(a-0.41,rail,a-0.41,-0.31,trim,0.051);
    for(let x=-a+0.41;x<a-0.36;x+=1.06){
      disc(x,rail,0.045,hx?ivory:'#cc6c66',ink,0.014);
    }
  });

  // Low short hood first. The windshield sill covers its inner end.
  plate(nose+0.05, -short+0.075,glass-nose+0.18,2*short+0.07,shadow,0.065,ink,0);
  const whiteRoof = shade(-short,short,['#9e978d','#f3eddf','#e2ddcf','#c8c0b1','#807b74']);
  const orangeRoof = shade(-short,short,[low,lit,'#e98442',base,low]);
  plate(nose,-short,glass-nose+0.2,2*short,hx?orangeRoof:whiteRoof,0.09);
  sides(()=>{
    line(nose+0.08,-short+0.12,glass+0.015,-short+0.12,hx?ivory:base,0.074);
    line(nose+0.09,-short+0.24,glass,-short+0.24,'#54413a86',thin);
    if(fine)for(let x=nose+0.2;x<glass-0.1;x+=0.31)disc(x,-short+0.215,0.019,ink);
  });
  const doorLen=glass-nose-0.47;
  plate(nose+0.19,-0.54,doorLen,1.08,hx?'#db7236':'#d8d4ca',0.044,'#615e54',thin);
  if(hx)line(nose+0.19+doorLen/2,-0.54,nose+0.19+doorLen/2,0.54,'#704230');
  line(glass-0.34,-0.53,glass-0.34,0.53,'#494037',0.04);
  plate(nose,-0.153,0.16,0.306,low,0.018);
  disc(nose+0.068,0,0.056,'#dcc191');

  // Keep a straight rear wall on each side of the continuous roof ridge.
  function shell() {
    c.beginPath();
    c.moveTo(glass-0.1,-cab+0.13);
    c.lineTo(glass+0.08,-cab);
    c.lineTo(back-0.055,-cab);
    c.lineTo(back,-cab+0.055);
    c.lineTo(back,-hood);
    c.lineTo(tip-0.12,-hood);
    c.lineTo(tip,-hood+0.14);
    c.lineTo(tip,hood-0.14);
    c.lineTo(tip-0.12,hood);
    c.lineTo(back,hood);
    c.lineTo(back,cab-0.055);
    c.lineTo(back-0.055,cab);
    c.lineTo(glass+0.08,cab);
    c.lineTo(glass-0.1,cab-0.13);
    c.closePath();
  }
  c.save(); c.translate(0.06,0.13);shell();c.fillStyle=shadow;c.fill();c.restore();
  shell();
  c.fillStyle = shade(-cab,cab,[low,lit,upper,base,low]);
  c.fill();
  c.strokeStyle=ink;c.lineWidth=0.04;c.stroke();
  c.save();c.clip();
  const transition = back+engine*0.28;
  if(!hx)plate(glass-0.14,-cab,transition-glass+0.14,2*cab,
    shade(-cab,cab,['#8f8982','#f0ede5','#e2ded5','#d9d4ce','#969186']),0,ink,0);
  sides(()=>{
    // Visible waist is narrow; the rest of the side elevation is hidden.
    line(back+0.03,-hood+0.09,tip-0.14,-hood+0.09,hx?ivory:base,0.092);
    line(transition,-hood+0.198,tip-0.15,-hood+0.198,hx?'#ffa467':ivory,hx?0.022:0.082);
    // Cab side glazing is longitudinal. Body-coloured corner pillars
    // separate it from the two end windows, on both sides of the roof.
    const run=back-glass;
    plate(glass+0.22,-cab+0.046,run-0.54,0.139,'#20353a',0.028);
    line(glass+run*0.51,-cab+0.025,glass+run*0.51,-cab+0.203,ivory,0.064);
    line(glass+0.24,-cab+0.208,back-0.28,-cab+0.208,hx?lit:'#fffbef',0.04);
    poly([[glass+0.19,-cab+0.219],[back-0.25,-cab+0.219],[back-0.25,-0.824],
      [tip-0.04,-0.824],[tip-0.04,-0.688],[back,-0.688],[glass+0.19,-0.824]],
      hx?'#ce5929':'#acaba6','#514a43',thin);
    line(glass+0.21,-0.81,back,-0.655,hx?'#ffac72':ivory,0.037);
    line(back+0.08,-0.69,tip-0.11,-0.69,hx?lit:'#dba5a3',0.031);
    endGlass(glass-0.063,-1,0.071,cab-0.18,0.231);
    endGlass(back-0.022,1,hood-0.034,cab-0.077,0.202);
    line(back-0.24,-hood+0.018,back+0.04,-hood+0.018,hx?lit:ivory,0.047);
    for(let x=back+0.42;x<tip-0.19;x+=0.89) {
      if (fine)line(x,-hood+0.20,x,-0.71,'#493c3a78',thin);
      plate(x-0.048,-0.733,0.096,0.073,'#746962',0.017);
    }
  });
  // Access panels have rolled edges, hinges and flush fasteners.
  const roof = shade(-0.76,0.76,hx?['#973d1a','#f38546','#dc733b','#9c4626']:
    ['#766e6a','#bbb4ab','#9e9790','#655f5d']);
  plate(back+engine*0.23,-0.68,tip-back-engine*0.23-0.09,1.36,roof,0.024,'#605452',thin);
  const partitions=hx?[0.19,0.36,0.62,0.83,1]:[0.23,0.44,0.76,1];
  for(const d of partitions) {
    const x=back+engine*d;
    line(x,-0.82,x,0.82,'#493b3299',0.027);
    if (fine)line(x+0.033,-0.68,x+0.033,0.68,'#fff7d689');
    for(const side of [-1,1])plate(x-0.094,side*0.52-0.037,0.19,0.074,'#8b877d',0.018);
  }
  // Electrical bay behind the cab. Its central ridge continues over the cab.
  const cabRoof = shade(-0.85,0.85,hx?['#d7642a','#ff975e','#ee7f42','#c95420']:
    ['#aea8a0','#f8f6ed','#e7e4df','#b4b0aa']);
  poly([[glass+0.21,-0.85],[back+0.36,-0.66],[back+0.36,0.66],[glass+0.21,0.85]],
    cabRoof,ink,0);
  const hornX=glass+0.46;
  const horns=hx?[-0.42,-0.14,0.14,0.42]:[-0.3,0.3];
  plate(glass+0.12,-0.56,0.24,1.12,hx?base:'#ddd8cb',0.09,'#67625a');
  for(const t of horns) {
    poly([[hornX+0.20,t-0.047],[hornX-0.14,t-0.10],[hornX-0.14,t+0.10],[hornX+0.20,t+0.047]],
      '#5c5b53');
    line(hornX-0.14,t-0.1,hornX-0.14,t+0.1,ink,0.048);
    if(fine)line(hornX-0.125,t-0.065,hornX+0.18,t-0.032,'#d1cebd',0.018);
  }
  const ac=glass+(back-glass)*0.675;
  if (hx) {
    plate(ac-0.38,-0.48,0.76,0.96,'#ae542d',0.06,'#943e27');
    grille(ac-0.30,-0.42,0.60,0.84,false);
  } else {
    line(ac,-0.72,ac,0.72,'#b0ada4',0.022);
    disc(glass+0.075,0,0.146,'#dcd8cb','#5d554a');
    disc(glass+0.015,0,0.079,'#45463e');
  }
  const exhaust=back+engine*0.53;
  const vent=back+engine*0.282;
  grille(vent-0.34,-0.51,0.68,1.02,false);
  plate(exhaust-0.42,-0.46,0.84,0.92,'#645852',0.062);
  if(hx) {
    plate(exhaust-0.305,-0.353,0.61,0.706,'#292723',0.07);
    line(exhaust,-0.365,exhaust,0.365,'#8e796b',0.053);
  } else {
    disc(exhaust,0,0.333,'#84756e','#3c3431',0.037);
    disc(exhaust,0,0.246,'#302b28');
  }
  if(fine)for(const side of [-1,1]) for(let x=glass+0.83;x<bank;x+=0.72) {
    disc(x,side*0.616,0.025,'#ded3bf','#68564d',0.013);
  }
  // Only the mesh and bracing are exposed above the cooling group.
  const mid = (bank+ventEnd)/2, pitch = (ventEnd-bank)/2;
  const radius = Math.min(hx?0.78:0.72,pitch*0.415);
  plate(bank,-0.882,2*pitch,1.764,hx?'#a74a29':'#645b59',0.044);
  for (const d of [-1,1]) screenedFan(mid+d*pitch/2, radius);
  function screenedFan(x: number, r: number) {
    disc(x,0,r,'#302e2b','#a18d77',0.037);
    disc(x,0,r*0.88,'#494741',ink,thin);
    for(let i=-r+0.034;i<r;i+=fine?0.05:0.096) {
      const h=Math.sqrt(r*r-i*i);
      line(x+i,-h,x+i,h,'#827c71',fine?0.017:0.03);
      if(fine)line(x-h,i,x+h,i,'#292b28b8',0.009);
    }
    disc(x,0,r*0.131,'#837962');
    line(x-r,0,x+r,0,'#5a5850',0.047);
    line(x,-r,x,r,'#5a5850',0.047);
  }
  sides(()=>{
    line(bank+0.06,-0.803,ventEnd-0.06,-0.803,hx?lit:'#c9bfb5',0.046);
    if(hx)grille(bank+0.14,-1.031,2*pitch-0.28,0.157,false);
  });
  if(hx) {
    grille(ventEnd+0.15,-0.713,tip-ventEnd-0.76,1.426,false);
    plate(tip-0.40,-0.47,0.36,0.94,base,0.064);
    for(const y of [-0.26,0,0.26])disc(tip-0.11,y,0.096,'#cfc6a8');
  } else {
    plate(ventEnd,-0.87,tip-ventEnd,1.74,base,0.034,ink,0);
    sides(()=>line(ventEnd,-0.73,tip-0.12,-0.73,ivory,0.08));
    plate(tip-0.49,-0.27,0.48,0.54,low,0.145);
    disc(tip-0.16,0,0.141,'#403a32');
  }
  c.restore();
}
