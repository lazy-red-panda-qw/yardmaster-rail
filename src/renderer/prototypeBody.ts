import type { Stamp } from './vehicleMaterials';
import { createVehiclePen, type Pen } from './vehiclePen';

// +x is the driving end. Roof fittings and glazing are clipped by the car
// outline, not scaled from a front elevation. See main-vehicles.md.
export function paintPassengerUnit(c: Pen, stamp: Stamp, fine: boolean) {
  const { plate, line, disc, grille, sides, ends, ink, shade, thin } = createVehiclePen(c, fine);
  const h = stamp.length/2, b = (stamp.shellWidth ?? stamp.width)/2 - 0.025;
  const express = stamp.modelId === 'JRC_HC85';
  const rapid = stamp.modelId === 'JRC_KIHA75';
  const electric = stamp.modelId === 'JRC_313_1300';
  const nose = h - 0.053;
  const driving = stamp.cab;
  const shoulder = driving ? nose - (express ? 2.54 : rapid ? 0.52 : 0.76) : nose - 0.13;
  const roofEnd = driving ? nose - (express ? 2.82 : 1.22) : nose - 0.21;
  const dark = '#202329', ivory = '#faf6ed', orange = '#e27930';
  const metal = shade(-b,b,['#555d60','#bcc1bf','#dadbd4','#c6c9c7','#a1a7a5','#6f7472','#414945']);
  const shell = shade(-b,b,['#969992','#e7e7e1','#fffdf7','#ecece7','#94968e']);
  const silver = shade(-1,1,['#6c7171','#d4d5d1','#babfbf','#9ea3a1','#686d6c']);
  const shadow = '#2a292947';

  // The rounded windscreen and crown share one continuous exterior edge.
  function outline() {
    const endWidth = !driving ? b-0.16 : express ? 0.44 : 0.99;
    c.beginPath();
    c.moveTo(-h+0.05,-b+0.135);
    c.quadraticCurveTo(-h+0.05,-b,-h+0.24,-b);
    c.lineTo(shoulder,-b);
    c.bezierCurveTo(shoulder+(nose-shoulder)*0.73,-b,nose,-b+0.24,nose,-endWidth);
    c.lineTo(nose,endWidth);
    c.bezierCurveTo(nose,b-0.24,shoulder+(nose-shoulder)*0.73,b,shoulder,b);
    c.lineTo(-h+0.24,b);
    c.quadraticCurveTo(-h+0.05,b,-h+0.05,b-0.135);
    c.closePath();
  }

  function acUnit(x: number, length: number, w: number) {
    const a=x-length/2;
    const edge=w/2;
    plate(a+0.06,-edge+0.10,length,w+0.025,shadow,0.12,ink,0);
    plate(a,-edge,length,w,'#575e60',0.118);
    plate(a+0.042,-edge+0.045,length-0.084,w-0.09,silver,0.112,'#686b63');
    sides(()=>{
      line(a+0.19,-edge+0.095,a+length-0.19,-edge+0.095,'#e2e4de',0.034);
      if (fine) for(let t=a+0.25;t<a+length-0.14;t+=0.42)disc(t,-edge+0.124,0.017,'#dadad1');
    });
    for(const d of [-1,1]) {
      const panel=express ? 1.26 : rapid ? 0.83 : 0.67;
      const gx=x+d*(length/2-panel/2-0.22);
      grille(gx-panel/2,-edge+0.215,panel,w-0.43,!rapid);
      line(gx-panel/2,0,gx+panel/2,0,'#b6bcb9',0.047);
      if (express) line(gx,-edge+0.2,gx,edge-0.2,'#a6a9a2',0.045);
    }
    const clear=length/2-(express ? 1.63 : rapid ? 1.20 : 1.02);
    plate(x-clear,-edge+0.17,2*clear,w-0.34,shade(-edge,edge,
      ['#828887','#dfe1dd','#c7ccc7','#a0a4a4','#7a7d7d']),0.062,'#555b59');
    if(rapid) {
      grille(x-0.33,-edge+0.27,0.66,w-0.54);
    } else {
      line(x,-edge+0.19,x,edge-0.19,'#5b5f5c',thin);
      if (fine)for(const sign of [-1,1]){
        for(const side of [-1,1])plate(x+sign*(clear-0.16)-0.076,side*(edge-0.31)-0.025,0.152,0.05,'#848983',0.012);
      }
    }
  }

  function antenna(x: number,y: number) {
    plate(x-0.17,y-0.087,0.36,0.174,'#8a8e88',0.028);
    disc(x+0.08,y,0.074,ivory);
    line(x+0.07,y,x-0.18,y,'#595953',0.041);
  }

  function collector(x: number, sign: number) {
    c.save();
    c.translate(x,0);
    c.scale(sign,1);
    plate(-0.94,-0.64,1.88,1.28,'#777b79',0.064);
    sides(()=>{
      for(const dx of [-0.74,0.74]) {
        disc(dx,-0.52,0.137,'#54514b');
        disc(dx,-0.52,0.102,'#e1d8bf');
        disc(dx,-0.52,0.05,'#8c7563');
      }
      line(-0.74,-0.52,0.74,-0.52,'#353937',0.066);
      line(-0.63,-0.49,0.73,0,'#393d38',0.065);
      line(-0.24,-0.44,0.53,-0.44,'#9a795e',0.035);
      line(-0.8,-0.52,-0.8,-0.81,'#735237',0.038);
    });
    line(-0.83,-0.53,-0.83,0.53,ink,0.077);
    line(0.73,0.035,-0.32,0.035,'#262c29',0.116);
    line(0.61,-0.03,-0.34,-0.03,'#a77956',0.034);
    for(const p of [-0.37,-0.22]) {
      line(p,-0.92,p,0.92,'#303430',0.062);
      sides(()=>line(p,-0.91,p+0.12,-1.076,'#4a4944',0.04));
    }
    disc(0.72,0,0.092,'#676a64');
    c.restore();
  }

  plate(-h,-0.48,stamp.length,0.96,dark,0.035);
  outline();
  c.fillStyle=metal;c.fill();c.lineWidth=0.039;c.strokeStyle=ink;c.stroke();
  c.save();c.clip();
  // Window belts are vertical; leave only the rolled edge and rain gutter in view.
  sides(()=>{
    line(-h+0.14,-b+0.066,roofEnd,-b+0.066,orange,0.083);
    if(rapid)line(-h+0.14,-b+0.148,roofEnd,-b+0.148,'#eda160',0.033);
    line(-h+0.14,-b+0.227,roofEnd,-b+0.227,'#e3e4de',0.043);
    const doors=express ? [-h+1.15,h-3.35] : [-h+1.72,0,h-2.43];
    for(const x of doors) {
      const w=express?0.89:1.3;
      plate(x-w/2,-b+0.131,w,0.093,'#deddd6',0.019,'#727670');
      if(!express)line(x,-b+0.116,x,-b+0.237,'#505550');
    }
  });
  const ridge = shade(-1.18,1.18,express?['#868b8c','#bec3c0','#c9cbc6','#bec0bb','#828885']:
    ['#767b79','#a8aca9','#bdbfba','#a8aba7','#7c8180']);
  plate(-h+0.18,-1.175,h+roofEnd-0.18,2.35,ridge,0.085,'#6a6f6e');
  if(fine) {
    for(let y=-0.985;y<1.02;y+=0.164)line(-h+0.3,y,roofEnd-0.01,y,'#6168654f',0.011);
  }
  for(let x=-h+1.62;x<roofEnd-0.15;x+=1.65)line(x,-1.14,x,1.14,'#54595466',0.018);
  if(express) {
    acUnit(-0.38,5.68,1.93);
    plate(2.72,-0.64,0.92,1.28,'#adafa8',0.08);
    grille(2.82,-0.53,0.72,1.06,false);
    for (const x of [-h+1.04, roofEnd-0.61]) {
      plate(x-0.27,-0.34,0.54,0.68,'#a3a8a4',0.081);
      disc(x,0,0.218,'#696e6b');
      disc(x,0,0.149,'#bbc2bc');
    }
    if(driving) {
      plate(-h+1.89,-0.80,1.86,1.60,silver,0.093,'#646b68');
      line(-h+2.31,-0.78,-h+2.31,0.78,'#7d8583');
      antenna(roofEnd-0.66,-0.69);
    }
  } else if(rapid) {
    for(const sign of [-1,1]) {
      acUnit(sign*4.06,4.18,1.83);
      const x=sign*1.2, y=sign*0.49;
      plate(x-0.26,y-0.22,0.52,0.44,'#958b79',0.034);
      disc(x,y,0.175,'#655f55');disc(x,y,0.12,'#2b2d2b');
    }
    antenna(roofEnd-0.65,-0.36);
  } else {
    for(const sign of [-1,1])acUnit(sign*3.35,3.66,1.69);
    if(stamp.pantographs){
      for(const y of [0.95,1.04])line(-7.41,y,6.98,y,'#4f514b',0.034);
      collector(-7.39,1);collector(6.96,-1);
    } else {
      plate(-h+1.61,-0.45,0.99,0.90,silver,0.06);
      antenna(roofEnd-0.64,0);
      if(!electric) {
        plate(-0.52,-0.51,0.64,0.51,'#999081',0.07);
        disc(-0.24,-0.27,0.17,'#454139');
      }
    }
  }

  if (driving) {
    // A white composite shoulder curls up around the cab. Its upper edge
    // meets the dark forehead in a tangent, with no white gap at the door.
    c.beginPath();
    c.moveTo(roofEnd-0.16,-b);
    c.bezierCurveTo(roofEnd+0.07,-b+0.14,roofEnd+0.16,-1.04,roofEnd+0.16,0);
    c.bezierCurveTo(roofEnd+0.16,1.04,roofEnd+0.07,b-0.14,roofEnd-0.16,b);
    c.lineTo(h,b); c.lineTo(h,-b); c.closePath();
    c.fillStyle=shell;c.fill();
    if (express) {
      const start=nose-1.96;
      sides(()=>{
        c.beginPath();
        c.moveTo(roofEnd-0.28,-b+0.068);
        c.bezierCurveTo(roofEnd+0.38,-b+0.065,start-0.22,-b+0.022,start+0.32,-b-0.018);
        c.lineWidth=0.08; c.strokeStyle=orange; c.stroke();
        line(start-0.93,-1.22,start-0.28,-1.26,'#4b5254',0.057);
        plate(start-0.58,-1.016,0.33,0.16,'#7c807e',0.038);
        disc(start-0.425,-0.93,0.09,'#383c3c');
      });
      // One uninterrupted cap, including the black door surround. The
      // windshield is a reflecting band recessed beneath the crown lip.
      c.beginPath();
      c.moveTo(start,0);
      c.bezierCurveTo(start,-0.89,start+0.12,-1.30,start+0.62,-1.367);
      c.bezierCurveTo(nose-0.39,-1.379,nose+0.025,-0.94,nose+0.025,-0.42);
      c.lineTo(nose+0.025,0.42);
      c.bezierCurveTo(nose+0.025,0.94,nose-0.39,1.379,start+0.62,1.367);
      c.bezierCurveTo(start+0.12,1.30,start,0.89,start,0);
      c.closePath();
      c.fillStyle=shade(-1.37,1.37,['#17181e','#443c42','#4f4549','#3c373d','#231f25','#15171c']);
      c.fill();
      c.save(); c.clip();
      c.beginPath();
      c.moveTo(start+0.25,-1.41);
      c.bezierCurveTo(nose-0.84,-1.27,nose-0.48,-0.88,nose-0.47,0);
      c.bezierCurveTo(nose-0.48,0.88,nose-0.84,1.27,start+0.25,1.41);
      c.lineTo(h+0.1,1.41); c.lineTo(h+0.1,-1.41); c.closePath();
      c.fillStyle=shade(-1.36,1.36,['#121820','#293c44','#16232b','#172129','#25343b','#11161c']);
      c.fill();
      c.lineWidth=0.038; c.strokeStyle='#14171c';c.stroke();
      sides(()=>{
        // Door seams stay inside the black mask. The roof light is inset.
        line(nose-0.46,-0.377,nose+0.02,-0.344,'#0b1014',0.036);
        line(nose-0.42,-0.34,nose-0.088,-0.32,'#39525a',thin);
        c.beginPath();
        c.moveTo(start+0.77,-1.28);
        c.bezierCurveTo(nose-0.68,-1.19,nose-0.33,-0.97,nose-0.23,-0.46);
        c.lineWidth=0.055;c.strokeStyle='#69929a72';c.stroke();
        if(fine) {
          line(nose-0.113,-0.42,nose-0.2,-0.79,'#10161b',0.029);
          line(nose-0.2,-0.79,nose-0.38,-0.87,'#10161b',0.023);
        }
      });
      c.beginPath();
      c.moveTo(nose-0.83,-0.69);
      c.bezierCurveTo(nose-1.09,-0.34,nose-1.09,0.34,nose-0.83,0.69);
      c.bezierCurveTo(nose-0.665,0.54,nose-0.665,-0.54,nose-0.83,-0.69);
      c.fillStyle=shade(-0.69,0.69,['#98928a',ivory,'#fffdf2','#c1bcb2']);
      c.fill();c.strokeStyle='#282125';c.lineWidth=0.023;c.stroke();
      c.restore();
      antenna(roofEnd+0.47,0);
    } else {
      const sill=nose-(rapid?0.62:0.49);
      const window=shade(-1.4,1.4,['#1d262c','#43585c','#1e292e','#3e5057','#16212a']);
      // The KiHa has a black surround around the route indicators.
      // The 313 has white corner pillars and two flat windshield panes.
      sides(()=>{
        c.beginPath();
        c.moveTo(sill-0.06,rapid?-b:-1.24);
        c.quadraticCurveTo(sill+0.095,-0.80,sill+0.07,-0.345);
        c.lineTo(nose+0.02,-0.345);
        c.quadraticCurveTo(nose,-1.15,nose-0.23,rapid?-b:-1.23);
        c.closePath();
        c.fillStyle=window;c.fill();
        c.lineWidth=0.037;c.strokeStyle=dark;c.stroke();
        line(sill+0.144,-0.46,sill+0.111,-0.94,'#8ca7aaa1',0.032);
        line(nose-0.128,-0.44,nose-0.19,-0.86,'#10191d',0.024);
        if(!rapid)plate(sill-0.32,-1.392,0.38,0.095,'#34454b',0.036);
        else line(sill-0.39,-1.31,sill+0.01,-1.28,'#202729',0.094);
      });
      plate(nose-0.48,-0.345,0.49,0.69,rapid?ivory:'#777d79',0.048);
      plate(nose-0.23,-0.264,0.23,0.528,'#273438',0.019);
      if (electric || rapid) {
        plate(sill-0.196,-0.286,0.254,0.572,rapid?'#d3d3c8':'#686c69',0.081);
        sides(()=>disc(sill-0.061,-0.12,0.087,'#fff6d9'));
      }
    }
  }
  c.restore();
  // The gangway fits between adjacent cars. Its folded fabric is seen
  // from above only at the flat ends, never across an open driving cab.
  function diaphragm() {
    plate(-h,-0.585,0.13,1.17,'#373a39',0.02);
    line(-h+0.068,-0.56,-h+0.068,0.56,'#868581',0.025);
  }
  if (driving) diaphragm(); else ends(diaphragm);
}
