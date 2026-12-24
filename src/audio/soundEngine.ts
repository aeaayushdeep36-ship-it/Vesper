import type {
  AcousticLens,
  AcousticRecipe,
  MusicalMode,
  PixelProbeSample,
  SpatialSlice,
  StemRole,
  SwatchRecord,
} from '../types/postcard';
import {
  getChordFrequencies,
  getScaleFrequencies,
  midiToFreq,
} from './scales';
import { createReverbIR } from './reverbIR';

export const SPATIAL_LOOP_DURATION_SEC = 10;

export type StemVolumes = Record<StemRole, number>;

interface ProbeVoice {
  carrier: OscillatorNode;
  modOsc: OscillatorNode;
  modGain: GainNode;
  panner: StereoPannerNode | null;
  envGain: GainNode;
}

function configureIosAudioSession(): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as Navigator & {
    audioSession?: { type?: string };
  };
  if (nav.audioSession && typeof nav.audioSession === 'object') {
    try {
      nav.audioSession.type = 'playback';
    } catch {
      // Ignore on unsupported browsers
    }
  }
}

export interface SoundEngineOptions {
  createContext?: () => AudioContext;
  windowTarget?: EventTarget;
  documentTarget?: Pick<
    Document,
    'addEventListener' | 'removeEventListener' | 'visibilityState'
  >;
}

const STEM_ROLES: readonly StemRole[] = ['sub', 'chord', 'air', 'shimmer'];
const CHORD_DETUNE_CENTS: readonly [number, number, number, number] = [
  -4.5, -1.5, 1.8, 4.8,
];

// Strictly diatonic 4-bar harmonic progressions per mode (zero clashes, smooth voice leading)
const MODE_PROGRESSIONS: Record<
  MusicalMode,
  readonly [
    readonly [number, number, number, number],
    readonly [number, number, number, number],
    readonly [number, number, number, number],
    readonly [number, number, number, number],
  ]
> = {
  lydian: [
    [0, 4, 11, 14], // Imaj9
    [-3, 0, 7, 11], // VIm9
    [-5, 2, 7, 11], // Vadd9 open glow
    [2, 4, 9, 14],  // II9sus lift
  ],
  sus2: [
    [0, 2, 7, 14],  // Isus2
    [-3, 2, 7, 12], // VIsus
    [-7, 0, 5, 12], // IV open fifth
    [-5, 2, 7, 14], // Vsus
  ],
  dorian: [
    [0, 3, 7, 10],  // Im7
    [-7, 0, 5, 9],  // IV9 warm lift
    [-2, 2, 5, 10], // bVIImaj7
    [-5, 2, 7, 10], // Vm7
  ],
  minor9: [
    [0, 3, 7, 14],  // Im9
    [-4, 0, 7, 12], // bVImaj7
    [-7, 0, 3, 10], // IVm9
    [-2, 2, 7, 10], // bVII6/9
  ],
};

const MODE_BASS_OFFSETS: Record<MusicalMode, readonly [number, number, number, number]> = {
  lydian: [0, -3, -5, 2],
  sus2: [0, -3, -7, -5],
  dorian: [0, -7, -2, -5],
  minor9: [0, -4, -7, -2],
};

const MIN_GAIN = 0.0001;
const MASTER_TARGET_GAIN = 0.85;
const SUB_LOWPASS_HZ = 150;
const SUB_TRIANGLE_MIX = 0.04;
const CHORD_FILTER_Q = 0.55;
const CHORD_VOICE_BUS_GAIN = 0.11;
const SUB_BUS_SCALE = 0.18;
const CHORD_BUS_SCALE = 0.42;
const AIR_BUS_SCALE = 0.045;
const SHIMMER_BUS_SCALE = 0.95;
const AIR_NOISE_DURATION_SEC = 4;
const AIR_NOISE_SEED_LEFT = 0x56455341;
const AIR_NOISE_SEED_RIGHT = 0x56455342;
const SHIMMER_DELAY_LEFT_SEC = 0.375;
const SHIMMER_DELAY_RIGHT_SEC = 0.5;
const SHIMMER_MAX_FEEDBACK = 0.38;
const SHIMMER_ATTACK_SEC = 0.016;
const SHIMMER_DECAY_SEC = 1.85;
const SHIMMER_TICK_MS = 120;
const HIDE_SUSPEND_DELAY_MS = 320;
const ANALYSER_FFT_SIZE = 256;

const FELT_STRUM_OFFSETS_SEC: readonly [number, number, number, number] = [
  0,
  0.042,
  0.084,
  0.126,
];
const MELODY_PHRASE_VELOCITIES: readonly number[] = [
  1.0, 0, 0.82, 0.68, 0, 0.9, 0.74, 0,
];

const DEFAULT_STEM_GAINS: StemVolumes = {
  sub: 0.85,
  chord: 0.75,
  air: 0.65,
  shimmer: 0.55,
};

const DEFAULT_NEUTRAL_RECIPE: AcousticRecipe = {
  mode: 'dorian',
  rootMidi: 50,
  warmth: -0.2,
  brightness: 0.45,
  contrast: 0.4,
  texture: 0.3,
  filterCutoffHz: 1140,
  reverbWet: 0.55,
  swatches: [
    { role: 'sub', hex: '#141820', label: 'Deep Slate', gain: 0.85, muted: false },
    { role: 'chord', hex: '#2D3A4A', label: 'Dusk Blue', gain: 0.75, muted: false },
    { role: 'air', hex: '#5D7082', label: 'Mist Grey', gain: 0.65, muted: false },
    { role: 'shimmer', hex: '#B99F7D', label: 'Warm Silver', gain: 0.55, muted: false },
  ],
};

interface ActiveVoice {
  oscs: OscillatorNode[];
  gains: GainNode[];
  panner: StereoPannerNode | null;
}

interface GraphNodes {
  subSineOsc: OscillatorNode;
  subTriOsc: OscillatorNode;
  subTriMixGain: GainNode;
  subFilter: BiquadFilterNode;
  subGain: GainNode;

  chordOscs: readonly [
    OscillatorNode,
    OscillatorNode,
    OscillatorNode,
    OscillatorNode,
  ];
  chordSumGain: GainNode;
  chordFilter: BiquadFilterNode;
  chordGain: GainNode;

  airNoiseSource: AudioBufferSourceNode;
  airLowFilter: BiquadFilterNode;
  airHighFilter: BiquadFilterNode;
  airLowGain: GainNode;
  airHighGain: GainNode;
  airPanLfo: OscillatorNode;
  airPanDepthGain: GainNode;
  airPanner: StereoPannerNode;
  airGain: GainNode;

  shimmerInputGain: GainNode;
  shimmerDelayL: DelayNode;
  shimmerDelayR: DelayNode;
  shimmerFbLtoR: GainNode;
  shimmerFbRtoL: GainNode;
  shimmerMerger: ChannelMergerNode | null;
  shimmerReturnFilter: BiquadFilterNode;
  shimmerDelayReturnGain: GainNode;
  shimmerGain: GainNode;

