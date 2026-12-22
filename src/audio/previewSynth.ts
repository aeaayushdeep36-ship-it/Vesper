import type { AcousticLens, StemRole } from '../types/postcard';

/**
 * Lightweight zero-dependency Web Audio preview synthesizer for the pre-upload
 * 5-act scrollytelling experience:
 * - Act 1: "Hear Light" muted-by-default 4-stem ambient micro-chord
 * - Act 3: Tap-to-audition individual stem voices (SUB, CHORD, AIR, SHIMMER)
 * - Act 4: Touch-to-Hear interactive playground mapped to pointer X/Y and Lens
 */
class PreUploadPreviewSynth {
  private ctx: AudioContext | null = null;
  private isChordPlaying = false;
  private chordStopTimer: number | null = null;
  private chordNodes: AudioNode[] = [];
  private rmsLevels: [number, number, number, number] = [0, 0, 0, 0];

  private playgroundOsc: OscillatorNode | null = null;
  private playgroundHarmOsc: OscillatorNode | null = null;
  private playgroundFilter: BiquadFilterNode | null = null;
  private playgroundGain: GainNode | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public getRmsLevels(): [number, number, number, number] {
    // Gentle exponential decay so shader Chladni ripples settle smoothly
    for (let i = 0; i < 4; i += 1) {
      const floor = this.isChordPlaying ? 0.28 + i * 0.06 : 0;
      const cur = this.rmsLevels[i] ?? 0;
      this.rmsLevels[i] = Math.max(floor, cur * 0.93);
    }
    return [
      this.rmsLevels[0],
      this.rmsLevels[1],
      this.rmsLevels[2],
      this.rmsLevels[3],
    ];
  }

  public isHearLightActive(): boolean {
    return this.isChordPlaying;
  }

