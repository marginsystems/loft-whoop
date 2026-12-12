import type { SurfaceKind } from '../types.ts';

/**
 * 100% Procedural MIT WebAudio 65mm Brushless Tiny-Whoop Synthesizer.
 * - 4 individual brushless motor oscillators + harmonic prop-blade buzz driven by live [FL,FR,RL,RR] RPM
 * - Vertical descent prop-wash flutter rumble
 * - High-speed aerodynamic wind rush
 * - Crisp plastic duct-guard collision "tock!" colored by surface material
 * - Authentic Tiny-Whoop ESC startup chime ("do-re-mi... beep-BEEP!") + gate & trick synth chimes
 */
export class WhoopAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private motorOscs: OscillatorNode[] = [];
  private motorHarmOscs: OscillatorNode[] = [];
  private motorGains: GainNode[] = [];
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private propwashGain: GainNode | null = null;
  private propwashLfo: OscillatorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private armed = false;
  private lastBumpTime = 0;

  init(): void {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.42;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Generate 2-second white noise buffer for wind rush, propwash, and bump clicks
    const bufLen = ctx.sampleRate * 2;
    const nBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = nBuf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = nBuf;

    // 4-Motor Brushless Tiny-Whoop High-KV Buzz Bus (slightly detuned per motor so pitch/roll/yaw sings!)
    const motorBusFilter = ctx.createBiquadFilter();
    motorBusFilter.type = 'bandpass';
    motorBusFilter.frequency.value = 820;
    motorBusFilter.Q.value = 0.85;

    const motorLowPass = ctx.createBiquadFilter();
    motorLowPass.type = 'lowpass';
    motorLowPass.frequency.value = 2800;

    motorBusFilter.connect(motorLowPass);
    motorLowPass.connect(master);

    const detunes = [-14, +11, -7, +17];
    for (let i = 0; i < 4; i++) {
      const g = ctx.createGain();
      g.gain.value = 0.0;

      // Primary 2-blade prop fundamental (sawtooth -> authentic micro-whoop whine!)
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 260 + i * 7;
      osc.detune.value = detunes[i];

      // Secondary tri-blade / stator harmonic
      const harm = ctx.createOscillator();
      harm.type = 'triangle';
      harm.frequency.value = 520 + i * 13;
      harm.detune.value = -detunes[i] * 1.4;

      const harmGain = ctx.createGain();
      harmGain.gain.value = 0.35;

      osc.connect(g);
      harm.connect(harmGain);
      harmGain.connect(g);
      g.connect(motorBusFilter);

      osc.start();
      harm.start();

      this.motorOscs.push(osc);
      this.motorHarmOscs.push(harm);
      this.motorGains.push(g);
    }

    // High-speed aerodynamic wind rush
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = nBuf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 650;
    windFilter.Q.value = 1.1;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.0;
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    // Prop-wash turbulent flutter on vertical descents
    const pwSrc = ctx.createBufferSource();
    pwSrc.buffer = nBuf;
    pwSrc.loop = true;
    const pwFilter = ctx.createBiquadFilter();
    pwFilter.type = 'lowpass';
    pwFilter.frequency.value = 260;
    const pwGain = ctx.createGain();
    pwGain.gain.value = 0.0;
    const pwLfo = ctx.createOscillator();
    pwLfo.type = 'sine';
    pwLfo.frequency.value = 24;
    const pwLfoDepth = ctx.createGain();
    pwLfoDepth.gain.value = 0.06;
    pwLfo.connect(pwLfoDepth);
    pwLfoDepth.connect(pwGain.gain);
    pwSrc.connect(pwFilter);
    pwFilter.connect(pwGain);
    pwGain.connect(master);
    pwSrc.start();
    pwLfo.start();
    this.propwashGain = pwGain;
    this.propwashLfo = pwLfo;
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.03);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setArmed(armed: boolean): void {
    this.armed = armed;
    if (!armed && this.ctx) {
      const t = this.ctx.currentTime;
      for (const g of this.motorGains) {
        g.gain.setTargetAtTime(0, t, 0.05);
      }
      this.windGain?.gain.setTargetAtTime(0, t, 0.05);
      this.propwashGain?.gain.setTargetAtTime(0, t, 0.05);
    }
  }

  /** Authentic BLHeli / Betaflight Tiny-Whoop ESC startup chime (do-re-mi... beep-BEEP!) */
  playArmChime(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    this.resume();
    const ctx = this.ctx;
    const now = ctx.currentTime + 0.02;
    const notes = [
      { f: 1175, t: 0.0, d: 0.065 },
      { f: 1397, t: 0.075, d: 0.065 },
      { f: 1760, t: 0.15, d: 0.085 },
      { f: 1480, t: 0.28, d: 0.07 },
      { f: 2093, t: 0.37, d: 0.13 },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(n.f, now + n.t);
      g.gain.setValueAtTime(0.001, now + n.t);
      g.gain.exponentialRampToValueAtTime(0.11, now + n.t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.d);
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = n.f * 1.1;
      filt.Q.value = 2.0;
      osc.connect(filt);
      filt.connect(g);
      g.connect(this.masterGain);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.02);
    }
  }

  /** Crisp ascending harmonic gate-pass synth chime */
  playGatePass(isFinishLap = false, aheadOfGhost = true): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const freqs = isFinishLap
      ? [659.25, 880, 1174.66, 1567.98]
      : aheadOfGhost
        ? [784, 1174.66]
        : [659.25, 880];

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const st = now + idx * 0.055;
      osc.frequency.setValueAtTime(f, st);
      g.gain.setValueAtTime(0.001, st);
      g.gain.exponentialRampToValueAtTime(isFinishLap ? 0.22 : 0.16, st + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, st + (isFinishLap ? 0.26 : 0.16));
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(st);
      osc.stop(st + 0.30);
    });
  }

  /** Snappy freestyle trick / combo bank chime */
  playTrickChime(multiplier: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const base = 523.25 * Math.pow(1.09, Math.min(8, multiplier));
    [base, base * 1.25, base * 1.5].forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      const st = now + idx * 0.04;
      osc.frequency.setValueAtTime(f, st);
      g.gain.setValueAtTime(0.001, st);
      g.gain.exponentialRampToValueAtTime(0.14, st + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.15);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(st);
      osc.stop(st + 0.18);
    });
  }

  /** Tactile plastic 65mm duct-guard bump "tock!" colored by impacted loft material */
  playBump(speed: number, kind: SurfaceKind): void {
    if (!this.ctx || !this.masterGain || this.muted || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBumpTime < 0.07) return;
    this.lastBumpTime = now;

    const ctx = this.ctx;
    const strength = Math.min(1, Math.max(0.12, speed / 4.2));

    // Resonant plastic guard "tock"
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const pitchMap: Record<SurfaceKind, number> = {
      wood: 340,
      plaster: 270,
      ceramic: 920,
      metal: 1180,
      fabric: 190,
      plant: 240,
      glass: 1420,
      plastic: 480,
    };
    const f0 = pitchMap[kind] ?? 380;
    osc.type = kind === 'metal' || kind === 'glass' || kind === 'ceramic' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(f0 * 1.35, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.62, now + 0.055);
    g.gain.setValueAtTime(0.28 * strength, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.08);

    // Crisp transient click
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = kind === 'fabric' ? 600 : 1850;
    filt.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.24 * strength, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    src.connect(filt);
    filt.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.045);
  }

  /** Continuously modulate all 4 motors, wind rush, and prop-wash rumble every frame */
  update(motors: [number, number, number, number], speed: number, propwash: number): void {
    if (!this.ctx || !this.armed) return;
    const t = this.ctx.currentTime;

    for (let i = 0; i < 4; i++) {
      const m = Math.max(0.05, Math.min(1, motors[i]));
      // Real 65mm 19500KV tiny-whoop fundamental ~220 Hz idle -> ~920 Hz full punch!
      const freq = 210 + m * 710 + i * 6;
      this.motorOscs[i].frequency.setTargetAtTime(freq, t, 0.018);
      this.motorHarmOscs[i].frequency.setTargetAtTime(freq * 2.02, t, 0.018);
      this.motorGains[i].gain.setTargetAtTime(0.025 + m * 0.062, t, 0.02);
    }

    if (this.windGain && this.windFilter) {
      const spdNorm = Math.min(1, Math.max(0, (speed - 1.2) / 9.5));
      this.windGain.gain.setTargetAtTime(spdNorm * spdNorm * 0.14, t, 0.04);
      this.windFilter.frequency.setTargetAtTime(420 + spdNorm * 1350, t, 0.04);
    }

    if (this.propwashGain && this.propwashLfo) {
      this.propwashGain.gain.setTargetAtTime(propwash * 0.22, t, 0.03);
      this.propwashLfo.frequency.setTargetAtTime(18 + propwash * 20, t, 0.05);
    }
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
