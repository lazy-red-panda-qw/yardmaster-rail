import type { Loop, Strike } from './scene';
import recordings from './recordings.json';
import recordingUrl from './yard.wav?url';

type SoundName = Loop | Strike;
export type SoundBank = Map<SoundName, AudioBuffer>;

// One same-origin PCM recording, with short guards between takes. Slice only
// after decode since the AudioContext resamples to the playback device's rate.
export async function loadRecordings(ctx: AudioContext): Promise<SoundBank> {
  const response = await fetch(recordingUrl);
  if (!response.ok) throw new Error('音效文件请求失败 ' + response.status);
  const decoded = await ctx.decodeAudioData(await response.arrayBuffer());
  const rate = decoded.sampleRate;
  const track = decoded.getChannelData(0);
  const bank: SoundBank = new Map();
  for (const name of Object.keys(recordings) as Array<keyof typeof recordings>) {
    const { start, duration } = recordings[name];
    const offset = Math.round(start*rate), length = Math.round(duration*rate);
    if (offset + length > track.length) throw new Error('音效文件不完整');
    const clip = ctx.createBuffer(1,length,rate);
    clip.getChannelData(0).set(track.subarray(offset,offset+length));
    bank.set(name,clip);
  }
  return bank;
}

// Synthesize only the continuous auxiliary sounds and desk notification.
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

export function makeSound(ctx: BaseAudioContext, sound: SoundName) {
  const shot = sound === 'notice';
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
      case 'traction':
        sample = 0.16*tone(138,t) + 0.09*tone(414,t) + 0.044*tone(831,t)
          + 0.024*tone(1242,t) + 0.48*bass + 0.11*body;
        break;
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
      case 'notice': sample = 0.45*impact(t,noise,3.8) + 0.32*impact(t-0.1,noise,4.2); break;
      default: throw new Error('缺少机械音效 ' + sound);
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
