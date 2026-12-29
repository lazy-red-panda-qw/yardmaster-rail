import { useState } from 'react';
import {
  blockColors, blockLabels, blockSequence, blockTelemetry, isPowered, validateHazmatFormation,
  type Consist, type FreightContract, type SimState,
} from '../core';

export function BlockOrderStrip({ state, order, train }: { state: SimState; order?: FreightContract; train?: Consist }) {
  const [fromB, setFromB] = useState(false);
  const cuts = order ? state.consists.filter((v) => !v.dispatched && v.vehicles.some((car) => car.contractId === order.id)) : [];
  const c = train ?? (cuts.length === 1 ? cuts[0] : undefined);
  const result = c && blockTelemetry(state, c, fromB);
  const tags = order ? Array.from({ length: order.carCount }, (_, i) => blockSequence(state.map, order, i)) :
    result?.cars.filter((v) => v.destinationBlockId) ?? [];
  const destinations = [...new Map(tags.map((t) => [t.sequenceIndex!, t.destinationBlockId!])).entries()]
    .sort(([a], [b]) => a - b);
  if (destinations.length < 2 && !result?.eligible) return null;
  const strict = order?.strictBlockOrder || result?.cars.some((v) =>
    state.contracts.some((o) => o.id === v.contractId && o.strictBlockOrder));
  const hazard = c && !validateHazmatFormation(c.vehicles, state.map.signalSystem).valid;
  return <div className="ym-block-order">
    {strict && <b title="乱序扣基础运杂费 5% 并扣信誉">严控站顺 · </b>}
    {destinations.map(([, name]) => name).join(' → ')}
    {c && result ? <>
      <div>{result.cars.map((v) => v.destinationBlockId && <i key={v.id}
        className={result.errors.has(v.destinationBlockId) ? 'misplaced' : ''}
        style={{ borderColor: blockColors[v.sequenceIndex! % blockColors.length] }}
        title={v.code + ' · ' + v.destinationBlockId}>
        {v.id === result.exemptVehicleId ? '隔' : v.sequenceIndex! + 1} · {v.code.split('-').at(-1)}
      </i>)}</div>
      {hazard ? '待垫隔离车' : result.eligible ? blockLabels[result.grade] : '待集结'}
      {!isPowered(c) && <button type="button" onClick={(e) => { e.stopPropagation(); setFromB(!fromB); }}>
        挂{fromB ? 'B' : 'A'}端预览 ⇄
      </button>}
    </> : cuts.length > 1 && <div>分布于 {cuts.length} 组 · 待集结</div>}
  </div>;
}
