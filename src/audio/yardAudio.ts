import type { SimState } from '../core/types';
import { SoundScene, type Geometry, type Listener, type Mix, type Voice, type EventSound, type Channel } from './scene';
import { makeSound } from './sounds';

export type AudioSettings = Record<Channel | 'master', number> & { muted: boolean };
export const defaults: AudioSettings = { master:65, trains:78, equipment:86, alerts:65, muted:false };
const channels: Channel[] = ['trains','equipment','alerts'];

export function parseSettings(raw: string | null): AudioSettings {
  const settings = { ...defaults };
  if (!raw) return settings;
  const value = JSON.parse(raw);
  for (const key of ['master' as const, ...channels]) {
    if (Number.isFinite(value?.[key])) settings[key] = Math.min(100, Math.max(0, Math.round(value[key])));
  }
  settings.muted = value?.muted === true;
  return settings;
}

type Sound = Mix & { sound: Voice['sound'] | EventSound['sound']; channel: Channel };
interface Playing {
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  pan: StereoPannerNode;
  level: GainNode;
}

function ramp(param: AudioParam, value: number, time: number, smoothing = 0.035) {
  param.setTargetAtTime(value, time, smoothing);
}

function adjust(node: Playing, mix: Mix, time: number) {
  ramp(node.source.playbackRate, mix.rate, time, 0.09);
  ramp(node.filter.frequency, mix.cutoff, time);
  ramp(node.pan.pan, mix.pan, time);
  ramp(node.level.gain, mix.gain, time);
}

function stop(node: Playing, time: number) {
  ramp(node.level.gain, 0, time, 0.012);
  node.source.stop(time + 0.075);
}

class Mixer {
  private readonly master: GainNode;
  private readonly buses: Record<Channel, GainNode>;
  private readonly loops = new Map<string, Playing>();
  private readonly shots = new Set<Playing>();
  private readonly bank = new Map<Sound['sound'], AudioBuffer>();

  constructor(readonly ctx: AudioContext) {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.knee.value = 9;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.19;
    limiter.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(limiter);
    this.buses = { trains:ctx.createGain(), equipment:ctx.createGain(), alerts:ctx.createGain() };
    for (const bus of Object.values(this.buses)) bus.connect(this.master);
  }

  configure(s: AudioSettings) {
    const time = this.ctx.currentTime;
    ramp(this.master.gain, s.muted ? 0 : (s.master/100)**1.5, time, 0.012);
    for (const channel of channels) ramp(this.buses[channel].gain, (s[channel]/100)**1.5, time, 0.015);
  }

  private play(sound: Sound, loop: boolean) {
    const ctx = this.ctx;
    let buffer = this.bank.get(sound.sound);
    if (!buffer) {
      buffer = makeSound(ctx, sound.sound);
      this.bank.set(sound.sound, buffer);
    }
    const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter();
    const pan = ctx.createStereoPanner(), level = ctx.createGain();
    const node = { source, filter, pan, level };
    source.buffer = buffer;
    source.loop = loop;
    filter.type = 'lowpass';
    filter.Q.value = -2;
    filter.frequency.value = sound.cutoff;
    source.playbackRate.value = sound.rate;
    pan.pan.value = sound.pan;
    level.gain.value = loop ? 0 : sound.gain;
    source.connect(filter).connect(pan).connect(level).connect(this.buses[sound.channel]);
    source.onended = () => {
      this.shots.delete(node);
      source.disconnect();
      filter.disconnect();
      pan.disconnect();
      level.disconnect();
    };
    source.start(0, loop ? Math.random()*buffer.duration : 0);
    return node;
  }

  mix(voices: Voice[], events: EventSound[]) {
    const time = this.ctx.currentTime;
    for (const [key, node] of this.loops) {
      if (voices.some(v => v.key === key)) continue;
      stop(node,time);
      this.loops.delete(key);
    }
    for (const voice of voices) {
      const node = this.loops.get(voice.key) ?? this.play(voice,true);
      this.loops.set(voice.key,node);
      adjust(node,voice,time);
    }
    for (const event of events) {
      if (this.shots.size >= 8) break;
      this.shots.add(this.play(event,false));
    }
  }

  preview(channel: Channel) {
    if (this.shots.size >= 8) return;
    const sound = channel === 'alerts' ? 'notice' : channel === 'equipment' ? 'couple' : 'rail';
    const node = this.play({ sound, channel, rate:1, gain:0.72, pan:0, cutoff:11500 }, false);
    this.shots.add(node);
    if (channel === 'trains') stop(node,this.ctx.currentTime + 1.2);
  }

  silence() {
    for (const node of this.loops.values()) stop(node,this.ctx.currentTime);
    for (const node of this.shots) stop(node,this.ctx.currentTime);
    this.loops.clear();
    this.shots.clear();
  }
}

export class YardAudio {
  settings: AudioSettings;
  private mixer?: Mixer;
  private readonly scene = new SoundScene();
  private game?: SimState;
  private lastUpdate = -Infinity;
  private lastTime = 0;
  private issue = '';
  onIssue?: (message: string) => void;

  constructor(private readonly key: string) {
    try {
      this.settings = parseSettings(localStorage.getItem(key));
    } catch {
      this.settings = { ...defaults };
      this.issue = '音量偏好读取失败，已使用默认值';
    }
  }

  get warning() { return this.issue; }

  private report(message: string) {
    this.issue = message;
    this.onIssue?.(message);
  }

  configure(settings: AudioSettings) {
    this.settings = settings;
    this.mixer?.configure(settings);
    if (settings.muted || !settings.master) this.silence();
    try {
      localStorage.setItem(this.key, JSON.stringify(settings));
      this.report('');
    } catch {
      this.report('浏览器未允许保存音量，本次调整仅在当前页面生效');
    }
  }

  // Called from the first pointer or keyboard gesture, including after an interruption.
  unlock = () => {
    if (this.settings.muted || !this.settings.master || document.hidden) return;
    try {
      if (!this.mixer) {
        this.mixer = new Mixer(new AudioContext());
        this.mixer.configure(this.settings);
      }
      const ctx = this.mixer.ctx;
      if (ctx.state !== 'running') {
        void ctx.resume().catch(() => this.report('音频启动失败，请检查浏览器声音权限'));
      }
    } catch {
      this.report('此浏览器无法启动 Web Audio');
    }
  };

  preview(channel: Channel) {
    this.unlock();
    this.mixer?.preview(channel);
  }

  update(state: SimState, geos: Geometry, camera: Listener, ms: number) {
    const mixer = this.mixer;
    if (!mixer) return;
    if (this.game && (this.game !== state || this.lastTime > state.simTimeSec)) this.silence();
    if (state.paused || document.hidden || this.settings.muted || !this.settings.master || mixer.ctx.state !== 'running') {
      if (this.game) this.silence();
      return;
    }
    if (ms - this.lastUpdate < 40) return;
    this.game = state;
    this.lastUpdate = ms;
    this.lastTime = state.simTimeSec;
    const { voices, events } = this.scene.sample(state,geos,camera);
    mixer.mix(voices,events);
  }

  silence = () => {
    this.game = undefined;
    this.lastUpdate = -Infinity;
    this.scene.reset();
    this.mixer?.silence();
  };

  dispose() {
    this.silence();
    if (this.mixer) void this.mixer.ctx.close();
    this.mixer = undefined;
  }
}
