import { getSharedAudioContext, unlockSharedAudioContext } from './audioContext';

/**
 * Sweet, melodious Warm Darkroom ambient theme score for Vesper's homepage.
 *
 * Harmony: Dmaj9 → Bm9 → Gmaj7 → A6sus4 (64 BPM, warm felt-piano + celesta bells)
 * - Uses the shared singleton AudioContext via its own isolated master GainNode
 *   so videoExport (which taps soundEngine's destination) never records it.
 * - Never instantiates AudioContext on module import.
 * - Suspends automatically when entering Studio so only the photo's score plays,
 *   and resumes smoothly when returning to the homepage.
 */

const MIN_GAIN = 0.0001;
const TARGET_MASTER_GAIN = 0.24;
const DUCKED_MASTER_GAIN = 0.05;
const BAR_DURATION_SEC = 3.75; // 64 BPM, 4/4 bar
const LOOKAHEAD_MS = 180;
const SCHEDULE_AHEAD_SEC = 0.45;

// Warm, luminous D Major 9 / B minor 9 progression (no sub-80 Hz rumble)
const CHORD_PROGRESSION: ReadonlyArray<{
  bassMidi: number;
  padMidis: readonly number[];
  melody: ReadonlyArray<{ beat: number; midi: number; vel: number }>;
}> = [
  {
    // Dmaj9: D3 + F#4 A4 C#5 E5
    bassMidi: 50,
    padMidis: [66, 69, 73, 76],
    melody: [
      { beat: 0.5, midi: 78, vel: 0.72 }, // F#5
      { beat: 1.5, midi: 76, vel: 0.62 }, // E5
      { beat: 2.5, midi: 73, vel: 0.68 }, // C#5
      { beat: 3.25, midi: 69, vel: 0.52 }, // A4
    ],
  },
  {
    // Bm9: B2 + D4 F#4 A4 C#5
    bassMidi: 47,
    padMidis: [62, 66, 69, 73],
    melody: [
      { beat: 0.5, midi: 74, vel: 0.74 }, // D5
      { beat: 1.75, midi: 73, vel: 0.60 }, // C#5
      { beat: 2.5, midi: 78, vel: 0.66 }, // F#5
      { beat: 3.5, midi: 76, vel: 0.50 }, // E5
    ],
  },
  {
    // Gmaj7: G2 (lifted to G3) + B3 D4 F#4 A4
    bassMidi: 55,
    padMidis: [59, 62, 66, 69],
    melody: [
      { beat: 0.25, midi: 71, vel: 0.68 }, // B4
      { beat: 1.25, midi: 74, vel: 0.72 }, // D5
      { beat: 2.25, midi: 78, vel: 0.70 }, // F#5
      { beat: 3.25, midi: 81, vel: 0.56 }, // A5
    ],
  },
  {
    // A6sus4: A2 (lifted to A3) + D4 E4 F#4 A4
    bassMidi: 57,
    padMidis: [62, 64, 66, 69],
    melody: [
      { beat: 0.5, midi: 76, vel: 0.72 }, // E5
      { beat: 1.5, midi: 74, vel: 0.64 }, // D5
      { beat: 2.5, midi: 73, vel: 0.66 }, // C#5
      { beat: 3.5, midi: 71, vel: 0.48 }, // B4
    ],
  },
];

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export interface ThemeMusicSnapshot {
  enabled: boolean;
  playing: boolean;
}

class ThemeMusicEngine {
  private boundCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private toneFilter: BiquadFilterNode | null = null;

  private enabled = false;
  private suspendedForStudio = false;
  private ducked = false;
  private playing = false;

  private schedulerTimer: number | null = null;
  private nextBarTime = 0;
  private barIndex = 0;

  private activeNodes = new Set<AudioNode>();
  private listeners = new Set<(state: ThemeMusicSnapshot) => void>();

