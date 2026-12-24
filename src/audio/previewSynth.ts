import type { AcousticLens, StemRole } from '../types/postcard';
import { getSharedAudioContext } from './audioContext';

interface ActiveVoice {
  nodes: AudioNode[];
  timer: number | null;
}

/**
 * Lightweight zero-dependency Web Audio preview synthesizer for the pre-upload
 * 5-act scrollytelling experience:
 * - Act 1: "Hear Light" muted-by-default 4-stem ambient micro-chord
 * - Act 3: Tap-to-audition individual stem voices (SUB, CHORD, AIR, SHIMMER)
 * - Act 4: Touch-to-Hear interactive playground mapped to pointer X/Y and Lens
 *
 * Uses the shared AudioContext with an isolated master GainNode so videoExport
 * (which taps soundEngine's own destination) never records preview audio.
 */
class PreUploadPreviewSynth {
  private masterGain: GainNode | null = null;
  private boundCtx: AudioContext | null = null;
  private isChordPlaying = false;
  private chordStopTimer: number | null = null;
  private chordNodes: AudioNode[] = [];
  private activeVoices = new Set<ActiveVoice>();
  private hearLightListeners = new Set<(playing: boolean) => void>();
  private playToken = 0;
  private rmsLevels: [number, number, number, number] = [0, 0, 0, 0];

  private playgroundOsc: OscillatorNode | null = null;
  private playgroundHarmOsc: OscillatorNode | null = null;
  private playgroundFilter: BiquadFilterNode | null = null;
  private playgroundGain: GainNode | null = null;
  private playgroundStopTimer: number | null = null;

  private getContext(): AudioContext | null {
    const ctx = getSharedAudioContext();
    if (!ctx) return null;
    if (this.boundCtx !== ctx || !this.masterGain) {
      this.boundCtx = ctx;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 1;
      this.masterGain.connect(ctx.destination);
    }
    return ctx;
  }

