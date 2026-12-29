import { bogieInset } from '../rolling-stock/geometry';
import { createVehiclePen, type Pen } from './vehiclePen';
import type { Stamp } from './vehicleMaterials';

// Visual running gear only. Track sampling always uses the saved physics.
// Group positions on compressed legacy bodies are local layout distances.
export function wheelGroups(stamp: Pick<Stamp, 'modelId' | 'length'>): number[][] {
  const { length, modelId } = stamp;
  const a = length / 2;
  // Drawing dimensions from the original equipment sheets and site photos
  // listed in tools/vehicle-review. These are not simulation bogie offsets.
  if (modelId === 'HBBINS') return [[-4.5], [4.5]];
  if (modelId === 'WAMU_80000') return [[-2.65], [2.65]];
  if (modelId === 'SW-07') return [[0.116,0.312],[0.683,0.879]].map(group=>group.map(d=>(d-0.5)*length));
  if (modelId === 'EMD_SW1500') return [[0.133,0.330],[0.672,0.872]]
    .map(group => group.map(d => (d-0.5)*length));
  if (modelId === 'JNR_DE10') return [[0.110,0.249],[0.635,0.762,0.890]]
    .map(group => group.map(d => (d-0.5)*length));
  if (modelId === 'GE_ES44AC') return [[0.078,0.173,0.268],[0.743,0.838,0.930]]
    .map(group=>group.map(d=>(d-0.5)*length));
  if (modelId === 'JRF_DF200') return [-6.2,0,6.2].map(x=>[x-1.15,x+1.15]);
  function bogies(centers: number, wheelbase: number) {
    const inner = (centers-wheelbase)/2, outer = (centers+wheelbase)/2;
    return [[-outer,-inner],[inner,outer]];
  }
  switch (modelId) {
    // Standard DF4D freight bogies: 15.6 m extreme axle span,
    // with two 1.8 m pitches in each three-axle group.
    case 'DF4D-MAIN': return [[-7.8,-6,-4.2],[4.2,6,7.8]];
    case 'DB_BR185': return bogies(10.4,2.6);
    case 'DB_BR294': return bogies(7.0,2.5);
    case 'EMD_GP38_2': return bogies(34*0.3048,9*0.3048);
    case 'C70': case 'C70E': return bogies(9.21,1.83);
    // The original game box is shorter than the P70. Use the same
    // inner-box datum as the doors; the K6 wheelbase itself still fits.
    case 'P70': return bogies(12.1*(length-0.34)/16.094,1.83);
    case 'NX70': return bogies(10.92,1.83);
    case 'KOKI_107': return bogies(14.2,2.1);
    case 'TAKI_1000': return bogies(9.37,1.9);
    case 'SGNS': return bogies(14.2,1.8);
    case 'EAOS': return bogies(9,1.8);
    case 'FALNS': return bogies(7.50,1.8);
    case 'ZACNS': return bogies(11.04,1.8);
    case 'HICUBE_BOX': return bogies(12.446,1.778);
    case 'BETHGON': return bogies(12.3444,1.778);
    case 'DOT_117': return bogies(length*14.2113/18.2372,1.778);
    case 'HXN3B': case 'DF7G': {
      // Keep both three-axle groups inside the old compressed bodies.
      const hx = modelId === 'HXN3B';
      const pitch = hx ? 1.90 : 1.80;
      const nominal = hx ? 21.25 : 18.4;
      const step = pitch * Math.min(1, length / nominal);
      return (hx ? [0.217,0.784] : [0.232,0.804]).map(d=>{
        const x = (d-0.5)*length;
        return [x-step,x,x+step];
      });
    }
  }
  const position = modelId === 'JRC_HC85' || modelId === 'JRC_KIHA75' ? Math.min(7.2,a-2)
    : modelId === 'JRC_313_1300' ? 6.9
    : modelId === 'WELL_CAR' ? a-1.57
    // Where a centre distance is unpublished, use the game's own bogie
    // sampling position under the opaque shell. It is not a prototype value.
    : a - bogieInset(stamp);
  const pair = modelId === 'WELL_CAR' ? 0.85 : modelId === 'G70K' ? 1.75/2
    : modelId === 'TAKI_1300' || modelId === 'HOKI_1000' ? 1.65/2
    : modelId === 'JRC_KIHA75' ? 1.05 : 1.04;
  return bogies(2*position, 2*pair);
}

export function paintUnderframe(c: Pen, stamp: Stamp, fine: boolean) {
  const {plate, line, sides, ink} = createVehiclePen(c,fine);
  const narrowGauge = /^(JRC_|JNR_|JRF_|KOKI_|TAKI_|HOKI_|WAMU_)/.test(stamp.modelId ?? '');
  const halfGauge = narrowGauge ? 0.534 : 0.718;
  for (const axles of wheelGroups(stamp)) {
    const start = axles[0], end = axles[axles.length-1], center = (start+end)/2;
    for (const x of axles) {
      plate(x-0.08,-halfGauge-0.28,0.16,2*halfGauge+0.56,'#474643');
    }
    sides(()=>{
      for(const x of axles) {
        plate(x-0.405,-halfGauge-0.112,0.81,0.20,'#282827',0.047);
        if(fine)line(x-0.32,-halfGauge,x+0.32,-halfGauge,'#6c6d65',0.055);
      }
      const y=-halfGauge-0.34;
      if(axles.length>1)plate(start-0.24,y,end-start+0.48,0.205,'#4f524d',0.07);
      for(const x of axles) {
        plate(x-0.185,y-0.05,0.37,0.22,'#646761',0.05,ink);
        if (fine) line(x-0.11,y+0.026,x+0.11,y+0.026,'#979385',0.034);
      }
    });
    if(axles.length>1)plate(center-0.32,-halfGauge-0.25,0.64,2*halfGauge+0.5,'#40403c',0.095);
  }
}