  public getSnapshot(): ThemeMusicSnapshot {
    return { enabled: this.enabled, playing: this.playing };
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public subscribe(listener: (state: ThemeMusicSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private ensureGraph(): AudioContext | null {
    const ctx = getSharedAudioContext();
    if (!ctx) return null;
    if (this.boundCtx !== ctx || !this.masterGain || !this.toneFilter) {
      this.boundCtx = ctx;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1850;
      filter.Q.value = 0.6;

      const master = ctx.createGain();
      master.gain.value = MIN_GAIN;

      filter.connect(master);
      master.connect(ctx.destination);

      this.toneFilter = filter;
      this.masterGain = master;
    }
    return ctx;
  }

  private currentTargetGain(): number {
    if (!this.enabled || this.suspendedForStudio) return MIN_GAIN;
    return this.ducked ? DUCKED_MASTER_GAIN : TARGET_MASTER_GAIN;
  }

  private rampMasterTo(target: number, durationSec: number): void {
    if (!this.boundCtx || !this.masterGain) return;
    const now = this.boundCtx.currentTime;
    const g = this.masterGain.gain;
    const safeTarget = Math.max(MIN_GAIN, target);
    try {
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(MIN_GAIN, g.value), now);
      g.exponentialRampToValueAtTime(safeTarget, now + Math.max(0.05, durationSec));
    } catch {
      g.value = safeTarget;
    }
  }

  private trackOsc(osc: OscillatorNode, cleanupNodes: AudioNode[]): void {
    for (const n of cleanupNodes) {
      this.activeNodes.add(n);
    }
    osc.onended = () => {
      osc.onended = null;
      for (const n of cleanupNodes) {
        this.activeNodes.delete(n);
        try {
          n.disconnect();
        } catch {
          // Already disconnected
        }
      }
    };
  }

  /** Warm felt-piano / electric-piano voice for rolled chords */
  private scheduleFeltNote(
    ctx: AudioContext,
    dest: AudioNode,
    midi: number,
    startTime: number,
    durationSec: number,
    peakGain: number
  ): void {
    const freq = midiToFreq(midi);
    const oscA = ctx.createOscillator();
    oscA.type = 'triangle';
    oscA.frequency.setValueAtTime(freq, startTime);
    oscA.detune.setValueAtTime(-3.5, startTime);

    const oscB = ctx.createOscillator();
    oscB.type = 'sine';
    oscB.frequency.setValueAtTime(freq * 2, startTime);

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.value = 0.14;

    const env = ctx.createGain();
    const safePeak = Math.max(MIN_GAIN, peakGain);
    env.gain.setValueAtTime(MIN_GAIN, startTime);
    env.gain.exponentialRampToValueAtTime(safePeak, startTime + 0.08);
    env.gain.exponentialRampToValueAtTime(safePeak * 0.48, startTime + durationSec * 0.45);
    env.gain.exponentialRampToValueAtTime(MIN_GAIN, startTime + durationSec);

    oscA.connect(env);
    oscB.connect(overtoneGain);
    overtoneGain.connect(env);
    env.connect(dest);

    oscA.start(startTime);
    oscB.start(startTime);
    oscA.stop(startTime + durationSec + 0.06);
    oscB.stop(startTime + durationSec + 0.06);

    this.trackOsc(oscA, [oscA, oscB, overtoneGain, env]);
  }

  /** Delicate celesta/glass-harp bell voice for the sweet top melody */
  private scheduleBellNote(
    ctx: AudioContext,
    dest: AudioNode,
    midi: number,
    startTime: number,
    durationSec: number,
    peakGain: number
  ): void {
    const freq = midiToFreq(midi);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, startTime);

    const chime = ctx.createOscillator();
    chime.type = 'sine';
    chime.frequency.setValueAtTime(freq * 3, startTime);

    const chimeGain = ctx.createGain();
    const safeChime = Math.max(MIN_GAIN, peakGain * 0.16);
    chimeGain.gain.setValueAtTime(safeChime, startTime);
    chimeGain.gain.exponentialRampToValueAtTime(MIN_GAIN, startTime + 0.42);

    const env = ctx.createGain();
    const safePeak = Math.max(MIN_GAIN, peakGain);
    env.gain.setValueAtTime(MIN_GAIN, startTime);
    env.gain.exponentialRampToValueAtTime(safePeak, startTime + 0.025);
    env.gain.exponentialRampToValueAtTime(MIN_GAIN, startTime + durationSec);

    osc.connect(env);
    chime.connect(chimeGain);
    chimeGain.connect(env);
    env.connect(dest);

    osc.start(startTime);
    chime.start(startTime);
    osc.stop(startTime + durationSec + 0.05);
    chime.stop(startTime + Math.min(0.5, durationSec) + 0.05);

    this.trackOsc(osc, [osc, chime, chimeGain, env]);
  }

  private scheduleBar(ctx: AudioContext, dest: AudioNode, barStart: number): void {
    const chord = CHORD_PROGRESSION[this.barIndex % CHORD_PROGRESSION.length];
    if (!chord) return;
    this.barIndex = (this.barIndex + 1) % CHORD_PROGRESSION.length;

    // Gentle bass anchor (kept warm & clear above 100 Hz)
    this.scheduleFeltNote(ctx, dest, chord.bassMidi, barStart, BAR_DURATION_SEC + 0.3, 0.24);

    // Rolled felt-piano chord pad
    chord.padMidis.forEach((midi, i) => {
      const onset = barStart + i * 0.095;
      this.scheduleFeltNote(ctx, dest, midi, onset, BAR_DURATION_SEC + 0.45, 0.11);
    });

    // Sweet stepwise celesta melody on musical beats
    const beatSec = BAR_DURATION_SEC / 4;
    for (const note of chord.melody) {
      this.scheduleBellNote(
        ctx,
        dest,
        note.midi,
        barStart + note.beat * beatSec,
        beatSec * 2.1,
        0.13 * note.vel
      );
    }
  }

  private startScheduler(): void {
    if (this.schedulerTimer !== null) return;
    const ctx = this.boundCtx;
    const filter = this.toneFilter;
    if (!ctx || !filter) return;

    this.nextBarTime = Math.max(this.nextBarTime, ctx.currentTime + 0.06);
    const tick = (): void => {
      if (!this.playing || !this.boundCtx || !this.toneFilter) return;
      while (this.nextBarTime < this.boundCtx.currentTime + SCHEDULE_AHEAD_SEC) {
        this.scheduleBar(this.boundCtx, this.toneFilter, this.nextBarTime);
        this.nextBarTime += BAR_DURATION_SEC;
      }
    };

    tick();
    this.schedulerTimer = window.setInterval(tick, LOOKAHEAD_MS);
  }

  private stopScheduler(): void {
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private stopActiveNodes(): void {
    for (const node of Array.from(this.activeNodes)) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Already stopped/disconnected
      }
    }
    this.activeNodes.clear();
  }

