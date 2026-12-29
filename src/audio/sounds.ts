import type { Loop, Strike } from './scene';

// Mono source material at 24 kHz. Only mechanical sounds and a desk relay.
// Build once per sound, then vary playback rate and filtering for each source.
const hz = 24000, tau = 2*Math.PI;
const tone = (frequency: number, t: number) => Math.sin(tau*frequency*t);

function impact(t: number, noise: number, pitch: number) {
  if (t < 0) return 0;
  const s = t*pitch;
  return Math.min(1, s*1800) * (
    0.34*noise*Math.exp(-95*s) +
    0.52*tone(82,s)*Math.exp(-23*s) +
    0.32*tone(179,s)*Math.exp(-16*s) +
    0.2*tone(416,s)*Math.exp(-11*s) +
    0.12*tone(1281,s)*Math.exp(-8*s) +
    0.07*tone(2123,s)*Math.exp(-12*s)
  );
}

export function makeSound(ctx: BaseAudioContext, sound: Loop | Strike) {
  const shot = sound === 'notice' || sound === 'latch' || sound === 'couple' || sound === 'release';
  const duration = shot ? 0.9 : 2;
  const fade = Math.floor(0.04*hz);
  const samples = new Float32Array(duration*hz + (shot ? 0 : fade));
  let bass = 0, body = 0, treble = 0;
  for (let i=0; i<samples.length; i++) {
    const t = i/hz, noise = 2*Math.random()-1;
    bass += 0.035*(noise-bass);
    body += 0.21*(noise-body);
    treble += 0.72*(noise-treble);
    const hiss = treble - body;
    let sample: number;
    switch (sound) {
      case 'diesel': {
        // Uneven exhaust pulses, crank harmonics and a broad fan wash.
        const phase = t + 0.00034*tone(1.5,t) + 0.00012*tone(7,t);
        const pulse = (0.5+0.5*tone(32,phase))**4;
        sample = 0.17*tone(48,phase) + 0.14*tone(96,phase) + 0.07*tone(160,phase)
          + 0.04*tone(320,phase) + (0.66 + pulse)*bass + (0.16 + 0.47*pulse)*body
          + 0.055*hiss + 0.025*tone(675,phase);
        break;
      }
      case 'traction':
        sample = 0.16*tone(138,t) + 0.09*tone(414,t) + 0.044*tone(831,t)
          + 0.024*tone(1242,t) + 0.48*bass + 0.11*body;
        break;
      case 'rail': {
        const joint = t % 1;
        const rumble = 0.74*bass + 0.16*body + 0.07*hiss;
        sample = rumble*(0.92 + 0.08*tone(5,t)) + 0.52*impact(joint,noise,1.23)
          + 0.38*impact(joint-0.146,noise,1.37) + 0.3*impact(joint-0.64,noise,1.45)
          + 0.35*impact(joint-0.787,noise,1.28);
        break;
      }
      case 'air': sample = (0.43*hiss + 0.15*body)*(0.94 + 0.06*tone(4,t)); break;
      case 'servo':
        sample = 0.17*tone(100,t) + 0.08*tone(298,t) + 0.067*tone(602,t)
          + 0.33*body*(0.65 + 0.35*tone(23,t));
        break;
      case 'brake': {
        const wobble = t + 0.00012*tone(5,t);
        sample = 0.22*hiss + 0.32*body + (0.065*tone(1374,wobble) + 0.034*tone(2198,wobble))
          * (0.55 + 0.45*tone(2.5,t));
        break;
      }
      case 'couple':
        sample = 0.84*impact(t,noise,0.84) + 0.46*impact(t-0.093,noise,1.55)
          + 0.22*impact(t-0.252,noise,1.2);
        break;
      case 'release':
        sample = 0.44*impact(t,noise,1.7) + 0.43*impact(t-0.145,noise,1.23)
          + 0.3*hiss*Math.exp(-4.8*t);
        break;
      case 'latch': sample = 0.57*impact(t,noise,1.5) + 0.36*impact(t-0.058,noise,2.1); break;
      case 'notice': sample = 0.45*impact(t,noise,3.8) + 0.32*impact(t-0.1,noise,4.2); break;
    }
    samples[i] = Math.tanh(sample) * (shot ? Math.min(1, (duration-t)*35) : 1);
  }
  const buffer = ctx.createBuffer(1, duration*hz, hz);
  const data = buffer.getChannelData(0);
  data.set(samples.subarray(0, data.length));
  if (!shot) {
    // Crossfade the extra tail into the attack so broadband loops stay continuous.
    for (let i=0; i<fade; i++) data[i] += (samples[data.length+i]-data[i])*(1-i/fade);
  }
  return buffer;
}
