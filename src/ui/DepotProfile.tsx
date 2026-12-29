import { hoodLayout } from '../rolling-stock/bodyLayout';
import type { PurchasableShunterSpec } from '../core';
import { wheelGroups } from '../renderer/underframe';

const white = '#efeade', glass = '#203038';
const elevations: Record<string, [hoodTop: number, shortTop: number]> = {
  DF7G: [1.86, 2.84], HXN3B: [1.84, 2.80], JNR_DE10: [2.89, 2.96],
  EMD_GP38_2: [2.15, 3.18], EMD_SW1500: [2.73, 4.37], DB_BR294: [2.73, 2.91],
};

function HoodProfile({ model }: { model: PurchasableShunterSpec }) {
  const { modelId, length, color } = model;
  const {nose, cabFace: x, cabBack, bank, bankEnd, tip: long} = hoodLayout(modelId, length);
  const [y, shortTop] = elevations[modelId];
  const a = length/2, w = cabBack-x;
  const df = modelId === 'DF7G', hx = modelId === 'HXN3B';
  const roof = df || modelId === 'JNR_DE10' ? '#cfcdc2' : hx ? '#e67a3b' : '#6b7473';
  const divisions = modelId==='EMD_SW1500' ? [0,1/3,2/3,1] : [0,modelId==='DB_BR294' ? 0.35 : 0.5,1];
  const stripe = modelId === 'EMD_GP38_2' ? '#e4bd55' : white;
  const vent = bankEnd - bank;
  return (
    <g>
      <path d={`M${nose} 4.54V${shortTop}h${x-nose}L${x+0.09} 2.03l0.32 -0.27h${w-0.58}L${x+w+0.21} ${y}H${long-0.15}l0.15 0.17V4.54Z`} fill={color} />
      {df && <path d={`M${nose} ${shortTop}H${x}L${x+0.18} 1.86H${cabBack+length*0.11}l-0.48 0.86H${cabBack-0.08}L${cabBack-0.22} 4.5H${nose}Z`} fill={white}/>}
      {hx && <path d={`M${nose} 3.05L${x} 3.24V2.18H${cabBack-0.08}V3.16L${cabBack-0.65} 3.55H${x}L${nose} 3.39Z`} fill={white}/>}
      <path d={`M${x-0.05} 2.07l0.34 -0.36h${w-0.46}l0.4 0.36Z`} fill={roof} />
      {divisions.slice(0,-1).map((position,i) => <rect key={i}
        x={x+0.22+position*(w-0.36)} width={(w-0.36)*(divisions[i+1]-position)-0.095} y="2.12" height="0.81" rx=".064" fill={glass}/>)}
      <rect x={x+w} width={long-x-w} y={df?2.81:3.29} height={df?0.49:0.115} fill={stripe}/>
      {df && <path d={`M${nose} 3.77H${x+w}V3.50H${long}`} fill="none" stroke={color} strokeWidth=".19"/>}
      {Array.from({length:8},(_,i)=><path key={i}
        d={`M${x+w+0.21+(bank-w-x-0.55)*i/8} ${y+0.20}V4.38`} stroke="#362d2760" strokeWidth=".055"/>)}
      <rect x={bank} y={y+0.12} width={vent} height={Math.min(1.11,4.16-y)} fill="#383f3e" rx=".08"/>
      {Array.from({length:6},(_,i)=><path key={i}
        d={`M${bank+0.09+i*(vent-0.3)/6} ${y+0.16}v0.98`} stroke="#85857a" strokeWidth=".086"/>)}
      {hx && <path d={`M${bank-0.10} 2.35h${vent+0.51}v-0.32h${-vent-0.37}Z`} fill="#ee833b"/>}
      {modelId==='EMD_SW1500' && [0.448,0.624].map(r=>
        <path key={r} d={`M${length*(r-0.5)-0.16} 2.8v-0.62h0.32v0.62Z`} fill="#776f62"/>)}
      {modelId==='DB_BR294' && <path d={`M${length*0.01-0.225} 2.79v-0.94h0.45v0.94Z`} fill="#7b7163"/>}
      <path d={`M${-a+0.18} 4.52v-1.04H${a-0.18}v1.04`} fill="none" stroke={df?'#b96866':white} strokeWidth=".067"/>
      {Array.from({length:14},(_,i)=><path key={i}
        d={`M${(i/13-0.5)*(length-0.36)} 3.47v1.06`} stroke={df?'#923333':white} strokeWidth=".055"/>)}
    </g>
  );
}

function TwinCab({ model }: { model: PurchasableShunterSpec }) {
  const a=model.length/2, traxx=model.modelId==='DB_BR185';
  const cabLength = model.length * (traxx ? 0.163 : 0.208);
  return (
    <g>
      <path d={`M${-a} 4.54V3.19l0.84 -1.16H${a-0.84}l0.84 1.16v1.35Z`} fill={traxx?'#bc4035':'#777979'}/>
      <rect x={-a+1} width={model.length-2} y="1.91" height=".25" fill="#898880"/>
      {[-1,1].map(sign=><g key={sign} transform={`scale(${sign} 1)`}>
        <path d={`M${a-cabLength} 2.09H${a-0.86}L${a} 3.22v1.33h${-cabLength}Z`} fill={model.color}/>
        <path d={`M${a-2.23} 2.28h1.38l0.54 0.83h-1.92Z`} fill={glass}/>
        <rect x={a-cabLength+0.1} y="2.32" width=".65" height="1.86" fill="none" stroke="#292628" strokeWidth=".055"/>
        <rect x={a-cabLength+0.2} y="2.51" width=".46" height=".62" fill={glass}/>
        <rect x={a-2.35} y="3.48" height=".22" width="2.35" fill={white}/>
        <rect x=".17" width={a-cabLength-0.42} y="2.36" height={traxx?0.48:1.45} fill="#404344"/>
        {traxx && <path d={`M${a-4} 1.9l1.37 -0.41l-1.44 -0.54h0.5h-1.04`}
          fill="none" stroke="#ada292" strokeWidth=".12"/>}
      </g>)}
    </g>
  );
}

export function DepotProfile({model}: { model: PurchasableShunterSpec }) {
  const a=model.length/2;
  return <svg viewBox="-12 0 24 7.5" className="ym-shop-silhouette" aria-hidden="true">
    <path d="M-11.42 6.41H11.42" stroke="#afa693" strokeWidth=".12"/>
    <rect x={-a} y="4.48" width={2*a} height=".59" fill={model.color}/>
    <rect x={-a-0.3} y="4.82" width={2*a+0.6} height=".29" fill="#8a857d"/>
    {wheelGroups(model).map((group,i) => <g key={i}>
      <rect x={group[0]-0.54} width={group[group.length-1]-group[0]+1.08} y="5.07" height=".88" fill="#595653" rx=".18"/>
      {group.map(x=><g key={x}>
        <circle cx={x} cy="5.88" r=".49" fill="#272a2a" stroke="#b4aba1" strokeWidth=".10"/>
        <circle cx={x} cy="5.88" r=".17" fill="#706c63"/>
      </g>)}
    </g>)}
    {model.silhouetteKind==='box' ? <TwinCab model={model}/> : <HoodProfile model={model}/>}
  </svg>;
}