  /** Called from the entry modal "Enter with music" click or header Sound toggle */
  public enableAndPlay(): void {
    unlockSharedAudioContext();
    const ctx = this.ensureGraph();
    this.enabled = true;
    this.suspendedForStudio = false;
    if (!ctx) {
      this.playing = false;
      this.emit();
      return;
    }
    if (!this.playing) {
      this.playing = true;
      this.nextBarTime = ctx.currentTime + 0.06;
      this.startScheduler();
    }
    this.rampMasterTo(this.currentTargetGain(), 0.9);
    this.emit();
  }

  /** Called from "Enter quietly" or header Mute toggle */
  public disable(): void {
    this.enabled = false;
    this.playing = false;
    this.stopScheduler();
    this.rampMasterTo(MIN_GAIN, 0.35);
    window.setTimeout(() => {
      if (!this.playing) {
        this.stopActiveNodes();
      }
    }, 400);
    this.emit();
  }

  public toggle(): void {
    if (this.enabled && this.playing) {
      this.disable();
    } else {
      this.enableAndPlay();
    }
  }

  /** Fades out and pauses theme music when entering Studio for a photo */
  public suspendForStudio(): void {
    if (this.suspendedForStudio && !this.playing) return;
    this.suspendedForStudio = true;
    this.playing = false;
    this.stopScheduler();
    this.rampMasterTo(MIN_GAIN, 0.3);
    window.setTimeout(() => {
      if (this.suspendedForStudio) {
        this.stopActiveNodes();
      }
    }, 350);
    this.emit();
  }

  /** Smoothly resumes default theme music when exiting Studio back to homepage */
  public resumeFromStudio(): void {
    this.suspendedForStudio = false;
    if (!this.enabled) {
      this.emit();
      return;
    }
    const ctx = this.ensureGraph();
    if (!ctx) return;
    if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
      void ctx.resume().catch(() => undefined);
    }
    this.playing = true;
    this.nextBarTime = ctx.currentTime + 0.08;
    this.startScheduler();
    this.rampMasterTo(this.currentTargetGain(), 0.85);
    this.emit();
  }

  /** Gently ducks theme music during Act 1 "Hear Light" or Act 3/4 previews */
  public setDucked(ducked: boolean): void {
    if (this.ducked === ducked) return;
    this.ducked = ducked;
    if (this.playing) {
      this.rampMasterTo(this.currentTargetGain(), ducked ? 0.25 : 0.65);
    }
  }
}

export const themeMusic = new ThemeMusicEngine();