  dryGain: GainNode;
  reverbSendGain: GainNode;
  convolver: ConvolverNode;
  reverbWetGain: GainNode;
  compressor: DynamicsCompressorNode;
  masterGain: GainNode;
  analyser: AnalyserNode;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Lifts low chord roots into the sweet felt-piano mid register (A3–G#4)
 * so chord voicings never collide with sub-bass into low-mid mud.
 */
function getLiftedChordRootMidi(rootMidi: number): number {
  let lifted = Number.isFinite(rootMidi) ? rootMidi : 60;
  while (lifted < 57) {
    lifted += 12;
  }
  while (lifted > 69) {
    lifted -= 12;
  }
  return lifted;
}

/**
 * Places bass notes in a warm, audible musical register (D2–E3, ~73–165 Hz)
 * so laptop speakers and headphones hear warm tonal bass instead of 55 Hz rumble.
 */
function getWarmBassMidi(rootMidi: number, bassOffset = 0): number {
  const liftedRoot = getLiftedChordRootMidi(rootMidi);
  let bass = liftedRoot - 12 + bassOffset;
  while (bass < 38) {
    bass += 12;
  }
  while (bass > 52) {
    bass -= 12;
  }
  return bass;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generatePinkBrownNoiseChannel(
  length: number,
  seed: number
): Float32Array {
  const out = new Float32Array(length);
  const rand = createMulberry32(seed);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  let brown = 0;

  for (let i = 0; i < length; i++) {
    const white = rand() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;

    brown = clamp((brown + white * 0.025) * 0.995, -1, 1);
    out[i] = pink * 0.65 + brown * 0.35;
  }

  // Crossfade loop seam so 4s repetition is click-free
  const fadeSamples = Math.min(2048, Math.floor(length / 8));
  for (let i = 0; i < fadeSamples; i++) {
    const alpha = i / fadeSamples;
    const tailIdx = length - fadeSamples + i;
    const head = out[i] ?? 0;
    const tail = out[tailIdx] ?? 0;
    out[i] = head * alpha + tail * (1 - alpha);
    out[tailIdx] = tail * alpha + head * (1 - alpha);
  }

  let peak = 0;
  for (let i = 0; i < length; i++) {
    const abs = Math.abs(out[i] ?? 0);
    if (abs > peak) peak = abs;
  }

  if (peak > 0 && Number.isFinite(peak)) {
    const scale = 0.45 / peak;
    for (let i = 0; i < length; i++) {
      out[i] = (out[i] ?? 0) * scale;
    }
  }

  return out;
}

function createStereoNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.max(1, Math.round(ctx.sampleRate * AIR_NOISE_DURATION_SEC));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const left = generatePinkBrownNoiseChannel(length, AIR_NOISE_SEED_LEFT);
  const right = generatePinkBrownNoiseChannel(length, AIR_NOISE_SEED_RIGHT);
  buffer.getChannelData(0).set(left);
  buffer.getChannelData(1).set(right);
  return buffer;
}

function createGainNode(ctx: AudioContext, initialGain: number): GainNode {
  const node = ctx.createGain();
  const safeInitial = Math.max(initialGain, MIN_GAIN);
  node.gain.setValueAtTime(safeInitial, ctx.currentTime);
  return node;
}

function rampGain(
  param: AudioParam,
  target: number,
  now: number,
  durationSec: number
): void {
  const safeTarget = clamp(target, MIN_GAIN, 1);
  const rawCurrent = param.value;
  const safeCurrent =
    typeof rawCurrent === 'number' && Number.isFinite(rawCurrent)
      ? Math.max(rawCurrent, MIN_GAIN)
      : MIN_GAIN;
  param.cancelScheduledValues(now);
  param.setValueAtTime(safeCurrent, now);
  param.exponentialRampToValueAtTime(
    safeTarget,
    now + Math.max(durationSec, 0.005)
  );
}

function safeDisconnect(node: AudioNode | null | undefined): void {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // Ignore nodes that are already disconnected
  }
}

function safeStopSource(
  node: AudioScheduledSourceNode | null | undefined
): void {
  if (!node) return;
  try {
    node.stop();
  } catch {
    // Ignore sources that have already stopped or were not started
  }
}

function extractSwatchGains(recipe: AcousticRecipe): StemVolumes {
  const result: StemVolumes = { ...DEFAULT_STEM_GAINS };
  for (let i = 0; i < recipe.swatches.length; i++) {
    const swatch = recipe.swatches[i];
    if (!swatch) continue;
    result[swatch.role] = clamp(swatch.gain, 0, 1);
  }
  return result;
}

function findSwatchByRole(
  recipe: AcousticRecipe,
  role: StemRole
): SwatchRecord | undefined {
  for (let i = 0; i < recipe.swatches.length; i++) {
    const swatch = recipe.swatches[i];
    if (swatch && swatch.role === role) {
      return swatch;
    }
  }
  return undefined;
}

import { getSharedAudioContext } from './audioContext';

function createDefaultAudioContext(): AudioContext {
  const shared = getSharedAudioContext();
  if (shared) {
    return shared;
  }
  const globalObj = globalThis as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const AudioCtx = globalObj.AudioContext ?? globalObj.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this environment');
  }
  return new AudioCtx();
}

export class SoundEngine {
  private readonly options: SoundEngineOptions;

  private ctx: AudioContext | null = null;
  private nodes: GraphNodes | null = null;
  private initPromise: Promise<void> | null = null;

  private activeRecipe: AcousticRecipe | null = null;
  private stemGains: StemVolumes = { ...DEFAULT_STEM_GAINS };
  private pendingPreInitGains: Partial<Record<StemRole, number>> = {};

  private mutedStems: Record<StemRole, boolean> = {
    sub: false,
    chord: false,
    air: false,
    shimmer: false,
  };
  private preSoloMuted: Record<StemRole, boolean> | null = null;
  private soloRole: StemRole | null = null;

  private playing = false;
  private desiredPlaying = false;
  private wasPlayingBeforeHide = false;
  private disposed = false;

  private shimmerRootMidi = DEFAULT_NEUTRAL_RECIPE.rootMidi;
  private shimmerMode: MusicalMode = DEFAULT_NEUTRAL_RECIPE.mode;
  private shimmerContrast = DEFAULT_NEUTRAL_RECIPE.contrast;
  private shimmerStepIndex = 0;
  private lastMelodyScaleIndex = 4;
  private nextShimmerSpawnSec = 0;
  private shimmerIntervalId: ReturnType<typeof globalThis.setInterval> | null =
    null;
  private readonly activeMotes = new Set<ActiveVoice>();

  // Spatial playhead scan state
  private spatialSlices: readonly SpatialSlice[] = [];
  private scanStartCtxTime = 0;
  private scanOffsetSec = 0;
  private lastAppliedSliceIndex = -1;
  private lastChordBarIndex = -1;
  private activeLens: AcousticLens = 'natural';

  // Interactive Touch-to-Hear probe voice
  private activeProbe: ProbeVoice | null = null;

  // Lazy MediaStreamAudioDestinationNode tap for video export
  private streamDest: MediaStreamAudioDestinationNode | null = null;

  private suspendTimeout: ReturnType<typeof globalThis.setTimeout> | null = null;
  private registeredDoc: Pick<
    Document,
    'addEventListener' | 'removeEventListener' | 'visibilityState'
  > | null = null;

  constructor(options: SoundEngineOptions = {}) {
    this.options = options;
  }

  public isInitialized(): boolean {
    return this.ctx !== null && this.nodes !== null && !this.disposed;
  }

  public isPlaying(): boolean {
    return this.playing && !this.disposed;
  }

  public async init(initialRecipe?: AcousticRecipe): Promise<void> {
    if (this.initPromise) {
      await this.initPromise;
      if (this.isInitialized()) {
        if (initialRecipe) {
          this.applyRecipe(initialRecipe);
        }
        await this.resume();
      }
      return;
    }

    if (this.isInitialized()) {
      if (initialRecipe) {
        this.applyRecipe(initialRecipe);
      }
      await this.resume();
      return;
    }

    this.disposed = false;

    const runInit = async (): Promise<void> => {
      const ctx = this.options.createContext
        ? this.options.createContext()
        : createDefaultAudioContext();

      if (this.disposed) {
        if ((ctx.state as string) !== 'closed') {
          try {
            await ctx.close();
          } catch {
            // Ignore close errors on aborted init
          }
        }
        return;
      }

      const nodes = this.buildGraph(ctx);
      this.ctx = ctx;
      this.nodes = nodes;
      ctx.onstatechange = this.handleContextStateChange;
      this.registerVisibilityListener();

      const preInitGains = { ...this.pendingPreInitGains };
      const targetRecipe =
        initialRecipe ?? this.activeRecipe ?? DEFAULT_NEUTRAL_RECIPE;

      this.activeRecipe = targetRecipe;
      if (targetRecipe.slices && targetRecipe.slices.length > 0) {
        this.spatialSlices = targetRecipe.slices;
        this.lastAppliedSliceIndex = -1;
        this.lastChordBarIndex = 0;
      }
      if (targetRecipe.lens) {
        this.activeLens = targetRecipe.lens;
      }
      const swatchGains = extractSwatchGains(targetRecipe);
      for (let i = 0; i < STEM_ROLES.length; i++) {
        const role = STEM_ROLES[i];
        if (!role) continue;
        const override = preInitGains[role];
        this.stemGains[role] =
          override !== undefined ? clamp(override, 0, 1) : swatchGains[role];
      }
      this.pendingPreInitGains = {};

      this.applyRecipeInternal(targetRecipe, 0.05);

      this.desiredPlaying = true;
      this.wasPlayingBeforeHide = false;

      if ((ctx.state as string) !== 'running') {
        configureIosAudioSession();
        try {
          await ctx.resume();
        } catch {
          this.playing = false;
          this.stopShimmerTimer();
          return;
        }
      }

      if (this.disposed || this.ctx !== ctx || !this.nodes) {
        return;
      }

      if (this.isDocumentHidden() || !this.desiredPlaying) {
        this.playing = false;
        this.wasPlayingBeforeHide = this.desiredPlaying;
        this.stopShimmerTimer();
        return;
      }

      this.playing = (ctx.state as string) === 'running';
      if (this.playing) {
        this.scanStartCtxTime = ctx.currentTime;
        rampGain(this.nodes.masterGain.gain, MASTER_TARGET_GAIN, ctx.currentTime, 0.8);
        this.triggerFeltChord(ctx.currentTime + 0.04, targetRecipe.rootMidi, targetRecipe.mode, 0);
        this.nextShimmerSpawnSec = ctx.currentTime + 0.22;
        this.syncShimmerTimer();
      }
    };

    this.initPromise = runInit().finally(() => {
      this.initPromise = null;
    });

    await this.initPromise;
  }

