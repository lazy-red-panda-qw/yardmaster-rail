import { paintLongHood } from './longHood';
import { paintPassengerUnit } from './prototypeBody';
import { paintOtherPower } from './otherPower';
import { paintAsiaFreight } from './asiaFreight';
import { paintWestFreight } from './westFreight';
import { paintUnderframe } from './underframe';
import { createVehiclePen, type Pen } from './vehiclePen';
import { paints, type Stamp } from './vehicleMaterials';

function container(c: Pen, stamp: Stamp, fine: boolean) {
  const {plate,line,ends,ink}=createVehiclePen(c,fine);
  const {length,width}=stamp;
  const a=length/2,b=width/2;
  plate(-a,-b,length,width,paints.boxes[stamp.variant],0.042,ink,0.05);
  for(let x=-a+0.22;x<a-0.21;x+=fine ? 0.17 : 0.29) {
    line(x,-b+0.15,x,b-0.15,'#19191b78',fine?0.037:0.055);
    line(x+0.044,-b+0.15,x+0.044,b-0.15,'#fff1cf57',fine?0.024:0.04);
  }
  ends(()=>{
    line(-a+0.11,-b+0.09,a-0.11,-b+0.09,'#312820c9');
    line(a-0.112,-b+0.13,a-0.112,b-0.13,ink);
    for(const sign of [-1,1]) {
      const y=sign*(b-0.092);
      plate(a-0.222,y-0.081,0.21,0.162,'#b3a589',0.023);
      plate(a-0.18,y-0.029,0.128,0.058,ink,0.028);
    }
  });
}

// A model has a specific body even when it happens to share its length,
// cargo or palette with another model. No wheelset is painted above a roof.
export function paintBody(c: Pen, stamp: Stamp, fine: boolean) {
  if (stamp.shape === 'shortBox' || stamp.shape === 'longBox' || stamp.shape === 'jumboBox') {
    return container(c, stamp, fine);
  }
  paintUnderframe(c, stamp, fine);
  const paint = modelPainter(stamp.modelId);
  if (paint) {
    paint(c, stamp, fine);
  } else {
    // Only for imported bodies with an unknown identity. Catalog checks
    // reject any built-in model that reaches this branch.
    const { plate, shade } = createVehiclePen(c, fine);
    const {length,width}=stamp;
    plate(-length/2,-width/2,length,width,shade(-width/2,width/2,
      ['#605e57','#a69f8d','#7e796d','#514e48']),0.16);
  }
}

export function modelPainter(modelId?: string) {
  switch (modelId) {
    case 'DF7G': case 'HXN3B':
      return paintLongHood;
    case 'JRC_HC85': case 'JRC_KIHA75': case 'JRC_313_1300': case 'JRC_LOCAL':
      return paintPassengerUnit;
    case 'SW-07': case 'DF4D-MAIN': case 'JRF_DF200': case 'JNR_DE10':
    case 'EMD_SW1500': case 'EMD_GP38_2': case 'GE_ES44AC': case 'DB_BR294':
    case 'DB_BR185': case 'YZ25G': case 'AMFLEET_I': case 'DB_IC_COACH':
      return paintOtherPower;
    case 'C70': case 'C70E': case 'P70': case 'NX70': case 'G70K':
    case 'HOKI_1000': case 'WAMU_80000': case 'KOKI_107': case 'TAKI_1000': case 'TAKI_1300':
      return paintAsiaFreight;
    case 'BETHGON': case 'ORE_GON': case 'HICUBE_BOX': case 'WELL_CAR': case 'DOT_117':
    case 'EAOS': case 'FALNS': case 'HBBINS': case 'SGNS': case 'ZACNS':
      return paintWestFreight;
    default: return undefined;
  }
}
