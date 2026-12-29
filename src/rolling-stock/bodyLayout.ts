// Longitudinal landmarks in metres. Both the plan view and depot side
// elevation use this geometry. The origin is the car centre, +x long hood.
// Only interpret a photograph along its visible upper body between the two
// end sheets. Never include a coupler or a platform in its denominator.
export interface HoodLayout {
  nose: number;
  cabFace: number;
  cabBack: number;
  bank: number;
  bankEnd: number;
  tip: number;
}

export function hoodLayout(id: string, length: number): HoodLayout {
  const a = length / 2;
  const atFrame = (fraction: number) => length * (fraction - 0.5);
  switch (id) {
    case 'DF7G':
    case 'HXN3B': {
      // Rounded fractions measured on side images. Full coordinates and
      // the different HXN3B numbers are recorded in the review dossier.
      const hx = id === 'HXN3B';
      const nose = -a + length * (hx ? 0.026 : 0.027);
      const tip = a - length * (hx ? 0.022 : 0.026);
      const at = (f: number) => nose + (tip - nose) * f;
      return {
        nose, cabFace: at(hx ? 0.054 : 0.080), cabBack: at(hx ? 0.170 : 0.200),
        bank: at(hx ? 0.668 : 0.731), bankEnd: at(hx ? 0.869 : 0.910), tip,
      };
    }
    case 'JNR_DE10':
      // JTSB RA2016-2-1, side elevation in figure 7.
      return { nose: atFrame(0.027), cabFace: atFrame(0.244), cabBack: atFrame(0.426),
        bank: atFrame(0.778), bankEnd: atFrame(0.959), tip: atFrame(0.98) };
    case 'DB_BR294':
      // Average of the two opposed views, 294 618-4 and 294 800-8.
      return { nose: atFrame(0.047), cabFace: atFrame(0.307), cabBack: atFrame(0.481),
        bank: atFrame(0.767), bankEnd: atFrame(0.927), tip: atFrame(0.966) };
    case 'EMD_GP38_2':
      // EMD 8090, outline p.23. Datum is the 55 ft frame.
      return { nose: atFrame(0.018), cabFace: atFrame(0.139), cabBack: atFrame(0.262),
        bank: atFrame(0.769), bankEnd: atFrame(0.949), tip: atFrame(0.975) };
    case 'EMD_SW1500':
      // EMD SW1500 Operator's Manual fig. 0-1, cab end first.
      return { nose: atFrame(0.094), cabFace: atFrame(0.094), cabBack: atFrame(0.258),
        bank: atFrame(0.729), bankEnd: atFrame(0.938), tip: atFrame(0.952) };
    case 'SW-07':
      // Fictional GE 70-ton derivative. Cabin based on SP 5100 side view.
      return { nose: atFrame(0.10), cabFace: atFrame(0.10), cabBack: atFrame(0.28),
        bank: a-1.59, bankEnd: a-1.1, tip: a-0.93 };
    case 'GE_ES44AC':
      // BNSF 5971, checked against UP 7964 / 5478. The wing extends past the end panel.
      return { nose: atFrame(0.043), cabFace: atFrame(0.104), cabBack: atFrame(0.219),
        bank: atFrame(0.691), bankEnd: atFrame(0.972), tip: atFrame(0.972) };
    default:
      throw new Error('缺少机罩和司机室位置 ' + id);
  }
}
