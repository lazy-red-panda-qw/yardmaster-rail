import type { ServiceClass } from '../core/servicePlan';
import type { ContractCarSpec, Vehicle } from '../core/types';
import { catalogFor, getRollingStockPreset, type StockContext } from './catalog';
import { computeConsistLength } from './geometry';

export function passengerFormation(source: StockContext, service?: ServiceClass) {
  const preset = getRollingStockPreset(source);
  const { extras, localCoach } = catalogFor(source);
  const coach = service === 'limited_express' ? extras.JRC_HC85 :
    service === 'local_passenger' ? localCoach : preset.passengerCoach;
  const selfPowered = coach.isDmu || coach.isEmu;
  const count = selfPowered ? (service === 'local_passenger' ? 2 : 4) : 3;
  const cars = Array.from({ length: count }, () => coach);
  if (!selfPowered) cars.unshift(preset.mainlineLoco);
  return cars;
}

export function freightFormationLength(source: StockContext, specs: readonly ContractCarSpec[]) {
  const cars: { length: number }[] = [getRollingStockPreset(source).mainlineLoco];
  for (const car of specs) for (let i = 0; i < car.count; i++) cars.push(car);
  return computeConsistLength(cars);
}

// Cab ends are properties of the physical cars, including the two opposed
// driving ends in the middle of a pair of KiHa 75 sets.
export function configurePassengerUnit(v: Vehicle, index: number, count: number, setNumber: number, motorLeads: boolean) {
  if (!v.dimensions || v.kind !== 'passenger_coach') return;
  const pair = v.modelId === 'JRC_KIHA75';
  const motor = v.modelId === 'JRC_313_1300' && index === (motorLeads ? 0 : count - 1);
  v.unitRole = motor ? 'motorCab' : pair || index === 0 || index === count - 1 ? 'cab' : 'intermediate';
  v.flipped = pair ? index % 2 === 1 : index === count - 1;
  if (v.modelId === 'JRC_313_1300') {
    const number = 1301 + setNumber % 24;
    v.code = (motor ? 'クモハ313-' : 'クハ312-') + number;
  }
}