  public applyRecipe(recipe: AcousticRecipe): void {
    this.activeRecipe = recipe;
    if (recipe.slices && recipe.slices.length > 0) {
      this.spatialSlices = recipe.slices;
      this.lastAppliedSliceIndex = -1;
      this.lastChordBarIndex = -1;
    }
    if (recipe.lens) {
      this.activeLens = recipe.lens;
    }
    const swatchGains = extractSwatchGains(recipe);
    for (let i = 0; i < STEM_ROLES.length; i++) {
      const role = STEM_ROLES[i];
      if (!role) continue;
      this.stemGains[role] = swatchGains[role];
      delete this.pendingPreInitGains[role];
    }

    this.shimmerRootMidi = recipe.rootMidi;
    this.shimmerMode = recipe.mode;
    this.shimmerContrast = clamp(recipe.contrast, 0, 1);

    if (!this.ctx || !this.nodes || this.disposed) {
      return;
    }

    this.applyRecipeInternal(recipe, 0.35);
  }

  /**
   * Smoothly blends a Mirage-fused acoustic recipe over the live optical playback
   * without clicks or overriding any stem faders the user has already adjusted.
   */
  public applyFusedRecipe(
    recipe: AcousticRecipe,
    preserveStemRoles?: ReadonlySet<StemRole>
  ): void {
    this.activeRecipe = recipe;
    if (recipe.slices && recipe.slices.length > 0) {
      this.spatialSlices = recipe.slices;
      this.lastAppliedSliceIndex = -1;
    }
    const swatchGains = extractSwatchGains(recipe);
    for (let i = 0; i < STEM_ROLES.length; i++) {
      const role = STEM_ROLES[i];
      if (!role) continue;
      if (preserveStemRoles && preserveStemRoles.has(role)) {
        continue;
      }
      this.stemGains[role] = swatchGains[role];
      delete this.pendingPreInitGains[role];
    }

    this.shimmerRootMidi = recipe.rootMidi;
    this.shimmerMode = recipe.mode;
    this.shimmerContrast = clamp(recipe.contrast, 0, 1);

    if (!this.ctx || !this.nodes || this.disposed) {
      return;
    }

    this.applyRecipeInternal(recipe, 0.85);
  }

  public setSpatialSlices(slices: readonly SpatialSlice[]): void {
    this.spatialSlices = slices;
    this.lastAppliedSliceIndex = -1;
    this.lastChordBarIndex = -1;
  }

  public setLens(lens: AcousticLens): void {
    this.activeLens = lens;
    if (this.activeRecipe && this.ctx && this.nodes && !this.disposed) {
      this.applyRecipeInternal(this.activeRecipe, 0.25);
    }
  }

  public getLens(): AcousticLens {
    return this.activeLens;
  }

  public getPlayheadPhase(): number {
    if (!this.ctx || !this.playing || this.disposed) {
      return ((this.scanOffsetSec % SPATIAL_LOOP_DURATION_SEC) + SPATIAL_LOOP_DURATION_SEC) %
        SPATIAL_LOOP_DURATION_SEC /
        SPATIAL_LOOP_DURATION_SEC;
    }
    const elapsed = this.ctx.currentTime - this.scanStartCtxTime + this.scanOffsetSec;
    const wrapped =
      ((elapsed % SPATIAL_LOOP_DURATION_SEC) + SPATIAL_LOOP_DURATION_SEC) %
      SPATIAL_LOOP_DURATION_SEC;
    return wrapped / SPATIAL_LOOP_DURATION_SEC;
  }

  public setPlayheadPhase(phase: number): void {
    const p = clamp(phase, 0, 1);
    this.scanOffsetSec = p * SPATIAL_LOOP_DURATION_SEC;
    if (this.ctx) {
      this.scanStartCtxTime = this.ctx.currentTime;
    }
    this.lastAppliedSliceIndex = -1;
    this.lastChordBarIndex = -1;
    this.applyCurrentSliceModulation();
  }

  public getActiveSliceIndex(): number {
    if (this.spatialSlices.length === 0) return -1;
    return Math.min(
      this.spatialSlices.length - 1,
      Math.floor(this.getPlayheadPhase() * this.spatialSlices.length)
    );
  }

