import type { Settings } from './store';
import { noteFreq } from './util';

export type Cue =
  | 'click' | 'confirm' | 'join' | 'tick' | 'warn' | 'money' | 'vote' | 'lock'
  | 'vault' | 'vaultOpen' | 'betray' | 'eliminate' | 'victory' | 'defeat'
  | 'finalDrums' | 'finalReveal' | 'burn' | 'immune';

// All audio is synthesized locally with the Web Audio API: no external assets, no licences required.
class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private settings: Settings | null = null;
  private ambientOn = false;
  private noiseBuffer: AudioBuffer | null = null;

  apply(settings: Settings) {
    this.settings = settings;
    if (!this.ctx || !this.master || !this.sfxBus || !this.musicBus) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(settings.muted ? 0 : settings.master, t, 0.03);
    this.sfxBus.gain.setTargetAtTime(settings.sfx, t, 0.03);
    this.musicBus.gain.setTargetAtTime(settings.music * 0.5, t, 0.05);
  }

  // Must be called from a user gesture (browser autoplay policy).
  unlock() {
    try {
      if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
      const AC: typeof AudioContext | undefined = window.AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.sfxBus = this.ctx.createGain();
      this.musicBus = this.ctx.createGain();
      this.sfxBus.connect(this.master);
      this.musicBus.connect(this.master);
      this.master.connect(this.ctx.destination);
      // white-noise buffer for percussive effects
      const len = this.ctx.sampleRate * 1.2;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
      this.ambientOn = false;
      if (this.settings) this.apply(this.settings);
      this.startAmbient();
    } catch { /* audio unavailable: game continues silently */ }
  }

  private startAmbient() {
    if (!this.ctx || !this.musicBus || this.ambientOn) return;
    this.ambientOn = true;
    const ctx = this.ctx;
    const bus = this.musicBus;
    // Low cinematic drone: two detuned oscillators through a slow filter LFO
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    filter.Q.value = 0.7;
    filter.connect(bus);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 140;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();
    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.22;
    droneGain.connect(filter);
    [55, 82.5, 110.3].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 2 ? 'sine' : 'triangle';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = i === 2 ? 0.12 : 0.28;
      o.connect(g);
      g.connect(droneGain);
      o.start();
    });
    // Slow, sparse "vault shimmer" notes
    const shimmer = () => {
      if (!this.ctx || !this.musicBus) return;
      if (!this.settings?.muted) {
        const notes = [69, 72, 76, 74, 67, 71];
        const n = notes[Math.floor(Math.random() * notes.length)];
        this.blip(noteFreq(n + 12), 1.6, 'sine', 0.05, 0, undefined, this.musicBus);
        this.blip(noteFreq(n + 19), 1.2, 'sine', 0.025, 0.12, undefined, this.musicBus);
      }
      this.shimmerTimer = window.setTimeout(shimmer, 5200 + Math.random() * 4200);
    };
    this.shimmerTimer = window.setTimeout(shimmer, 2500);
  }
  private shimmerTimer: number | null = null;

  private blip(freq: number, dur: number, type: OscillatorType, vol: number, when = 0, slideTo?: number, bus?: GainNode) {
    if (!this.ctx) return;
    try {
      const ctx = this.ctx;
      const t0 = ctx.currentTime + when;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(Math.max(20, freq), t0);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + Math.min(0.02, dur * 0.2));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(bus ?? this.sfxBus ?? ctx.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.05);
    } catch { /* ignore */ }
  }

  private thump(freq: number, dur: number, vol: number, when = 0, slideTo?: number) {
    this.blip(freq, dur, 'sine', vol, when, slideTo);
  }

  private noise(dur: number, vol: number, when = 0, filterFreq = 1200, type: BiquadFilterType = 'lowpass') {
    if (!this.ctx || !this.noiseBuffer || !this.sfxBus) return;
    try {
      const ctx = this.ctx;
      const t0 = ctx.currentTime + when;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = filterFreq;
      const g = ctx.createGain();
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(f); f.connect(g); g.connect(this.sfxBus);
      src.start(t0);
      src.stop(t0 + dur + 0.05);
    } catch { /* ignore */ }
  }

  play(cue: Cue) {
    if (!this.ctx || !this.settings || this.settings.muted) return;
    try {
      switch (cue) {
        case 'click':
          this.blip(760, 0.055, 'triangle', 0.12);
          break;
        case 'confirm':
          this.blip(520, 0.07, 'triangle', 0.14); this.blip(780, 0.09, 'triangle', 0.14, 0.06);
          break;
        case 'lock':
          this.thump(180, 0.12, 0.22); this.blip(1200, 0.05, 'square', 0.06, 0.02);
          break;
        case 'join':
          this.blip(noteFreq(76), 0.12, 'sine', 0.14); this.blip(noteFreq(81), 0.16, 'sine', 0.12, 0.09);
          break;
        case 'tick':
          this.blip(1100, 0.04, 'square', 0.05);
          break;
        case 'warn':
          this.blip(880, 0.09, 'square', 0.1); this.blip(660, 0.09, 'square', 0.08, 0.1);
          break;
        case 'money':
          [84, 88, 91, 96].forEach((n, i) => this.blip(noteFreq(n), 0.16, 'sine', 0.12, i * 0.055));
          this.noise(0.12, 0.04, 0, 5200, 'highpass');
          break;
        case 'vote':
          this.thump(140, 0.09, 0.22); this.blip(420, 0.05, 'triangle', 0.08, 0.02);
          break;
        case 'vault':
          this.thump(70, 0.7, 0.4, 0, 42); this.noise(0.5, 0.12, 0.05, 300);
          this.blip(196, 0.3, 'square', 0.06, 0.3); this.blip(147, 0.45, 'square', 0.06, 0.42);
          break;
        case 'vaultOpen':
          this.noise(0.9, 0.22, 0, 900); this.thump(90, 0.8, 0.4, 0.05, 38);
          [48, 52, 55, 60].forEach((n, i) => this.blip(noteFreq(n + 12), 0.5, 'sawtooth', 0.06, 0.25 + i * 0.08));
          break;
        case 'betray':
          this.thump(110, 0.5, 0.34, 0, 45);
          this.blip(noteFreq(63), 0.35, 'sawtooth', 0.12, 0);
          this.blip(noteFreq(59), 0.4, 'sawtooth', 0.12, 0.18);
          this.blip(noteFreq(54), 0.7, 'sawtooth', 0.12, 0.36);
          this.noise(0.3, 0.1, 0.36, 500);
          break;
        case 'eliminate':
          this.thump(160, 1.1, 0.4, 0, 48);
          this.noise(0.6, 0.13, 0, 260);
          this.blip(noteFreq(50), 0.9, 'triangle', 0.14, 0.05, noteFreq(43));
          break;
        case 'immune':
          [72, 76, 79, 84].forEach((n, i) => this.blip(noteFreq(n), 0.22, 'triangle', 0.13, i * 0.08));
          break;
        case 'victory':
          [60, 64, 67, 72, 76, 79, 84].forEach((n, i) => {
            this.blip(noteFreq(n), 0.5, 'sawtooth', 0.08, i * 0.11);
            this.blip(noteFreq(n), 0.5, 'triangle', 0.14, i * 0.11);
          });
          this.thump(60, 1.4, 0.28, 0.66);
          this.noise(0.8, 0.07, 0.66, 6000, 'highpass');
          break;
        case 'defeat':
          [57, 54, 50, 45].forEach((n, i) => this.blip(noteFreq(n), 0.6, 'triangle', 0.15, i * 0.22));
          this.thump(50, 1.2, 0.28, 0.6, 34);
          break;
        case 'finalDrums':
          for (let i = 0; i < 10; i++) this.thump(120, 0.12, 0.14 + i * 0.025, i * 0.18, 70);
          this.noise(0.4, 0.08, 1.8, 700);
          break;
        case 'finalReveal':
          this.thump(60, 1.5, 0.42, 0, 32);
          [48, 55, 60, 63, 67].forEach((n, i) => this.blip(noteFreq(n), 1.3, 'sawtooth', 0.07, i * 0.03));
          this.noise(1.1, 0.1, 0, 5000, 'highpass');
          break;
        case 'burn':
          this.noise(1.2, 0.3, 0, 380); this.thump(70, 1.0, 0.42, 0, 30);
          this.blip(noteFreq(45), 0.8, 'sawtooth', 0.1, 0.15, noteFreq(33));
          break;
      }
    } catch { /* ignore */ }
  }
}

export const audio = new AudioEngine();
