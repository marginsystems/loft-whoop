/**
 * Hybrid ElevenLabs SFX + Gentle Pleasant Wing-Buzz WebAudio Engine for BUZZ OUT.
 * Preloads all 10 bespoke ElevenLabs MP3s from ./audio/ during boot for zero-latency playback!
 */

import { REMIX } from '../remix.config.ts';

const AUDIO_MANIFEST = {
  lizard_hiss: './audio/lizard_hiss.mp3',
  lizard_crawl: './audio/lizard_crawl.mp3',
  tongue_whip: './audio/tongue_whip.mp3',
  lizard_chomp: './audio/lizard_chomp.mp3',
  fly_dash: './audio/fly_dash.mp3',
  snack_eat: './audio/snack_eat.mp3',
  close_call: './audio/close_call.mp3',
  window_unlock: './audio/window_unlock.mp3',
  escape_win: './audio/escape_win.mp3',
  ambience_loft: './audio/ambience_loft.mp3',
} as const;

type SfxKey = keyof typeof AUDIO_MANIFEST;

export class FlyAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private wingOsc1: OscillatorNode | null = null;
  private wingOsc2: OscillatorNode | null = null;
  private wingGain: GainNode | null = null;
  private wingFilter: BiquadFilterNode | null = null;
  private ambienceSource: AudioBufferSourceNode | null = null;
  private ambienceGain: GainNode | null = null;

  private readonly rawBuffers = new Map<SfxKey, ArrayBuffer>();
  private readonly decodedBuffers = new Map<SfxKey, AudioBuffer>();
  private preloadPromise: Promise<void> | null = null;
  private decoding = false;
  private disposed = false;
  private muted = false;
  private active = false;

  /** Pre-fetch all 10 ElevenLabs MP3 files in parallel without blocking boot. */
  preload(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.preloadPromise) return this.preloadPromise;
    const entries = Object.entries(AUDIO_MANIFEST) as Array<[SfxKey, string]>;
    this.preloadPromise = Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (!this.disposed && !this.decodedBuffers.has(key)) {
              this.rawBuffers.set(key, buf);
            }
          }
        } catch {
          // Graceful fallback if offline
        }
      }),
    ).then(() => {});
    return this.preloadPromise;
  }

  init(): void {
    if (this.disposed || this.ctx) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    comp.connect(this.ctx.destination);

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : REMIX.sound.master;
    this.masterGain.connect(comp);

    // Gentle warm low-volume wing hum (filtered triangle + soft sine — pleasant, never harsh!)
    this.wingFilter = this.ctx.createBiquadFilter();
    this.wingFilter.type = 'bandpass';
    this.wingFilter.frequency.value = 280;
    this.wingFilter.Q.value = 1.6;

    this.wingGain = this.ctx.createGain();
    this.wingGain.gain.value = 0.0;
    this.wingFilter.connect(this.wingGain);
    this.wingGain.connect(this.masterGain);

    this.wingOsc1 = this.ctx.createOscillator();
    this.wingOsc1.type = 'triangle';
    this.wingOsc1.frequency.value = 185;
    this.wingOsc1.connect(this.wingFilter);
    this.wingOsc1.start();

    this.wingOsc2 = this.ctx.createOscillator();
    this.wingOsc2.type = 'sine';
    this.wingOsc2.frequency.value = 370;
    this.wingOsc2.connect(this.wingFilter);
    this.wingOsc2.start();

    // Decode pre-fetched ElevenLabs MP3 buffers asynchronously
    void this.decodeAll();
  }

  private async decodeAll(): Promise<void> {
    if (this.decoding) return;
    const ctx = this.ctx;
    if (!ctx) return;
    this.decoding = true;
    try {
      if (this.preloadPromise) {
        await this.preloadPromise;
      } else if (this.rawBuffers.size === 0 && this.decodedBuffers.size === 0) {
        await this.preload();
      }
      if (this.ctx !== ctx || this.disposed) return;

      const entries = [...this.rawBuffers.entries()];
      await Promise.all(
        entries.map(async ([key, ab]) => {
          if (this.ctx !== ctx || this.disposed) return;
          if (this.decodedBuffers.has(key)) {
            this.rawBuffers.delete(key);
            return;
          }
          try {
            const decoded = await ctx.decodeAudioData(ab.slice(0));
            if (this.ctx !== ctx || this.disposed) return;
            this.decodedBuffers.set(key, decoded);
            if (key === 'ambience_loft' && this.active && !this.ambienceSource) {
              this.startAmbienceLoop();
            }
          } catch {
            // Ignore decode failure
          } finally {
            this.rawBuffers.delete(key);
          }
        }),
      );
    } finally {
      this.decoding = false;
    }
  }

  private startAmbienceLoop(): void {
    if (!this.ctx || !this.masterGain || this.ambienceSource) return;
    const buf = this.decodedBuffers.get('ambience_loft');
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = this.ctx.createGain();
    g.gain.value = REMIX.sound.ambience;
    src.connect(g);
    g.connect(this.masterGain);
    src.start();
    this.ambienceSource = src;
    this.ambienceGain = g;
  }

  resume(): void {
    if (this.disposed) return;
    if (!this.ctx) this.init();
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  suspend(): void {
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  resumeIfActive(): void {
    if (this.disposed || !this.active) return;
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active) {
      this.resume();
      this.startAmbienceLoop();
    }
    if (this.wingGain && this.ctx && !active) {
      this.wingGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
    }
    if (this.ambienceGain && this.ctx) {
      this.ambienceGain.gain.setTargetAtTime(active ? REMIX.sound.ambience : 0.08, this.ctx.currentTime, 0.25);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : REMIX.sound.master, this.ctx.currentTime, 0.04);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  updateWingBuzz(speed: number, dashing: boolean, caught: boolean): void {
    if (!this.ctx || !this.wingOsc1 || !this.wingOsc2 || !this.wingGain || !this.wingFilter || !this.active) return;
    const now = this.ctx.currentTime;
    if (caught) {
      this.wingGain.gain.setTargetAtTime(0.0, now, 0.04);
      return;
    }
    const baseFreq = dashing ? 275 : 165 + Math.min(85, speed * 16);
    this.wingOsc1.frequency.setTargetAtTime(baseFreq, now, 0.05);
    this.wingOsc2.frequency.setTargetAtTime(baseFreq * 2.02, now, 0.05);
    this.wingFilter.frequency.setTargetAtTime(dashing ? 560 : 280 + speed * 38, now, 0.05);
    // Keep soft & unobtrusive (max ~0.042 normal, 0.085 dash) so it feels cute and alive, never grating!
    const targetGain = dashing ? 0.075 : 0.022 + Math.min(0.024, speed * 0.006);
    this.wingGain.gain.setTargetAtTime(targetGain, now, 0.06);
  }

  private playBuffer(key: SfxKey, volume = 0.75, rate = 1.0, pan = 0): boolean {
    if (!this.ctx || !this.masterGain || this.muted) return false;
    const buf = this.decodedBuffers.get(key);
    if (!buf) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;

    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, pan));
      src.connect(gain);
      gain.connect(panner);
      panner.connect(this.masterGain);
    } else {
      src.connect(gain);
      gain.connect(this.masterGain);
    }
    src.start();
    return true;
  }

  playSnackEat(combo: number): void {
    const pitch = Math.min(1.32, 0.96 + combo * 0.05);
    this.playBuffer('snack_eat', 0.82, pitch);
  }

  playDash(): void {
    this.playBuffer('fly_dash', 0.65, 0.96 + Math.random() * 0.1);
  }

  playLizardHiss(pan = 0, dist = 2.0): void {
    const atten = Math.max(0.32, Math.min(1.0, 1.15 - dist * 0.14));
    this.playBuffer('lizard_hiss', 0.90 * atten, 0.95 + Math.random() * 0.1, pan);
  }

  playLizardStep(pan = 0, dist = 3.0): void {
    const atten = Math.max(0.14, Math.min(0.75, 0.9 - dist * 0.12));
    this.playBuffer('lizard_crawl', 0.55 * atten, 0.92 + Math.random() * 0.18, pan);
  }

  playTongueSnap(pan = 0, dist = 2.0): void {
    const atten = Math.max(0.42, Math.min(1.0, 1.15 - dist * 0.12));
    this.playBuffer('tongue_whip', 0.95 * atten, 0.98 + Math.random() * 0.08, pan);
  }

  playCloseCall(): void {
    this.playBuffer('close_call', 0.85, 1.0);
  }

  playCaught(): void {
    this.playBuffer('lizard_chomp', 0.98, 1.0);
  }

  playWindowUnlock(): void {
    this.playBuffer('window_unlock', 0.92, 1.0);
  }

  playEscapeWin(): void {
    this.playBuffer('escape_win', 0.95, 1.0);
  }

  playSoftBump(speed: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(65, now + 0.06);
    const amp = Math.min(0.18, speed * 0.05);
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.preloadPromise = null;
    try {
      this.wingOsc1?.stop();
    } catch {
      // Already stopped
    }
    try {
      this.wingOsc2?.stop();
    } catch {
      // Already stopped
    }
    try {
      this.ambienceSource?.stop();
    } catch {
      // Already stopped
    }
    this.wingOsc1?.disconnect();
    this.wingOsc2?.disconnect();
    this.wingFilter?.disconnect();
    this.wingGain?.disconnect();
    this.ambienceSource?.disconnect();
    this.ambienceGain?.disconnect();
    this.masterGain?.disconnect();
    this.wingOsc1 = null;
    this.wingOsc2 = null;
    this.wingFilter = null;
    this.wingGain = null;
    this.ambienceSource = null;
    this.ambienceGain = null;
    this.masterGain = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
    this.rawBuffers.clear();
    this.decodedBuffers.clear();
  }
}