  public getAudioStream(): MediaStream | null {
    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) {
      return null;
    }
    if (typeof ctx.createMediaStreamDestination !== 'function') {
      return null;
    }
    if (!this.streamDest) {
      this.streamDest = ctx.createMediaStreamDestination();
      nodes.masterGain.connect(this.streamDest);
    }
    return this.streamDest.stream;
  }

  public triggerProbe(sample: PixelProbeSample): void {
    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed || !this.playing) return;

    this.releaseProbe();

    const now = ctx.currentTime;
    const freq = midiToFreq(sample.midiNote);
    const carrier = ctx.createOscillator();
    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(freq, now);

    // Pure harmonic ratios (celesta/glass harp), refined by Mirage material semantics
    const mat = sample.material?.toLowerCase() ?? '';
    const modRatio = mat.includes('glass') || mat.includes('metal') || mat.includes('crystal')
      ? 3.0
      : mat.includes('stone') || mat.includes('wood') || mat.includes('concrete')
        ? 1.5
        : mat.includes('water') || mat.includes('air')
          ? 2.0
          : sample.luminance > 0.68
            ? 3.0
            : sample.warmth < -0.15
              ? 1.5
              : 2.0;
    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(freq * modRatio, now);

    const materialDepthScale = mat.includes('glass') || mat.includes('metal')
      ? 1.25
      : mat.includes('water') || mat.includes('air')
        ? 0.72
        : 1.0;
    const modDepth = Math.max(
      MIN_GAIN,
      freq * (0.02 + sample.edgeEnergy * 0.08) * materialDepthScale
    );
    const modGain = createGainNode(ctx, modDepth);
    const envGain = createGainNode(ctx, MIN_GAIN);
    const targetGain = clamp(0.08 + sample.luminance * 0.1, 0.06, 0.18);

    envGain.gain.setValueAtTime(MIN_GAIN, now);
    envGain.gain.exponentialRampToValueAtTime(targetGain, now + 0.045);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clamp((sample.xNorm - 0.5) * 1.5, -0.75, 0.75), now);
    }

    modOsc.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(envGain);
    if (panner) {
      envGain.connect(panner);
      panner.connect(nodes.dryGain);
      panner.connect(nodes.reverbSendGain);
    } else {
      envGain.connect(nodes.dryGain);
      envGain.connect(nodes.reverbSendGain);
    }

    carrier.start(now);
    modOsc.start(now);
    this.activeProbe = { carrier, modOsc, modGain, panner, envGain };
  }

  public updateProbe(sample: PixelProbeSample): void {
    const ctx = this.ctx;
    const probe = this.activeProbe;
    if (!ctx || !probe || this.disposed) return;

    const now = ctx.currentTime;
    const freq = midiToFreq(sample.midiNote);
    const mat = sample.material?.toLowerCase() ?? '';
    const modRatio = mat.includes('glass') || mat.includes('metal') || mat.includes('crystal')
      ? 3.0
      : mat.includes('stone') || mat.includes('wood') || mat.includes('concrete')
        ? 1.5
        : mat.includes('water') || mat.includes('air')
          ? 2.0
          : sample.luminance > 0.68
            ? 3.0
            : sample.warmth < -0.15
              ? 1.5
              : 2.0;
    const materialDepthScale = mat.includes('glass') || mat.includes('metal')
      ? 1.25
      : mat.includes('water') || mat.includes('air')
        ? 0.72
        : 1.0;
    probe.carrier.frequency.setTargetAtTime(freq, now, 0.045);
    probe.modOsc.frequency.setTargetAtTime(freq * modRatio, now, 0.045);
    probe.modGain.gain.setTargetAtTime(
      Math.max(MIN_GAIN, freq * (0.02 + sample.edgeEnergy * 0.08) * materialDepthScale),
      now,
      0.05
    );
    const targetGain = clamp(0.08 + sample.luminance * 0.1, 0.06, 0.18);
    rampGain(probe.envGain.gain, targetGain, now, 0.06);
    if (probe.panner) {
      probe.panner.pan.setTargetAtTime(clamp((sample.xNorm - 0.5) * 1.5, -0.75, 0.75), now, 0.04);
    }
  }

  public releaseProbe(): void {
    const probe = this.activeProbe;
    this.activeProbe = null;
    if (!probe) return;

    const ctx = this.ctx;
    if (ctx && !this.disposed) {
      const now = ctx.currentTime;
      rampGain(probe.envGain.gain, MIN_GAIN, now, 0.24);
      const stopAt = now + 0.28;
      try {
        probe.carrier.stop(stopAt);
        probe.modOsc.stop(stopAt);
      } catch {
        // Ignore already stopped
      }
      probe.carrier.onended = () => {
        safeDisconnect(probe.carrier);
        safeDisconnect(probe.modOsc);
        safeDisconnect(probe.modGain);
        safeDisconnect(probe.envGain);
        safeDisconnect(probe.panner);
      };
    } else {
      safeStopSource(probe.carrier);
      safeStopSource(probe.modOsc);
      safeDisconnect(probe.carrier);
      safeDisconnect(probe.modOsc);
      safeDisconnect(probe.modGain);
      safeDisconnect(probe.envGain);
      safeDisconnect(probe.panner);
    }
  }

  public morphRecipes(
    from: AcousticRecipe,
    to: AcousticRecipe,
    t: number
  ): void {
    const clampedT = clamp(t, 0, 1);
    const cutoffMin = clamp(from.filterCutoffHz, 200, 8000);
    const cutoffMax = clamp(to.filterCutoffHz, 200, 8000);
    const morphedCutoff = clamp(
      Math.round(cutoffMin * Math.pow(cutoffMax / cutoffMin, clampedT)),
      200,
      8000
    );

    const morphedBrightness = clamp(
      lerp(from.brightness, to.brightness, clampedT),
      0,
      1
    );
    const morphedContrast = clamp(
      lerp(from.contrast, to.contrast, clampedT),
      0,
      1
    );
    const morphedTexture = clamp(
      lerp(from.texture, to.texture, clampedT),
      0,
      1
    );
    const morphedReverbWet = clamp(
      lerp(from.reverbWet, to.reverbWet, clampedT),
      0,
      1
    );
    const morphedWarmth = clamp(lerp(from.warmth, to.warmth, clampedT), -1, 1);

    const dominantRecipe = clampedT < 0.5 ? from : to;
    this.shimmerRootMidi = dominantRecipe.rootMidi;
    this.shimmerMode = dominantRecipe.mode;
    this.shimmerContrast = morphedContrast;

    const morphedSwatches: SwatchRecord[] = [];
    for (let i = 0; i < STEM_ROLES.length; i++) {
      const role = STEM_ROLES[i];
      if (!role) continue;
      const fromSwatch = findSwatchByRole(from, role);
      const toSwatch = findSwatchByRole(to, role);
      const fromGain = fromSwatch ? clamp(fromSwatch.gain, 0, 1) : DEFAULT_STEM_GAINS[role];
      const toGain = toSwatch ? clamp(toSwatch.gain, 0, 1) : DEFAULT_STEM_GAINS[role];
      const lerpedGain = clamp(lerp(fromGain, toGain, clampedT), 0, 1);

      this.stemGains[role] = lerpedGain;
      delete this.pendingPreInitGains[role];

      const refSwatch = clampedT < 0.5 ? fromSwatch : toSwatch;
      morphedSwatches.push({
        role,
        hex: refSwatch?.hex ?? '#808080',
        label: refSwatch?.label ?? role,
        gain: lerpedGain,
        muted: this.mutedStems[role],
      });
    }

    const [s0, s1, s2, s3] = morphedSwatches;
    if (s0 && s1 && s2 && s3) {
      this.activeRecipe = {
        mode: dominantRecipe.mode,
        rootMidi: dominantRecipe.rootMidi,
        warmth: morphedWarmth,
        brightness: morphedBrightness,
        contrast: morphedContrast,
        texture: morphedTexture,
        filterCutoffHz: morphedCutoff,
        reverbWet: morphedReverbWet,
        swatches: [s0, s1, s2, s3],
      };
    }

    if (!this.ctx || !this.nodes || this.disposed) {
      return;
    }

    const now = this.ctx.currentTime;
    const subFreq = lerp(
      midiToFreq(getWarmBassMidi(from.rootMidi, 0)),
      midiToFreq(getWarmBassMidi(to.rootMidi, 0)),
      clampedT
    );
    this.nodes.subSineOsc.frequency.setTargetAtTime(subFreq, now, 0.25);
    this.nodes.subTriOsc.frequency.setTargetAtTime(subFreq, now, 0.25);

    const fromChord = getChordFrequencies(getLiftedChordRootMidi(from.rootMidi), from.mode);
    const toChord = getChordFrequencies(getLiftedChordRootMidi(to.rootMidi), to.mode);
    for (let i = 0; i < 4; i++) {
      const osc = this.nodes.chordOscs[i];
      const f0 = fromChord[i];
      const f1 = toChord[i];
      if (osc && f0 !== undefined && f1 !== undefined) {
        osc.frequency.setTargetAtTime(lerp(f0, f1, clampedT), now, 0.25);
      }
    }

    this.nodes.chordFilter.frequency.setTargetAtTime(morphedCutoff, now, 0.2);

    this.applyAtmosphereParams(morphedTexture, morphedContrast, now, 0.12);
    this.applyShimmerFeedback(morphedContrast, now, 0.12);
    this.applyReverbBalance(morphedReverbWet, now, 0.12);
    this.applyAllStemGains(0.12);
  }

  public setStemGain(role: StemRole, gain: number): void {
    const clamped = clamp(gain, 0, 1);
    this.stemGains[role] = clamped;

    if (!this.ctx || !this.nodes || this.disposed) {
      this.pendingPreInitGains[role] = clamped;
      return;
    }

    this.applySingleStemGain(role, 0.25);
  }

  public setStemMuted(role: StemRole, muted: boolean): void {
    this.mutedStems[role] = muted;

    if (this.preSoloMuted !== null) {
      this.preSoloMuted[role] = muted;
      if (
        this.soloRole !== null &&
        ((role === this.soloRole && muted) || (role !== this.soloRole && !muted))
      ) {
        this.soloRole = null;
        this.preSoloMuted = null;
      }
    }

    if (this.ctx && this.nodes && !this.disposed) {
      this.applySingleStemGain(role, 0.25);
      this.syncShimmerTimer();
    }
  }

  public soloStem(role: StemRole | null): void {
    if (role !== null) {
      if (this.preSoloMuted === null) {
        this.preSoloMuted = { ...this.mutedStems };
      }
      this.soloRole = role;
      for (let i = 0; i < STEM_ROLES.length; i++) {
        const stem = STEM_ROLES[i];
        if (!stem) continue;
        this.mutedStems[stem] = stem !== role;
      }
    } else {
      if (this.preSoloMuted !== null) {
        this.mutedStems = { ...this.preSoloMuted };
      } else {
        this.mutedStems = {
          sub: false,
          chord: false,
          air: false,
          shimmer: false,
        };
      }
      this.preSoloMuted = null;
      this.soloRole = null;
    }

    if (this.ctx && this.nodes && !this.disposed) {
      this.applyAllStemGains(0.25);
      this.syncShimmerTimer();
    }
  }

  public getStemVolumes(): StemVolumes {
    return { ...this.stemGains };
  }

  public getMutedStems(): Record<StemRole, boolean> {
    return { ...this.mutedStems };
  }

  public getWaveformData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.nodes || !this.ctx || this.disposed || target.length === 0) {
      return false;
    }
    this.nodes.analyser.getByteTimeDomainData(target);
    return true;
  }

  public async pause(): Promise<void> {
    this.desiredPlaying = false;
    this.wasPlayingBeforeHide = false;
    this.clearSuspendTimeout();
    this.stopShimmerTimer();
    this.playing = false;

    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) {
      return;
    }

    if (this.ctx) {
      this.scanOffsetSec = this.getPlayheadPhase() * SPATIAL_LOOP_DURATION_SEC;
    }
    this.releaseProbe();
    rampGain(nodes.masterGain.gain, MIN_GAIN, ctx.currentTime, 0.3);

    if ((ctx.state as string) === 'running') {
      try {
        await ctx.suspend();
      } catch {
        // Ignore suspend failures cleanly
      }
    }

    if (this.disposed || this.ctx !== ctx) {
      return;
    }

    if (this.desiredPlaying && !this.isDocumentHidden()) {
      await this.resume();
    } else {
      this.playing = false;
      this.stopShimmerTimer();
    }
  }

  public async resume(): Promise<void> {
    this.desiredPlaying = true;
    this.clearSuspendTimeout();

    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) {
      return;
    }

    if (this.isDocumentHidden()) {
      this.wasPlayingBeforeHide = true;
      return;
    }

    if ((ctx.state as string) !== 'running') {
      configureIosAudioSession();
      try {
        await ctx.resume();
      } catch {
        this.playing = false;
        this.stopShimmerTimer();
        return;
      }
    }

    if (this.disposed || this.ctx !== ctx || !this.nodes) {
      return;
    }

    if (!this.desiredPlaying || this.isDocumentHidden()) {
      this.playing = false;
      this.stopShimmerTimer();
      return;
    }

    this.playing = (ctx.state as string) === 'running';
    if (this.playing) {
      this.wasPlayingBeforeHide = false;
      this.scanStartCtxTime = ctx.currentTime;
      rampGain(nodes.masterGain.gain, MASTER_TARGET_GAIN, ctx.currentTime, 0.35);
      this.nextShimmerSpawnSec = ctx.currentTime + 0.12;
      this.syncShimmerTimer();
    }
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    this.playing = false;
    this.desiredPlaying = false;
    this.wasPlayingBeforeHide = false;
    this.releaseProbe();
    if (this.streamDest) {
      safeDisconnect(this.streamDest);
      this.streamDest = null;
    }

    this.clearSuspendTimeout();
    this.stopShimmerTimer();
    this.unregisterVisibilityListener();

    for (const voice of this.activeMotes) {
      for (let i = 0; i < voice.oscs.length; i++) {
        const osc = voice.oscs[i];
        if (!osc) continue;
        osc.onended = null;
        safeStopSource(osc);
        safeDisconnect(osc);
      }
      for (let i = 0; i < voice.gains.length; i++) {
        safeDisconnect(voice.gains[i]);
      }
      safeDisconnect(voice.panner);
    }
    this.activeMotes.clear();

    const nodes = this.nodes;
    this.nodes = null;

    if (nodes) {
      safeStopSource(nodes.subSineOsc);
      safeStopSource(nodes.subTriOsc);
      for (let i = 0; i < nodes.chordOscs.length; i++) {
        safeStopSource(nodes.chordOscs[i]);
      }
      safeStopSource(nodes.airNoiseSource);
      safeStopSource(nodes.airPanLfo);

      safeDisconnect(nodes.subSineOsc);
      safeDisconnect(nodes.subTriOsc);
      safeDisconnect(nodes.subTriMixGain);
      safeDisconnect(nodes.subFilter);
      safeDisconnect(nodes.subGain);

      for (let i = 0; i < nodes.chordOscs.length; i++) {
        safeDisconnect(nodes.chordOscs[i]);
      }
      safeDisconnect(nodes.chordSumGain);
      safeDisconnect(nodes.chordFilter);
      safeDisconnect(nodes.chordGain);

      safeDisconnect(nodes.airNoiseSource);
      safeDisconnect(nodes.airLowFilter);
      safeDisconnect(nodes.airHighFilter);
      safeDisconnect(nodes.airLowGain);
      safeDisconnect(nodes.airHighGain);
      safeDisconnect(nodes.airPanLfo);
      safeDisconnect(nodes.airPanDepthGain);
      safeDisconnect(nodes.airPanner);
      safeDisconnect(nodes.airGain);

      safeDisconnect(nodes.shimmerInputGain);
      safeDisconnect(nodes.shimmerDelayL);
      safeDisconnect(nodes.shimmerDelayR);
      safeDisconnect(nodes.shimmerFbLtoR);
      safeDisconnect(nodes.shimmerFbRtoL);
      safeDisconnect(nodes.shimmerMerger);
      safeDisconnect(nodes.shimmerReturnFilter);
      safeDisconnect(nodes.shimmerDelayReturnGain);
      safeDisconnect(nodes.shimmerGain);

      safeDisconnect(nodes.dryGain);
      safeDisconnect(nodes.reverbSendGain);
      safeDisconnect(nodes.convolver);
      safeDisconnect(nodes.reverbWetGain);
      safeDisconnect(nodes.compressor);
      safeDisconnect(nodes.masterGain);
      safeDisconnect(nodes.analyser);
    }

    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) {
      ctx.onstatechange = null;
      if ((ctx.state as string) !== 'closed') {
        try {
          await ctx.close();
        } catch {
          // Ignore close errors cleanly
        }
      }
    }
  }

  private buildGraph(ctx: AudioContext): GraphNodes {
    const now = ctx.currentTime;

    // Master bus
    const dryGain = createGainNode(ctx, 0.78);
    const reverbSendGain = createGainNode(ctx, 0.62);
    const convolver = ctx.createConvolver();
    convolver.buffer = createReverbIR(ctx);
    const reverbWetGain = createGainNode(ctx, 0.48);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-18, now);
    compressor.knee.setValueAtTime(18, now);
    compressor.ratio.setValueAtTime(4, now);
    compressor.attack.setValueAtTime(0.005, now);
    compressor.release.setValueAtTime(0.25, now);

    const masterGain = createGainNode(ctx, MIN_GAIN);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = ANALYSER_FFT_SIZE;

    dryGain.connect(compressor);
    reverbSendGain.connect(convolver);
    convolver.connect(reverbWetGain);
    reverbWetGain.connect(compressor);
    compressor.connect(masterGain);
    masterGain.connect(analyser);
    analyser.connect(ctx.destination);

    // Stem 1: Sub Drone
    const subSineOsc = ctx.createOscillator();
    subSineOsc.type = 'sine';
    const subTriOsc = ctx.createOscillator();
    subTriOsc.type = 'triangle';
    const subTriMixGain = createGainNode(ctx, SUB_TRIANGLE_MIX);
    const subFilter = ctx.createBiquadFilter();
    subFilter.type = 'lowpass';
    subFilter.frequency.setValueAtTime(SUB_LOWPASS_HZ, now);
    const subGain = createGainNode(ctx, MIN_GAIN);

    subSineOsc.connect(subFilter);
    subTriOsc.connect(subTriMixGain);
    subTriMixGain.connect(subFilter);
    subFilter.connect(subGain);
    // Keep deep sub-bass strictly dry to prevent muddy reverb wash & compressor pumping
    subGain.connect(dryGain);

    // Stem 2: Chord Pad (warm analog sine/triangle voices — zero harsh sawtooth buzz)
    const chordFilter = ctx.createBiquadFilter();
    chordFilter.type = 'lowpass';
    chordFilter.Q.setValueAtTime(CHORD_FILTER_Q, now);
    chordFilter.frequency.setValueAtTime(DEFAULT_NEUTRAL_RECIPE.filterCutoffHz, now);
    const chordSumGain = createGainNode(ctx, CHORD_VOICE_BUS_GAIN);
    const chordGain = createGainNode(ctx, MIN_GAIN);

    const chordOsc0 = ctx.createOscillator();
    const chordOsc1 = ctx.createOscillator();
    const chordOsc2 = ctx.createOscillator();
    const chordOsc3 = ctx.createOscillator();
    const chordOscs: readonly [
      OscillatorNode,
      OscillatorNode,
      OscillatorNode,
      OscillatorNode,
    ] = [chordOsc0, chordOsc1, chordOsc2, chordOsc3];
    const chordTypes: readonly OscillatorType[] = [
      'sine',
      'triangle',
      'sine',
      'triangle',
    ];

    for (let i = 0; i < chordOscs.length; i++) {
      const osc = chordOscs[i];
      const oscType = chordTypes[i];
      const detune = CHORD_DETUNE_CENTS[i];
      if (!osc || !oscType || detune === undefined) continue;
      osc.type = oscType;
      osc.detune.setValueAtTime(detune, now);
      osc.connect(chordSumGain);
    }

    chordSumGain.connect(chordFilter);
    chordFilter.connect(chordGain);
    chordGain.connect(dryGain);
    chordGain.connect(reverbSendGain);

    // Stem 3: Atmosphere / Air (soft organic breeze/room tone, zero radio hiss)
    const airNoiseSource = ctx.createBufferSource();
    airNoiseSource.buffer = createStereoNoiseBuffer(ctx);
    airNoiseSource.loop = true;

    const airLowFilter = ctx.createBiquadFilter();
    airLowFilter.type = 'bandpass';
    airLowFilter.Q.setValueAtTime(0.85, now);
    airLowFilter.frequency.setValueAtTime(1050, now);

    const airHighFilter = ctx.createBiquadFilter();
    airHighFilter.type = 'bandpass';
    airHighFilter.Q.setValueAtTime(0.75, now);
    airHighFilter.frequency.setValueAtTime(3100, now);

    const airLowGain = createGainNode(ctx, 0.45);
    const airHighGain = createGainNode(ctx, 0.35);
    const airPanner = ctx.createStereoPanner();
    airPanner.pan.setValueAtTime(0, now);

    const airPanLfo = ctx.createOscillator();
    airPanLfo.type = 'sine';
    airPanLfo.frequency.setValueAtTime(0.06, now);
    const airPanDepthGain = createGainNode(ctx, 0.16);

    const airGain = createGainNode(ctx, MIN_GAIN);

    airNoiseSource.connect(airLowFilter);
    airNoiseSource.connect(airHighFilter);
    airLowFilter.connect(airLowGain);
    airHighFilter.connect(airHighGain);
    airLowGain.connect(airPanner);
    airHighGain.connect(airPanner);
    airPanLfo.connect(airPanDepthGain);
    airPanDepthGain.connect(airPanner.pan);
    airPanner.connect(airGain);
    airGain.connect(dryGain);
    airGain.connect(reverbSendGain);

    // Stem 4: Shimmer Motes + Ping-Pong Delay
    const shimmerInputGain = createGainNode(ctx, 1);
    const shimmerDelayL = ctx.createDelay(1);
    shimmerDelayL.delayTime.setValueAtTime(SHIMMER_DELAY_LEFT_SEC, now);
    const shimmerDelayR = ctx.createDelay(1);
    shimmerDelayR.delayTime.setValueAtTime(SHIMMER_DELAY_RIGHT_SEC, now);

    const shimmerFbLtoR = createGainNode(ctx, 0.26);
    const shimmerFbRtoL = createGainNode(ctx, 0.26);
    const shimmerReturnFilter = ctx.createBiquadFilter();
    shimmerReturnFilter.type = 'lowpass';
    shimmerReturnFilter.frequency.setValueAtTime(2400, now);
    shimmerReturnFilter.Q.setValueAtTime(0.5, now);
    const shimmerDelayReturnGain = createGainNode(ctx, 0.36);
    const shimmerGain = createGainNode(ctx, MIN_GAIN);

    shimmerInputGain.connect(shimmerGain);
    shimmerInputGain.connect(shimmerDelayL);
    shimmerDelayL.connect(shimmerFbLtoR);
    shimmerFbLtoR.connect(shimmerDelayR);
    shimmerDelayR.connect(shimmerFbRtoL);
    shimmerFbRtoL.connect(shimmerDelayL);

    let shimmerMerger: ChannelMergerNode | null = null;
    if (typeof ctx.createChannelMerger === 'function') {
      shimmerMerger = ctx.createChannelMerger(2);
      shimmerDelayL.connect(shimmerMerger, 0, 0);
      shimmerDelayR.connect(shimmerMerger, 0, 1);
      shimmerMerger.connect(shimmerReturnFilter);
    } else {
      shimmerDelayL.connect(shimmerReturnFilter);
      shimmerDelayR.connect(shimmerReturnFilter);
    }

    shimmerReturnFilter.connect(shimmerDelayReturnGain);
    shimmerDelayReturnGain.connect(shimmerGain);
    shimmerGain.connect(dryGain);
    shimmerGain.connect(reverbSendGain);

    // Start continuous oscillators and looping noise source
    subSineOsc.start(now);
    subTriOsc.start(now);
    for (let i = 0; i < chordOscs.length; i++) {
      chordOscs[i]?.start(now);
    }
    airNoiseSource.start(now);
    airPanLfo.start(now);

    return {
      subSineOsc,
      subTriOsc,
      subTriMixGain,
      subFilter,
      subGain,
      chordOscs,
      chordSumGain,
      chordFilter,
      chordGain,
      airNoiseSource,
      airLowFilter,
      airHighFilter,
      airLowGain,
      airHighGain,
      airPanLfo,
      airPanDepthGain,
      airPanner,
      airGain,
      shimmerInputGain,
      shimmerDelayL,
      shimmerDelayR,
      shimmerFbLtoR,
      shimmerFbRtoL,
      shimmerMerger,
      shimmerReturnFilter,
      shimmerDelayReturnGain,
      shimmerGain,
      dryGain,
      reverbSendGain,
      convolver,
      reverbWetGain,
      compressor,
      masterGain,
      analyser,
    };
  }

  private applyRecipeInternal(
    recipe: AcousticRecipe,
    gainRampSec: number
  ): void {
    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) return;

    const now = ctx.currentTime;
    const liftedRoot = getLiftedChordRootMidi(recipe.rootMidi);
    const subFreq = midiToFreq(getWarmBassMidi(recipe.rootMidi, 0));
    nodes.subSineOsc.frequency.setTargetAtTime(subFreq, now, 0.25);
    nodes.subTriOsc.frequency.setTargetAtTime(subFreq, now, 0.25);

    const chordFreqs = getChordFrequencies(liftedRoot, recipe.mode);
    for (let i = 0; i < 4; i++) {
      const osc = nodes.chordOscs[i];
      const freq = chordFreqs[i];
      if (osc && freq !== undefined) {
        osc.frequency.setTargetAtTime(freq, now, 0.25);
      }
    }

    const lensCutoffMul =
      this.activeLens === 'nocturne' ? 0.72 : this.activeLens === 'prism' ? 1.32 : 1;
    const lensReverbBias =
      this.activeLens === 'nocturne' ? 0.14 : this.activeLens === 'prism' ? -0.06 : 0;
    const lensContrastBias =
      this.activeLens === 'prism' ? 0.18 : this.activeLens === 'nocturne' ? -0.08 : 0;

    const cutoffHz = clamp(recipe.filterCutoffHz * lensCutoffMul, 200, 8000);
    nodes.chordFilter.frequency.setTargetAtTime(cutoffHz, now, 0.2);

    const texture = clamp(recipe.texture, 0, 1);
    const contrast = clamp(recipe.contrast + lensContrastBias, 0, 1);
    const reverbWet = clamp(recipe.reverbWet + lensReverbBias, 0, 1);

    this.shimmerRootMidi = recipe.rootMidi;
    this.shimmerMode = recipe.mode;
    this.shimmerContrast = contrast;

    this.applyAtmosphereParams(texture, contrast, now, gainRampSec);
    this.applyShimmerFeedback(contrast, now, gainRampSec);
    this.applyReverbBalance(reverbWet, now, gainRampSec);
    this.applyAllStemGains(gainRampSec);
  }

  private applyAtmosphereParams(
    texture: number,
    contrast: number,
    now: number,
    rampSec: number
  ): void {
    const nodes = this.nodes;
    if (!nodes) return;

    // High-air sheen above 950 Hz (eliminates low-mid engine/HVAC rumble completely)
    const lowCenterHz = 950 + 500 * texture;
    const highCenterHz = 2600 + 1600 * texture;
    nodes.airLowFilter.frequency.setTargetAtTime(lowCenterHz, now, 0.25);
    nodes.airHighFilter.frequency.setTargetAtTime(highCenterHz, now, 0.25);

    // Delicate studio air crossfade
    const highMix = clamp((texture - 0.15) / 0.65, 0, 1);
    const lowTarget = Math.max(0.45 - highMix * 0.2, MIN_GAIN);
    const highTarget = Math.max(0.18 + highMix * 0.32, MIN_GAIN);

    rampGain(nodes.airLowGain.gain, lowTarget, now, rampSec);
    rampGain(nodes.airHighGain.gain, highTarget, now, rampSec);

    const panDepth = Math.max(0.06 + contrast * 0.22, MIN_GAIN);
    rampGain(nodes.airPanDepthGain.gain, panDepth, now, rampSec);
  }

  private applyShimmerFeedback(
    contrast: number,
    now: number,
    rampSec: number
  ): void {
    const nodes = this.nodes;
    if (!nodes) return;

    const feedback = clamp(0.18 + contrast * 0.24, MIN_GAIN, SHIMMER_MAX_FEEDBACK);
    rampGain(nodes.shimmerFbLtoR.gain, feedback, now, rampSec);
    rampGain(nodes.shimmerFbRtoL.gain, feedback, now, rampSec);
  }

  private applyReverbBalance(
    reverbWet: number,
    now: number,
    rampSec: number
  ): void {
    const nodes = this.nodes;
    if (!nodes) return;

    const wet = clamp(reverbWet * 0.85, 0.18, 0.72);
    const dryTarget = Math.max(1 - wet * 0.38, MIN_GAIN);

    rampGain(nodes.reverbWetGain.gain, Math.max(wet, MIN_GAIN), now, rampSec);
    rampGain(nodes.dryGain.gain, dryTarget, now, rampSec);
  }

  private applyAllStemGains(rampSec: number): void {
    for (let i = 0; i < STEM_ROLES.length; i++) {
      const role = STEM_ROLES[i];
      if (role) {
        this.applySingleStemGain(role, rampSec);
      }
    }
  }

  private applySingleStemGain(role: StemRole, rampSec: number): void {
    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) return;

    const busScale =
      role === 'sub'
        ? SUB_BUS_SCALE
        : role === 'chord'
          ? CHORD_BUS_SCALE
          : role === 'air'
            ? AIR_BUS_SCALE
            : SHIMMER_BUS_SCALE;

    const targetGain = this.mutedStems[role]
      ? MIN_GAIN
      : Math.max(this.stemGains[role] * busScale, MIN_GAIN);
    const now = ctx.currentTime;

    switch (role) {
      case 'sub':
        rampGain(nodes.subGain.gain, targetGain, now, rampSec);
        break;
      case 'chord':
        rampGain(nodes.chordGain.gain, targetGain, now, rampSec);
        break;
      case 'air':
        rampGain(nodes.airGain.gain, targetGain, now, rampSec);
        break;
      case 'shimmer':
        rampGain(nodes.shimmerGain.gain, targetGain, now, rampSec);
        break;
    }
  }

  private shouldRunLoopTimer(): boolean {
    return (
      this.ctx !== null &&
      this.nodes !== null &&
      !this.disposed &&
      this.playing &&
      this.desiredPlaying &&
      !this.isDocumentHidden()
    );
  }

  private shouldSpawnShimmer(): boolean {
    return (
      this.shouldRunLoopTimer() &&
      !this.mutedStems.shimmer &&
      (this.soloRole === null || this.soloRole === 'shimmer')
    );
  }

  private syncShimmerTimer(): void {
    if (this.shouldRunLoopTimer()) {
      if (this.shimmerIntervalId === null) {
        this.shimmerIntervalId = globalThis.setInterval(() => {
          this.tickShimmer();
        }, SHIMMER_TICK_MS);
      }
    } else {
      this.stopShimmerTimer();
    }
  }

  private stopShimmerTimer(): void {
    if (this.shimmerIntervalId !== null) {
      globalThis.clearInterval(this.shimmerIntervalId);
      this.shimmerIntervalId = null;
    }
  }

  private applyCurrentSliceModulation(): void {
    const ctx = this.ctx;
    const nodes = this.nodes;
    const recipe = this.activeRecipe;
    if (!ctx || !nodes || !recipe || this.disposed || this.spatialSlices.length === 0) {
      return;
    }

    const sliceIndex = this.getActiveSliceIndex();
    if (sliceIndex < 0 || sliceIndex === this.lastAppliedSliceIndex) {
      return;
    }
    const slice = this.spatialSlices[sliceIndex];
    if (!slice) return;
    this.lastAppliedSliceIndex = sliceIndex;

    const now = ctx.currentTime;
    const lensCutoffMul =
      this.activeLens === 'nocturne' ? 0.72 : this.activeLens === 'prism' ? 1.26 : 1;
    // Gentle silky warmth tied to slice brightness + warmth + Mirage object salience
    const warmthLift = 0.92 + clamp(slice.warmth, -1, 1) * 0.14;
    const semanticLift = 1 + clamp(slice.semanticBoost ?? 0, 0, 0.35) * 0.42;
    const dynamicCutoff = clamp(
      recipe.filterCutoffHz * lensCutoffMul * warmthLift * semanticLift * (0.64 + slice.luminance * 0.56),
      260,
      3400
    );
    nodes.chordFilter.frequency.setTargetAtTime(dynamicCutoff, now, 0.28);
    // Keep resonance gentle (max 1.15) to avoid ugly honking drones
    nodes.chordFilter.Q.setTargetAtTime(
      clamp(CHORD_FILTER_Q + slice.saturation * 0.55, 0.45, 1.15),
      now,
      0.3
    );

    // Smooth 4-bar diatonic chord progression across the 10s scan loop
    const barIndex = Math.min(3, Math.floor((sliceIndex / Math.max(1, this.spatialSlices.length)) * 4));
    if (barIndex !== this.lastChordBarIndex) {
      this.lastChordBarIndex = barIndex;
      const mode: MusicalMode =
        barIndex === 2 && slice.warmth > 0.28
          ? 'lydian'
          : barIndex === 2 && slice.warmth < -0.28
            ? 'dorian'
            : recipe.mode;
      const chordVoicing = MODE_PROGRESSIONS[mode][barIndex] ?? MODE_PROGRESSIONS[recipe.mode][0];
      const bassOffset = MODE_BASS_OFFSETS[mode][barIndex] ?? 0;
      const liftedRoot = getLiftedChordRootMidi(recipe.rootMidi);
      const safeBassMidi = getWarmBassMidi(recipe.rootMidi, bassOffset);
      const subFreq = midiToFreq(safeBassMidi);

      nodes.subSineOsc.frequency.setTargetAtTime(subFreq, now, 0.45);
      nodes.subTriOsc.frequency.setTargetAtTime(subFreq, now, 0.45);

      for (let i = 0; i < 4; i++) {
        const osc = nodes.chordOscs[i];
        const interval = chordVoicing[i] ?? 0;
        if (osc) {
          osc.frequency.setTargetAtTime(midiToFreq(liftedRoot + interval), now, 0.45);
        }
      }

      // Articulate a warm strummed felt-piano chord on every bar change
      this.triggerFeltChord(now, recipe.rootMidi, mode, barIndex);
    }

    const lowCenter = 950 + slice.edgeEnergy * 500;
    const highCenter = 2600 + slice.edgeEnergy * 1600;
    nodes.airLowFilter.frequency.setTargetAtTime(lowCenter, now, 0.3);
    nodes.airHighFilter.frequency.setTargetAtTime(highCenter, now, 0.3);
  }

  /**
   * Triggers a warm, softly rolled 4-note felt-piano / electric-piano chord
   * routed into the chord stem filter so it breathes naturally with the mix.
   */
  private triggerFeltChord(
    startTime: number,
    rootMidi: number,
    mode: MusicalMode,
    barIndex: number
  ): void {
    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) return;
    if (this.mutedStems.chord || (this.soloRole !== null && this.soloRole !== 'chord')) {
      return;
    }

    const liftedRoot = getLiftedChordRootMidi(rootMidi);
    const safeBar = Math.max(0, Math.min(3, barIndex));
    const voicing = MODE_PROGRESSIONS[mode][safeBar] ?? MODE_PROGRESSIONS[mode][0];

    for (let i = 0; i < 4; i++) {
      const interval = voicing[i] ?? 0;
      const freq = midiToFreq(liftedRoot + interval);
      if (!Number.isFinite(freq) || freq <= 0) continue;

      const noteStart = startTime + (FELT_STRUM_OFFSETS_SEC[i] ?? i * 0.042);
      const decaySec = 2.4 + i * 0.18;
      const endTime = noteStart + 0.02 + decaySec;

      const bodyOsc = ctx.createOscillator();
      bodyOsc.type = 'sine';
      bodyOsc.frequency.setValueAtTime(freq, noteStart);

      const overtoneOsc = ctx.createOscillator();
      overtoneOsc.type = 'triangle';
      overtoneOsc.frequency.setValueAtTime(freq * 2, noteStart);

      // Soft felt-hammer transient on the 2nd harmonic that melts into pure warmth
      const overtoneGain = createGainNode(ctx, MIN_GAIN);
      const hammerPeak = 0.055 + (i === 3 ? 0.02 : 0);
      overtoneGain.gain.setValueAtTime(MIN_GAIN, noteStart);
      overtoneGain.gain.exponentialRampToValueAtTime(hammerPeak, noteStart + 0.018);
      overtoneGain.gain.exponentialRampToValueAtTime(MIN_GAIN, noteStart + 0.62);

      const bodyGain = createGainNode(ctx, MIN_GAIN);
      const notePeak = i === 0 ? 0.22 : i === 3 ? 0.19 : 0.16;
      bodyGain.gain.setValueAtTime(MIN_GAIN, noteStart);
      bodyGain.gain.exponentialRampToValueAtTime(notePeak, noteStart + 0.02);
      bodyGain.gain.exponentialRampToValueAtTime(MIN_GAIN, endTime);

      bodyOsc.connect(bodyGain);
      overtoneOsc.connect(overtoneGain);
      overtoneGain.connect(bodyGain);
      bodyGain.connect(nodes.chordFilter);

      const voiceEntry: ActiveVoice = {
        oscs: [bodyOsc, overtoneOsc],
        gains: [overtoneGain, bodyGain],
        panner: null,
      };
      this.activeMotes.add(voiceEntry);

      let remaining = 2;
      const handleEnded = (osc: OscillatorNode): void => {
        safeDisconnect(osc);
        remaining -= 1;
        if (remaining <= 0) {
          safeDisconnect(overtoneGain);
          safeDisconnect(bodyGain);
          this.activeMotes.delete(voiceEntry);
        }
      };

      bodyOsc.onended = () => handleEnded(bodyOsc);
      overtoneOsc.onended = () => handleEnded(overtoneOsc);

      bodyOsc.start(noteStart);
      overtoneOsc.start(noteStart);
      bodyOsc.stop(endTime);
      overtoneOsc.stop(endTime);
    }
  }

  private tickShimmer(): void {
    if (!this.shouldRunLoopTimer() || !this.ctx || !this.nodes) {
      this.stopShimmerTimer();
      return;
    }

    this.applyCurrentSliceModulation();

    if (!this.shouldSpawnShimmer()) {
      return;
    }

    const now = this.ctx.currentTime;
    if (now < this.nextShimmerSpawnSec) {
      return;
    }

    const bpm = clamp(
      this.activeRecipe?.bpm ?? Math.round(72 + clamp(this.shimmerContrast, 0, 1) * 20),
      64,
      96
    );
    const eighthSec = 60 / bpm / 2;
    const phrasePos = this.shimmerStepIndex % MELODY_PHRASE_VELOCITIES.length;
    const velocityScale = MELODY_PHRASE_VELOCITIES[phrasePos] ?? 0;
    this.shimmerStepIndex += 1;

    if (velocityScale > 0) {
      this.spawnShimmerMote(now, velocityScale, phrasePos);
    }

    // Slight rubato breath on phrase boundaries for human musical feel
    const phraseBreath = phrasePos === 7 ? eighthSec * 0.35 : 0;
    this.nextShimmerSpawnSec = now + eighthSec + phraseBreath;
  }

  private spawnShimmerMote(
    startTime: number,
    velocityScale = 1.0,
    phrasePos = 0
  ): void {
    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) return;

    const sliceIdx = this.getActiveSliceIndex();
    const activeSlice = sliceIdx >= 0 ? this.spatialSlices[sliceIdx] : undefined;
    // Melody sits cleanly in crystalline piano/harp upper register above the chords
    const liftedRoot = getLiftedChordRootMidi(this.shimmerRootMidi);
    const scaleFreqs = getScaleFrequencies(liftedRoot + 12, this.shimmerMode, 2);
    if (scaleFreqs.length === 0) return;

    let noteIndex: number;
    if (activeSlice) {
      const norm = clamp(
        activeSlice.verticalCentroid * 0.55 + activeSlice.luminance * 0.45,
        0,
        0.999
      );
      const targetIdx = Math.floor(norm * scaleFreqs.length);
      // Stepwise melodic contour: move smoothly toward photo contour (max ±2 steps)
      const delta = targetIdx - this.lastMelodyScaleIndex;
      const maxStep = phrasePos === 0 ? 3 : 2;
      const stepped = this.lastMelodyScaleIndex + clamp(delta, -maxStep, maxStep);
      // Anchor phrase downbeats on consonant chord degrees (0, 2, 4, 6...)
      noteIndex = clamp(
        phrasePos === 0 || phrasePos === 5 ? stepped & ~1 : stepped,
        0,
        scaleFreqs.length - 1
      );
    } else {
      const lyricalMotif = [0, 2, 4, 7, 6, 4, 2, 4] as const;
      noteIndex = (lyricalMotif[phrasePos % lyricalMotif.length] ?? 0) % scaleFreqs.length;
    }
    this.lastMelodyScaleIndex = noteIndex;

    const freq = scaleFreqs[noteIndex];
    if (freq === undefined || !Number.isFinite(freq) || freq <= 0) return;

    const decaySec = activeSlice ? 1.45 + activeSlice.luminance * 0.75 : SHIMMER_DECAY_SEC;
    const endTime = startTime + SHIMMER_ATTACK_SEC + decaySec;

    // Harp / celesta voice: pure fundamental + warm 2nd harmonic + delicate bell 3rd transient
    const sineOsc = ctx.createOscillator();
    sineOsc.type = 'sine';
    sineOsc.frequency.setValueAtTime(freq, startTime);

    const triOsc = ctx.createOscillator();
    triOsc.type = 'triangle';
    triOsc.frequency.setValueAtTime(freq * 2, startTime);

    const bellOsc = ctx.createOscillator();
    bellOsc.type = 'sine';
    bellOsc.frequency.setValueAtTime(freq * 3, startTime);

    const sliceSemanticBoost = activeSlice ? clamp(activeSlice.semanticBoost ?? 0, 0, 0.35) : 0;
    const triMixGain = createGainNode(ctx, 0.14 + sliceSemanticBoost * 0.12);
    const bellMixGain = createGainNode(ctx, MIN_GAIN);
    bellMixGain.gain.setValueAtTime(MIN_GAIN, startTime);
    bellMixGain.gain.exponentialRampToValueAtTime(0.065, startTime + 0.012);
    bellMixGain.gain.exponentialRampToValueAtTime(MIN_GAIN, startTime + 0.22);

    const moteGain = createGainNode(ctx, MIN_GAIN);
    const basePeak = activeSlice
      ? clamp(0.15 + activeSlice.luminance * 0.09 + sliceSemanticBoost * 0.06, 0.14, 0.27)
      : 0.19;
    const peakGain = clamp(basePeak * velocityScale, 0.08, 0.28);

    moteGain.gain.setValueAtTime(MIN_GAIN, startTime);
    moteGain.gain.exponentialRampToValueAtTime(
      peakGain,
      startTime + SHIMMER_ATTACK_SEC
    );
    moteGain.gain.exponentialRampToValueAtTime(MIN_GAIN, endTime);

    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      const panPos = sliceIdx >= 0 && this.spatialSlices.length > 1
        ? clamp(-0.52 + (sliceIdx / (this.spatialSlices.length - 1)) * 1.04, -0.58, 0.58)
        : clamp(Math.sin(phrasePos * 1.1) * 0.38, -0.5, 0.5);
      panner.pan.setValueAtTime(panPos, startTime);
    }

    sineOsc.connect(moteGain);
    triOsc.connect(triMixGain);
    triMixGain.connect(moteGain);
    bellOsc.connect(bellMixGain);
    bellMixGain.connect(moteGain);
    if (panner) {
      moteGain.connect(panner);
      panner.connect(nodes.shimmerInputGain);
    } else {
      moteGain.connect(nodes.shimmerInputGain);
    }

    const voiceEntry: ActiveVoice = {
      oscs: [sineOsc, triOsc, bellOsc],
      gains: [triMixGain, bellMixGain, moteGain],
      panner,
    };
    this.activeMotes.add(voiceEntry);

    let remainingOscs = 3;
    const handleOscEnded = (osc: OscillatorNode): void => {
      safeDisconnect(osc);
      remainingOscs -= 1;
      if (remainingOscs <= 0) {
        safeDisconnect(triMixGain);
        safeDisconnect(bellMixGain);
        safeDisconnect(moteGain);
        safeDisconnect(panner);
        this.activeMotes.delete(voiceEntry);
      }
    };

    sineOsc.onended = () => handleOscEnded(sineOsc);
    triOsc.onended = () => handleOscEnded(triOsc);
    bellOsc.onended = () => handleOscEnded(bellOsc);

    sineOsc.start(startTime);
    triOsc.start(startTime);
    bellOsc.start(startTime);
    sineOsc.stop(endTime);
    triOsc.stop(endTime);
    bellOsc.stop(endTime);
  }

  private getDocumentTarget(): Pick<
    Document,
    'addEventListener' | 'removeEventListener' | 'visibilityState'
  > | null {
    if (this.options.documentTarget) {
      return this.options.documentTarget;
    }
    if (typeof document !== 'undefined') {
      return document;
    }
    return null;
  }

  private isDocumentHidden(): boolean {
    const doc = this.getDocumentTarget();
    return doc?.visibilityState === 'hidden';
  }

  private registerVisibilityListener(): void {
    const doc = this.getDocumentTarget();
    if (!doc || this.registeredDoc === doc) return;
    this.unregisterVisibilityListener();
    doc.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.registeredDoc = doc;
  }

  private unregisterVisibilityListener(): void {
    if (!this.registeredDoc) return;
    this.registeredDoc.removeEventListener(
      'visibilitychange',
      this.handleVisibilityChange
    );
    this.registeredDoc = null;
  }

  private clearSuspendTimeout(): void {
    if (this.suspendTimeout !== null) {
      globalThis.clearTimeout(this.suspendTimeout);
      this.suspendTimeout = null;
    }
  }

  private readonly handleContextStateChange = (): void => {
    const ctx = this.ctx;
    if (!ctx || this.disposed) return;

    const state = ctx.state as string;
    if (state === 'running') {
      this.playing = this.desiredPlaying && !this.isDocumentHidden();
      this.syncShimmerTimer();
    } else if (
      state === 'suspended' ||
      state === 'interrupted' ||
      state === 'closed'
    ) {
      this.playing = false;
      this.stopShimmerTimer();
    }
  };

  private readonly handleVisibilityChange = (): void => {
    const ctx = this.ctx;
    const nodes = this.nodes;
    if (!ctx || !nodes || this.disposed) return;

    if (this.isDocumentHidden()) {
      this.wasPlayingBeforeHide =
        this.wasPlayingBeforeHide || this.playing || this.desiredPlaying;
      this.playing = false;
      this.stopShimmerTimer();
      this.clearSuspendTimeout();

      rampGain(nodes.masterGain.gain, MIN_GAIN, ctx.currentTime, 0.3);

      this.suspendTimeout = globalThis.setTimeout(() => {
        this.suspendTimeout = null;
        void this.finalizeHiddenSuspend(ctx);
      }, HIDE_SUSPEND_DELAY_MS);
    } else {
      this.clearSuspendTimeout();
      if (this.wasPlayingBeforeHide && this.desiredPlaying) {
        this.wasPlayingBeforeHide = false;
        void this.resumeFromVisibility(ctx);
      }
    }
  };

  private async finalizeHiddenSuspend(targetCtx: AudioContext): Promise<void> {
    if (
      this.disposed ||
      this.ctx !== targetCtx ||
      !this.isDocumentHidden()
    ) {
      return;
    }

    if ((targetCtx.state as string) === 'running') {
      try {
        await targetCtx.suspend();
      } catch {
        return;
      }
    }

    if (this.disposed || this.ctx !== targetCtx) {
      return;
    }

    if (!this.isDocumentHidden() && this.desiredPlaying) {
      this.wasPlayingBeforeHide = false;
      await this.resumeFromVisibility(targetCtx);
      return;
    }

    this.playing = false;
    this.stopShimmerTimer();
  }

  private async resumeFromVisibility(targetCtx: AudioContext): Promise<void> {
    if (
      this.disposed ||
      this.ctx !== targetCtx ||
      !this.nodes ||
      !this.desiredPlaying ||
      this.isDocumentHidden()
    ) {
      return;
    }

    if ((targetCtx.state as string) !== 'running') {
      try {
        await targetCtx.resume();
      } catch {
        this.playing = false;
        this.stopShimmerTimer();
        return;
      }
    }

    if (
      this.disposed ||
      this.ctx !== targetCtx ||
      !this.nodes ||
      !this.desiredPlaying ||
      this.isDocumentHidden()
    ) {
      return;
    }

    this.playing = (targetCtx.state as string) === 'running';
    if (this.playing) {
      rampGain(
        this.nodes.masterGain.gain,
        MASTER_TARGET_GAIN,
        targetCtx.currentTime,
        0.35
      );
      this.nextShimmerSpawnSec = targetCtx.currentTime + 0.1;
      this.syncShimmerTimer();
    }
  }
}

export const soundEngine = new SoundEngine();