  public toggleHearLight(): boolean {
    if (this.isChordPlaying) {
      this.stopHearLight();
      return false;
    }
    const ctx = this.ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    const duration = 5.2;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.22, now + 0.55);
    master.gain.exponentialRampToValueAtTime(0.14, now + duration - 1.1);
    master.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    master.connect(ctx.destination);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1450, now);
    filter.frequency.exponentialRampToValueAtTime(2400, now + 2.4);
    filter.frequency.exponentialRampToValueAtTime(980, now + duration);
    filter.Q.value = 0.7;
    filter.connect(master);

    const nodes: AudioNode[] = [master, filter];

    // Warm D-dorian / F#m9 optical chord: sub + triad + shimmer overtone
    const freqs = [73.42, 185.0, 220.0, 277.18, 329.63, 554.37];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'sine' : idx < 4 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.detune.setValueAtTime((idx - 2.5) * 4.5, now);

      const g = ctx.createGain();
      g.gain.value = idx === 0 ? 0.34 : idx < 4 ? 0.14 : 0.06;
      osc.connect(g);
      g.connect(filter);
      osc.start(now);
      osc.stop(now + duration + 0.05);
      nodes.push(osc, g);
    });

    this.chordNodes = nodes;
    this.isChordPlaying = true;
    this.rmsLevels = [0.78, 0.86, 0.62, 0.72];

    if (this.chordStopTimer !== null) {
      window.clearTimeout(this.chordStopTimer);
    }
    this.chordStopTimer = window.setTimeout(() => {
      this.isChordPlaying = false;
      this.chordNodes = [];
      this.chordStopTimer = null;
    }, duration * 1000);

    return true;
  }

  public stopHearLight(): void {
    if (this.chordStopTimer !== null) {
      window.clearTimeout(this.chordStopTimer);
      this.chordStopTimer = null;
    }
    for (const node of this.chordNodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
    this.chordNodes = [];
    this.isChordPlaying = false;
  }

  public auditionStem(role: StemRole): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.connect(ctx.destination);

    if (role === 'sub') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(61.74, now);
      osc.frequency.exponentialRampToValueAtTime(55.0, now + 1.3);
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(0.28, now + 0.12);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 1.35);
      osc.connect(master);
      osc.start(now);
      osc.stop(now + 1.4);
      this.rmsLevels[0] = 1.0;
      return;
    }

    if (role === 'chord') {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1600, now);
      filter.connect(master);
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(0.2, now + 0.15);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 1.6);
      [246.94, 293.66, 369.99, 440.0].forEach((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = f;
        osc.detune.value = (i - 1.5) * 5;
        const g = ctx.createGain();
        g.gain.value = 0.22;
        osc.connect(g);
        g.connect(filter);
        osc.start(now);
        osc.stop(now + 1.65);
      });
      this.rmsLevels[1] = 1.0;
      return;
    }

    if (role === 'air') {
      const len = Math.floor(ctx.sampleRate * 1.4);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i += 1) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.04 * white) / 1.04;
        data[i] = last * 3.2;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520, now);
      bp.frequency.exponentialRampToValueAtTime(1150, now + 1.2);
      bp.Q.value = 0.75;
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(0.11, now + 0.3);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 1.38);
      src.connect(bp);
      bp.connect(master);
      src.start(now);
      this.rmsLevels[2] = 1.0;
      return;
    }

    // SHIMMER crystalline harmonic overtone
    const shimmerFreqs = [1108.73, 1479.98, 2217.46];
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.14, now + 0.04);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 1.55);
    shimmerFreqs.forEach((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = 0.25 / (i + 1);
      osc.connect(g);
      g.connect(master);
      osc.start(now + i * 0.045);
      osc.stop(now + 1.6);
    });
    this.rmsLevels[3] = 1.0;
  }

  public startPlaygroundProbe(nx: number, ny: number, lens: AcousticLens): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.stopPlaygroundProbe();

    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.05);
    gain.connect(ctx.destination);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = lens === 'prism' ? 2.4 : lens === 'nocturne' ? 0.6 : 1.1;
    filter.connect(gain);

    const osc = ctx.createOscillator();
    osc.type = lens === 'nocturne' ? 'sine' : 'triangle';

    const harm = ctx.createOscillator();
    harm.type = 'sine';
    const harmGain = ctx.createGain();
    harmGain.gain.value = lens === 'prism' ? 0.35 : 0.16;

    osc.connect(filter);
    harm.connect(harmGain);
    harmGain.connect(filter);

    this.playgroundOsc = osc;
    this.playgroundHarmOsc = harm;
    this.playgroundFilter = filter;
    this.playgroundGain = gain;

    this.updatePlaygroundProbe(nx, ny, lens);
    osc.start(now);
    harm.start(now);
  }

  public updatePlaygroundProbe(nx: number, ny: number, lens: AcousticLens): void {
    if (!this.ctx || !this.playgroundOsc || !this.playgroundHarmOsc || !this.playgroundFilter) {
      return;
    }
    const now = this.ctx.currentTime;
    const clampedX = Math.min(1, Math.max(0, nx));
    const clampedY = Math.min(1, Math.max(0, ny));
    // Warm quantized D-major pentatonic steps for pleasant touch-to-hear phrasing
    const pentatonic = [50, 52, 54, 57, 59, 62, 64, 66, 69, 71, 74] as const;
    const noteIdx = Math.min(pentatonic.length - 1, Math.max(0, Math.floor((1 - clampedY) * pentatonic.length)));
    const baseMidi = pentatonic[noteIdx] ?? 62;
    const freq = 440 * Math.pow(2, (baseMidi - 69) / 12);
    const cutoff =
      lens === 'nocturne'
        ? 420 + clampedX * 1050
        : lens === 'prism'
          ? 980 + clampedX * 2600
          : 680 + clampedX * 1800;

    this.playgroundOsc.frequency.setTargetAtTime(freq, now, 0.03);
    this.playgroundHarmOsc.frequency.setTargetAtTime(
      freq * (lens === 'prism' ? 2.0 : 1.5),
      now,
      0.03
    );
    this.playgroundFilter.frequency.setTargetAtTime(cutoff, now, 0.04);

    this.rmsLevels[1] = 0.72;
    this.rmsLevels[3] = 0.4 + (1 - clampedY) * 0.55;
  }

  public stopPlaygroundProbe(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.playgroundGain) {
      try {
        this.playgroundGain.gain.cancelScheduledValues(now);
        this.playgroundGain.gain.setTargetAtTime(0.0001, now, 0.06);
      } catch {
        // Ignore
      }
    }
    const osc = this.playgroundOsc;
    const harm = this.playgroundHarmOsc;
    this.playgroundOsc = null;
    this.playgroundHarmOsc = null;
    this.playgroundFilter = null;
    this.playgroundGain = null;

    window.setTimeout(() => {
      try {
        osc?.stop();
        harm?.stop();
        osc?.disconnect();
        harm?.disconnect();
      } catch {
        // Ignore
      }
    }, 180);
  }

  public stopAll(): void {
    this.stopHearLight();
    this.stopPlaygroundProbe();
  }
}

export const previewSynth = new PreUploadPreviewSynth();
