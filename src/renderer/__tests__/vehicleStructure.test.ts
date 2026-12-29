import { describe, expect, it } from 'vitest';
import oak from '../../../public/maps/industrial_branch_yard.json';
import jr from '../../../public/maps/yokkaichi_jr_yard.json';
import referenceModels from '../../../tools/vehicle-review/models.json';
import { catalogFor, createNewGame, createSimulationState, createVehicle, parseMapJson, passengerFormation,
  serializeRuntimeSnapshot, type Vehicle } from '../../core';
import { vehicleForPainting } from '../vehicleRenderer';
import { describeCar, boxBounds } from '../vehicleMaterials';
import { stampSpec } from '../stampAtlas';
import { wheelGroups } from '../underframe';

const scaled = createNewGame(parseMapJson(JSON.stringify(jr)));
const models = catalogFor(scaled);
function vehicle(model: string, loaded = false, id = model) {
  return createVehicle(models.find(model)!, id, id, loaded, false);
}

describe('vehicle body identity, deck equipment and occlusion', () => {
  it('keeps all catalog models distinct even at the same body size and material', () => {
    const specs = Object.values(models.regions).flatMap(r =>
      [r.shunter, r.mainlineLoco, r.passengerCoach, ...Object.values(r.freightByCargo)]);
    specs.push(...Object.values(models.extras));
    const ids = new Set(specs.map(s => s.modelId));
    expect(ids).toEqual(new Set(Object.keys(referenceModels)));
    const keys = new Set<string>();
    for (const id of ids) {
      const stamp = describeCar(vehicle(id), true, false).stamp;
      expect(stamp.modelId).toBe(id);
      keys.add(stampSpec({ ...stamp, width: 3, length: 16, shape: 'van', variant: 0,
        cab: false, shellWidth: undefined, pantographs: undefined }, 2, 96).key);
    }
    expect(keys.size).toBe(ids.size);
  });

  it.each([
    ['JNR_DE10', [2,3]], ['JRF_DF200', [2,2,2]], ['DF7G', [3,3]], ['HXN3B', [3,3]],
    ['WAMU_80000', [1,1]], ['HBBINS', [1,1]], ['DB_BR294', [2,2]], ['EMD_SW1500', [2,2]],
  ] as const)('positions the running gear of %s in the local body frame', (id, counts) => {
    const v=vehicle(id);
    const art=describeCar(v, true, true);
    const wheels=wheelGroups(art.stamp);
    expect(wheels.map(g => g.length)).toEqual(counts);
    for (const x of wheels.flat()) expect(Math.abs(x)+0.405).toBeLessThan(v.length/2);
    const reversed=describeCar({ ...v, flipped:true },true,true);
    expect(reversed.reverse).toBe(true);
    expect(reversed.stamp).toEqual(art.stamp);
  });

  it('exposes bulk loads only through open tops', () => {
    for (const id of ['C70','C70E','EAOS','FALNS','BETHGON','ORE_GON']) {
      expect(describeCar(vehicle(id,true),true,true).stamp.loaded).toBe(true);
      expect(describeCar(vehicle(id),true,true).stamp.loaded).toBe(false);
    }
    for (const id of ['HOKI_1000','TAKI_1300','TAKI_1000','DOT_117','ZACNS','G70K','P70','WAMU_80000','HBBINS','HICUBE_BOX']) {
      expect(describeCar(vehicle(id,true),true,true).stamp).toEqual(describeCar(vehicle(id),true,true).stamp);
    }
  });

  it('keeps container ends clear of the walkways and well end walls', () => {
    for(const id of ['NX70','KOKI_107','SGNS','WELL_CAR']){
      const counts=new Set<number>();
      for(let i=0;i<60;i++) {
        const car=vehicle(id,true,'box-'+i);
        const {boxes,stamp}=describeCar(car,true,true);
        expect(stamp).toEqual(describeCar({...car,cargoLoaded:false},true,true).stamp);
        counts.add(boxes.length);
        const limit=id==='KOKI_107' ? car.length/2-0.64 : id==='WELL_CAR'?6.18:car.length/2;
        let right=-car.length/2;
        boxes.forEach((box,j)=>{
          const bounds=boxBounds(car.length,car.width,boxes.length,j,id);
          expect(box.length).toBe(bounds.length);
          expect(bounds.x).toBeGreaterThanOrEqual(right);
          right=bounds.x+bounds.length;
          expect(right).toBeLessThanOrEqual(limit);
        });
      }
      expect(counts).toEqual(new Set(id==='KOKI_107'?[2,3,5]:id==='NX70'?[2]:id==='SGNS'?[3]:[1]));
    }
  });

  it('restores the opposed driving ends of legacy KiHa pairs without changing the save', () => {
    const state = createSimulationState(parseMapJson(JSON.stringify(jr)));
    const c = state.consists[0];
    c.vehicles = passengerFormation(state,'rapid').map((v,i)=>createVehicle(v,String(i),'KiHa',false,i===0));
    const before=serializeRuntimeSnapshot(state);
    const views = c.vehicles.map((_,i)=>describeCar(vehicleForPainting(c,i,state),i===0,i===3));
    expect(views.map(v=>v.stamp.cab)).toEqual([true,true,true,true]);
    expect(views.map(v=>v.reverse)).toEqual([false,true,false,true]);
    expect(serializeRuntimeSnapshot(state)).toBe(before);
  });

  it('resolves anonymous old freight using the regional cargo type', () => {
    const state = createNewGame(parseMapJson(JSON.stringify(oak)));
    const cut = state.consists[1];
    const car: Vehicle = { ...cut.vehicles[0], cargoType:'ore', modelId:undefined };
    cut.vehicles=[car];
    expect(vehicleForPainting(cut,0,state).modelId).toBe('C70E');
    expect(car.modelId).toBeUndefined();
  });
});