  private async ensureContextReady(token: number): Promise<AudioContext | null> {
    const ctx = this.getContext();
    if (!ctx) return null;
    if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
      try {
        await Promise.race([
          ctx.resume(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 400)),
        ]);
      } catch {
        return null;
      }
    }
    if (token !== this.playToken) return null;
    if (ctx.state !== 'running') return null;
    return ctx;
  }

  private emitHearLightState(playing: boolean): void {
    for (const listener of this.hearLightListeners) {
      listener(playing);
    }
  }

  public subscribeHearLightState(
    listener: (playing: boolean) => void
  ): () => void {
    this.hearLightListeners.add(listener);
    listener(this.isChordPlaying);
    return () => {
      this.hearLightListeners.delete(listener);
    };
  }

  public getRmsLevels(): [number, number, number, number] {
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

  private clearVoice(voice: ActiveVoice, stopOscs: boolean): void {
    if (voice.timer !== null) {
      window.clearTimeout(voice.timer);
      voice.timer = null;
    }
    for (const node of voice.nodes) {
      try {
        if (stopOscs && 'stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Already stopped/disconnected
      }
    }
    voice.nodes = [];
    this.activeVoices.delete(voice);
  }

  private clearChordNodes(stopOscs: boolean): void {
    if (this.chordStopTimer !== null) {
      window.clearTimeout(this.chordStopTimer);
      this.chordStopTimer = null;
    }
    for (const node of this.chordNodes) {
      try {
        if (stopOscs && 'stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
    this.chordNodes = [];
  }

  public toggleHearLight(): boolean {
    if (this.isChordPlaying) {
      this.stopHearLight();
      return false;
    }
    const token = ++this.playToken;
    void this.startHearLightAsync(token);
    return true;
  }

  private async startHearLightAsync(token: number): Promise<void> {
    const ctx = await this.ensureContextReady(token);
    if (!ctx || !this.masterGain || token !== this.playToken) {
      if (this.isChordPlaying) {
        this.isChordPlaying = false;
        this.emitHearLightState(false);
      }
      return;
    }

    this.clearChordNodes(true);
    const now = ctx.currentTime + 0.02;
    const duration = 5.2;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.22, now + 0.55);
    master.gain.exponentialRampToValueAtTime(0.14, now + duration - 1.1);
    master.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    master.connect(this.masterGain);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1450, now);
    filter.frequency.exponentialRampToValueAtTime(2400, now + 2.4);
    filter.frequency.exponentialRampToValueAtTime(980, now + duration);
    filter.Q.value = 0.7;
    filter.connect(master);

    const nodes: AudioNode[] = [master, filter];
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
    this.emitHearLightState(true);

    this.chordStopTimer = window.setTimeout(() => {
      if (!this.isChordPlaying || token !== this.playToken) return;
      this.clearChordNodes(false);
      this.isChordPlaying = false;
      this.emitHearLightState(false);
    }, duration * 1000 + 80);
  }

  public stopHearLight(): void {
    const wasPlaying = this.isChordPlaying;
    this.playToken += 1;
    this.clearChordNodes(true);
    this.isChordPlaying = false;
    if (wasPlaying) {
      this.emitHearLightState(false);
    }
  }

  public auditionStem(role: StemRole): void {
    const token = this.playToken;
    void this.auditionStemAsync(role, token);
  }

  private async auditionStemAsync(role: StemRole, token: number): Promise<void> {
    const ctx = await this.ensureContextReady(token);
    if (!ctx || !this.masterGain || token !== this.playToken) return;

    const now = ctx.currentTime + 0.015;
    const master = ctx.createGain();
    master.connect(this.masterGain);
    const voice: ActiveVoice = { nodes: [master], timer: null };
    this.activeVoices.add(voice);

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
      voice.nodes.push(osc);
      osc.onended = () => {
        osc.onended = null;
        this.clearVoice(voice, false);
      };
      voice.timer = window.setTimeout(() => this.clearVoice(voice, false), 1550);
      this.rmsLevels[0] = 1.0;
      return;
    }

    if (role === 'chord') {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1600, now);
      filter.connect(master);
      voice.nodes.push(filter);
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
        voice.nodes.push(osc, g);
      });
      voice.timer = window.setTimeout(() => this.clearVoice(voice, false), 1800);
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
      voice.nodes.push(src, bp);
      src.onended = () => {
        src.onended = null;
        this.clearVoice(voice, false);
      };
      voice.timer = window.setTimeout(() => this.clearVoice(voice, false), 1550);
      this.rmsLevels[2] = 1.0;
      return;
    }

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
      voice.nodes.push(osc, g);
    });
    voice.timer = window.setTimeout(() => this.clearVoice(voice, false), 1750);
    this.rmsLevels[3] = 1.0;
  }

  public startPlaygroundProbe(nx: number, ny: number, lens: AcousticLens): void {
    const token = this.playToken;
    void this.startPlaygroundProbeAsync(nx, ny, lens, token);
  }

  private async startPlaygroundProbeAsync(
    nx: number,
    ny: number,
    lens: AcousticLens,
    token: number
  ): Promise<void> {
    const ctx = await this.ensureContextReady(token);
    if (!ctx || !this.masterGain || token !== this.playToken) return;
    this.stopPlaygroundProbe();

    const now = ctx.currentTime + 0.01;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.05);
    gain.connect(this.masterGain);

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
    const ctx = this.boundCtx;
    if (!ctx || !this.playgroundOsc || !this.playgroundHarmOsc || !this.playgroundFilter) {
      return;
    }
    const now = ctx.currentTime;
    const clampedX = Math.min(1, Math.max(0, nx));
    const clampedY = Math.min(1, Math.max(0, ny));
    const pentatonic = [50, 52, 54, 57, 59, 62, 64, 66, 69, 71, 74] as const;
    const noteIdx = Math.min(
      pentatonic.length - 1,
      Math.max(0, Math.floor((1 - clampedY) * pentatonic.length))
    );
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
    if (this.playgroundStopTimer !== null) {
      window.clearTimeout(this.playgroundStopTimer);
      this.playgroundStopTimer = null;
    }
    const ctx = this.boundCtx;
    const osc = this.playgroundOsc;
    const harm = this.playgroundHarmOsc;
    const filter = this.playgroundFilter;
    const gain = this.playgroundGain;
    this.playgroundOsc = null;
    this.playgroundHarmOsc = null;
    this.playgroundFilter = null;
    this.playgroundGain = null;

    if (!osc && !harm && !gain) return;
    if (ctx && gain) {
      const now = ctx.currentTime;
      try {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setTargetAtTime(0.0001, now, 0.05);
      } catch {
        // Ignore
      }
    }

    this.playgroundStopTimer = window.setTimeout(() => {
      this.playgroundStopTimer = null;
      try {
        osc?.stop();
        harm?.stop();
      } catch {
        // Ignore already stopped
      }
      try {
        osc?.disconnect();
        harm?.disconnect();
        filter?.disconnect();
        gain?.disconnect();
      } catch {
        // Ignore
      }
    }, 180);
  }

  public stopAll(): void {
    this.stopHearLight();
    this.stopPlaygroundProbe();
    for (const voice of Array.from(this.activeVoices)) {
      this.clearVoice(voice, true);
    }
  }
}

export const previewSynth = new PreUploadPreviewSynth();
