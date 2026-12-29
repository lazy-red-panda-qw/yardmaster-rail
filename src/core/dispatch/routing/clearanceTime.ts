/** Time for a moving body to clear a series of speed-limited sections.
 * Each distance includes any required trailing clearance. A reverse pass
 * propagates lower downstream speeds back to the braking point. */
export interface MotionSection {
  distanceM: number;
  limitMps: number;
  accelerationMps2: number;
}

export function traversalTimeSec(sections: readonly MotionSection[], speedMps: number, brakingMps2: number) {
  if (!(brakingMps2 > 0) || !Number.isFinite(speedMps)) throw new Error('Invalid motion profile');
  const exit: number[] = [];
  let permitted = Infinity;
  for (let i = sections.length - 1; i >= 0; i--) {
    const { distanceM: d, limitMps: v, accelerationMps2: a } = sections[i];
    if (!(d >= 0 && v > 0 && a > 0 && Number.isFinite(d + v + a))) throw new Error('Invalid motion section');
    exit[i] = Math.min(permitted, v);
    permitted = Math.min(v, Math.sqrt(exit[i] ** 2 + 2 * brakingMps2 * d));
  }
  let speed = Math.min(Math.abs(speedMps), permitted), seconds = 0;
  for (let i = 0; i < sections.length; i++) {
    const { distanceM: d, limitMps, accelerationMps2: a } = sections[i];
    const b = brakingMps2;
    const peak = Math.min(limitMps, Math.sqrt((2 * a * b * d + b * speed ** 2 + a * exit[i] ** 2) / (a + b)));
    const end = Math.min(peak, exit[i]);
    const cruise = d - (peak ** 2 - speed ** 2) / (2 * a) - (peak ** 2 - end ** 2) / (2 * b);
    seconds += (peak - speed) / a + (peak - end) / b + (peak > 0 ? Math.max(0, cruise) / peak : 0);
    speed = end;
  }
  return seconds;
}
