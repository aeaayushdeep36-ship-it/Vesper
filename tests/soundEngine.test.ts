import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';
import type { AcousticRecipe, StemRole } from '../src/types/postcard.ts';

type StemVolumes = Record<StemRole, number>;

interface SoundEngineOptions {
  createContext?: () => AudioContext;
  windowTarget?: EventTarget;
  documentTarget?: Document;
}

interface SoundEngineInstance {
  init: (initialRecipe?: AcousticRecipe) => Promise<void>;
  isInitialized: () => boolean;
  isPlaying: () => boolean;
  applyRecipe: (recipe: AcousticRecipe) => void;
  morphRecipes: (from: AcousticRecipe, to: AcousticRecipe, t: number) => void;
  setStemGain: (role: StemRole, gain: number) => void;
  setStemMuted: (role: StemRole, muted: boolean) => void;
  soloStem: (role: StemRole | null) => void;
  getStemVolumes: () => StemVolumes;
  getMutedStems: () => Record<StemRole, boolean>;
  getWaveformData: (target: Uint8Array<ArrayBuffer>) => boolean;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  dispose: () => Promise<void>;
}

interface SoundEngineModule {
  SoundEngine: new (options?: SoundEngineOptions) => SoundEngineInstance;
  soundEngine: SoundEngineInstance;
}

interface ParamEvent {
  method: 'setValue' | 'setValueAtTime' | 'linearRampToValueAtTime' | 'exponentialRampToValueAtTime' | 'setTargetAtTime';
  value: number;
  time?: number;
  timeConstant?: number;
}

class MockAudioParam {
  readonly events: ParamEvent[] = [];
  readonly zeroAssignments: number[] = [];
  readonly label: string;
  private _value: number;

  constructor(label: string, initialValue: number) {
    this.label = label;
    this._value = initialValue;
  }

  get value(): number {
    return this._value;
  }

  set value(next: number) {
    this._value = next;
    this.events.push({ method: 'setValue', value: next });
    if (this.label === 'gain' && next <= 0) {
      this.zeroAssignments.push(next);
    }
  }

  setValueAtTime(value: number, startTime: number): this {
    this._value = value;
    this.events.push({ method: 'setValueAtTime', value, time: startTime });
    if (this.label === 'gain' && value <= 0) {
      this.zeroAssignments.push(value);
    }
    return this;
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    this._value = value;
    this.events.push({ method: 'linearRampToValueAtTime', value, time: endTime });
    if (this.label === 'gain' && value <= 0) {
      this.zeroAssignments.push(value);
    }
    return this;
  }

  exponentialRampToValueAtTime(value: number, endTime: number): this {
    this._value = value;
    this.events.push({ method: 'exponentialRampToValueAtTime', value, time: endTime });
    if (this.label === 'gain' && value <= 0) {
      this.zeroAssignments.push(value);
    }
    return this;
  }

  setTargetAtTime(target: number, startTime: number, timeConstant: number): this {
    this._value = target;
    this.events.push({ method: 'setTargetAtTime', value: target, time: startTime, timeConstant });
    if (this.label === 'gain' && target <= 0) {
      this.zeroAssignments.push(target);
    }
    return this;
  }

  cancelScheduledValues(): this {
    return this;
  }
}

class MockAudioNode {
  readonly connections = new Set<object>();
  disconnected = false;

  connect(destination: object): object {
    this.connections.add(destination);
    return destination;
  }

  disconnect(): void {
    this.connections.clear();
    this.disconnected = true;
  }
}

class MockGainNode extends MockAudioNode {
  readonly gain = new MockAudioParam('gain', 1);
}

class MockOscillatorNode extends MockAudioNode {
  type: OscillatorType = 'sine';
  readonly frequency = new MockAudioParam('frequency', 440);
  readonly detune = new MockAudioParam('detune', 0);
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  stopTime: number | undefined;

  start(): void {
    this.started = true;
  }

  stop(when?: number): void {
    this.stopped = true;
    this.stopTime = when;
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  type: BiquadFilterType = 'lowpass';
  readonly frequency = new MockAudioParam('frequency', 350);
  readonly Q = new MockAudioParam('Q', 1);
  readonly gain = new MockAudioParam('filterGain', 0);
}

class MockDelayNode extends MockAudioNode {
  readonly delayTime = new MockAudioParam('delayTime', 0);
}

class MockConvolverNode extends MockAudioNode {
  buffer: AudioBuffer | null = null;
  normalize = true;
}

class MockDynamicsCompressorNode extends MockAudioNode {
  readonly threshold = new MockAudioParam('threshold', -24);
  readonly knee = new MockAudioParam('knee', 30);
  readonly ratio = new MockAudioParam('ratio', 12);
  readonly attack = new MockAudioParam('attack', 0.003);
  readonly release = new MockAudioParam('release', 0.25);
}

class MockAnalyserNode extends MockAudioNode {
  fftSize = 2048;
  get frequencyBinCount(): number {
    return this.fftSize / 2;
  }
  getByteTimeDomainData(array: Uint8Array): void {
    for (let i = 0; i < array.length; i++) {
      array[i] = 128 + ((i * 7) % 32) - 16;
    }
  }
}

class MockStereoPannerNode extends MockAudioNode {
  readonly pan = new MockAudioParam('pan', 0);
}

class MockAudioBufferSourceNode extends MockAudioNode {
  buffer: AudioBuffer | null = null;
  loop = false;
  onended: (() => void) | null = null;
  started = false;
  stopped = false;

  start(): void {
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
  }
}

function createMockAudioHarness(options?: { rejectNextResume?: boolean }) {
  const gains: MockGainNode[] = [];
  const oscillators: MockOscillatorNode[] = [];
  const filters: MockBiquadFilterNode[] = [];
  const delays: MockDelayNode[] = [];
  const convolvers: MockConvolverNode[] = [];
  const compressors: MockDynamicsCompressorNode[] = [];
  const analysers: MockAnalyserNode[] = [];
  const panners: MockStereoPannerNode[] = [];
  const bufferSources: MockAudioBufferSourceNode[] = [];

  let resumeCalls = 0;
  let suspendCalls = 0;
  let closeCalls = 0;
  let rejectResumeOnce = options?.rejectNextResume ?? false;
  let deferNextSuspend = false;
  let resolvePendingSuspend: (() => void) | null = null;

  const destination = new MockAudioNode();

  const ctx = {
    sampleRate: 48000,
    currentTime: 1.0,
    state: 'suspended' as AudioContextState,
    destination,
    onstatechange: null as (() => void) | null,
    createGain(): MockGainNode {
      const node = new MockGainNode();
      gains.push(node);
      return node;
    },
    createOscillator(): MockOscillatorNode {
      const node = new MockOscillatorNode();
      oscillators.push(node);
      return node;
    },
    createBiquadFilter(): MockBiquadFilterNode {
      const node = new MockBiquadFilterNode();
      filters.push(node);
      return node;
    },
    createDelay(): MockDelayNode {
      const node = new MockDelayNode();
      delays.push(node);
      return node;
    },
    createConvolver(): MockConvolverNode {
      const node = new MockConvolverNode();
      convolvers.push(node);
      return node;
    },
    createDynamicsCompressor(): MockDynamicsCompressorNode {
      const node = new MockDynamicsCompressorNode();
      compressors.push(node);
      return node;
    },
    createAnalyser(): MockAnalyserNode {
      const node = new MockAnalyserNode();
      analysers.push(node);
      return node;
    },
    createStereoPanner(): MockStereoPannerNode {
      const node = new MockStereoPannerNode();
      panners.push(node);
      return node;
    },
    createBufferSource(): MockAudioBufferSourceNode {
      const node = new MockAudioBufferSourceNode();
      bufferSources.push(node);
      return node;
    },
    createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBuffer {
      const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      return {
        numberOfChannels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData(channel: number): Float32Array {
          return channels[channel]!;
        },
        copyToChannel(source: Float32Array, channelNumber: number): void {
          channels[channelNumber]!.set(source);
        },
        copyFromChannel(destinationArray: Float32Array, channelNumber: number): void {
          destinationArray.set(channels[channelNumber]!);
        },
      } as unknown as AudioBuffer;
    },
    async resume(): Promise<void> {
      resumeCalls += 1;
      if (rejectResumeOnce) {
        rejectResumeOnce = false;
        throw new Error('NotAllowedError: AudioContext resume blocked');
      }
      this.state = 'running';
      this.onstatechange?.();
    },
    async suspend(): Promise<void> {
      suspendCalls += 1;
      if (deferNextSuspend) {
        deferNextSuspend = false;
        await new Promise<void>((resolve) => {
          resolvePendingSuspend = () => {
            this.state = 'suspended';
            this.onstatechange?.();
            resolve();
          };
        });
        return;
      }
      this.state = 'suspended';
      this.onstatechange?.();
    },
    async close(): Promise<void> {
      closeCalls += 1;
      this.state = 'closed';
      this.onstatechange?.();
    },
  };

  const windowTarget = new EventTarget();
  const docTarget = new EventTarget();
  let hidden = false;
  const documentTarget = Object.defineProperties(docTarget, {
    hidden: {
      enumerable: true,
      get(): boolean {
        return hidden;
      },
    },
    visibilityState: {
      enumerable: true,
      get(): DocumentVisibilityState {
        return hidden ? 'hidden' : 'visible';
      },
    },
  }) as unknown as Document;

  const setDocumentHidden = (nextHidden: boolean): void => {
    hidden = nextHidden;
    docTarget.dispatchEvent(new Event('visibilitychange'));
  };

  const setRejectNextResume = (flag: boolean): void => {
    rejectResumeOnce = flag;
  };

  const setDeferNextSuspend = (flag: boolean): void => {
    deferNextSuspend = flag;
  };

  const resolveDeferredSuspend = (): void => {
    const resolve = resolvePendingSuspend;
    resolvePendingSuspend = null;
    resolve?.();
  };

  return {
    ctx: ctx as unknown as AudioContext,
    rawCtx: ctx,
    windowTarget,
    documentTarget,
    setDocumentHidden,
    setRejectNextResume,
    setDeferNextSuspend,
    resolveDeferredSuspend,
    nodes: {
      gains,
      oscillators,
      filters,
      delays,
      convolvers,
      compressors,
      analysers,
      panners,
      bufferSources,
    },
    counts: {
      get resumeCalls() {
        return resumeCalls;
      },
      get suspendCalls() {
        return suspendCalls;
      },
      get closeCalls() {
        return closeCalls;
      },
    },
  };
}

const RECIPE_A: AcousticRecipe = {
  mode: 'dorian',
  rootMidi: 50,
  warmth: -0.35,
  brightness: 0.35,
  contrast: 0.45,
  texture: 0.65,
  filterCutoffHz: 980,
  reverbWet: 0.58,
  swatches: [
    { role: 'sub', hex: '#141B29', label: 'Deep Indigo', gain: 0.84, muted: false },
    { role: 'chord', hex: '#2D4159', label: 'Slate Blue', gain: 0.72, muted: false },
    { role: 'air', hex: '#637C94', label: 'Misty Steel', gain: 0.64, muted: false },
    { role: 'shimmer', hex: '#C6D4E1', label: 'Rain Highlight', gain: 0.54, muted: false },
  ],
};

const RECIPE_B: AcousticRecipe = {
  mode: 'lydian',
  rootMidi: 53,
  warmth: 0.48,
  brightness: 0.78,
  contrast: 0.32,
  texture: 0.14,
  filterCutoffHz: 1960,
  reverbWet: 0.42,
  swatches: [
    { role: 'sub', hex: '#2B1B12', label: 'Amber Umber', gain: 0.80, muted: false },
    { role: 'chord', hex: '#7A4824', label: 'Copper Glow', gain: 0.76, muted: false },
    { role: 'air', hex: '#C78542', label: 'Honey Horizon', gain: 0.60, muted: false },
    { role: 'shimmer', hex: '#F3D19C', label: 'Sunlit Gold', gain: 0.58, muted: false },
  ],
};

after(async () => {
  await closeLoader();
});

describe('src/audio/soundEngine.ts', () => {
  it('does not instantiate AudioContext on module import', async () => {
    let globalAudioContextConstructions = 0;
    const prevAudioContext = (globalThis as Record<string, unknown>).AudioContext;
    (globalThis as Record<string, unknown>).AudioContext = class {
      constructor() {
        globalAudioContextConstructions += 1;
      }
    };

    try {
      const mod = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
      assert.equal(globalAudioContextConstructions, 0);
      assert.equal(mod.soundEngine.isInitialized(), false);
      assert.equal(mod.soundEngine.isPlaying(), false);
    } finally {
      if (prevAudioContext === undefined) {
        delete (globalThis as Record<string, unknown>).AudioContext;
      } else {
        (globalThis as Record<string, unknown>).AudioContext = prevAudioContext;
      }
    }
  });

  it('retains pre-init recipe/gain/mute/solo state and enforces concurrent init() idempotency', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const harness = createMockAudioHarness();
    let contextCreations = 0;

    const engine = new SoundEngine({
      createContext: () => {
        contextCreations += 1;
        return harness.ctx;
      },
      windowTarget: harness.windowTarget,
      documentTarget: harness.documentTarget,
    });

    try {
      engine.applyRecipe(RECIPE_A);
      engine.setStemGain('sub', 0.91);
      engine.setStemMuted('air', true);
      engine.soloStem('chord');

      assert.equal(engine.isInitialized(), false);
      assert.deepEqual(engine.getMutedStems(), {
        sub: true,
        chord: false,
        air: true,
        shimmer: true,
      });

      await Promise.all([engine.init(), engine.init()]);

      assert.equal(contextCreations, 1);
      assert.equal(engine.isInitialized(), true);
      assert.equal(engine.isPlaying(), true);
      assert.ok(Math.abs(engine.getStemVolumes().sub - 0.91) < 1e-6);

      engine.soloStem(null);
      assert.deepEqual(engine.getMutedStems(), {
        sub: false,
        chord: false,
        air: true,
        shimmer: false,
      });
    } finally {
      await engine.dispose();
    }
  });

  it('builds 4-stem DSP graph topology with zero direct gain=0 mutations and valid node parameters', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const harness = createMockAudioHarness();
    const engine = new SoundEngine({
      createContext: () => harness.ctx,
      windowTarget: harness.windowTarget,
      documentTarget: harness.documentTarget,
    });

    try {
      await engine.init(RECIPE_A);

      // ConvolverNode with 2-channel 3.5s reverb IR
      assert.equal(harness.nodes.convolvers.length, 1);
      const convolver = harness.nodes.convolvers[0]!;
      assert.ok(convolver.buffer !== null);
      assert.equal(convolver.buffer.numberOfChannels, 2);
      assert.equal(convolver.buffer.length, Math.round(48000 * 3.5));

      // Master DynamicsCompressorNode and AnalyserNode
      assert.equal(harness.nodes.compressors.length, 1);
      const compressor = harness.nodes.compressors[0]!;
      assert.equal(compressor.threshold.value, -18);
      assert.equal(compressor.knee.value, 18);
      assert.equal(compressor.ratio.value, 4);
      assert.equal(compressor.attack.value, 0.005);
      assert.equal(compressor.release.value, 0.25);

      assert.equal(harness.nodes.analysers.length, 1);
      assert.equal(harness.nodes.analysers[0]!.fftSize, 256);

      // Ping-pong DelayNodes (0.375s & 0.500s)
      const delayTimes = harness.nodes.delays.map((d) => d.delayTime.value).sort((a, b) => a - b);
      assert.ok(delayTimes.some((t) => Math.abs(t - 0.375) < 1e-6));
      assert.ok(delayTimes.some((t) => Math.abs(t - 0.5) < 1e-6));

      // Parallel bandpass filters on air stem
      const bandpassFilters = harness.nodes.filters.filter((f) => f.type === 'bandpass');
      assert.ok(bandpassFilters.length >= 2);

      // Noise source looping
      assert.ok(harness.nodes.bufferSources.length >= 1);
      assert.equal(harness.nodes.bufferSources[0]!.loop, true);
      assert.equal(harness.nodes.bufferSources[0]!.started, true);

      // Zero direct gain.value <= 0 or ramp target <= 0 across all GainNodes
      engine.setStemGain('sub', 0);
      engine.setStemMuted('chord', true);
      engine.morphRecipes(RECIPE_A, RECIPE_B, 0.5);

      for (const gainNode of harness.nodes.gains) {
        assert.equal(
          gainNode.gain.zeroAssignments.length,
          0,
          `Found zero/non-positive gain assignment: ${JSON.stringify(gainNode.gain.zeroAssignments)}`,
        );
      }
    } finally {
      await engine.dispose();
    }
  });

  it('supports morphRecipes, stem gains/mutes/solo restoration, and zero-allocation getWaveformData', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const harness = createMockAudioHarness();
    const engine = new SoundEngine({
      createContext: () => harness.ctx,
      windowTarget: harness.windowTarget,
      documentTarget: harness.documentTarget,
    });

    const waveform = new Uint8Array(128);
    assert.equal(engine.getWaveformData(waveform), false);

    try {
      await engine.init(RECIPE_A);
      assert.equal(engine.getWaveformData(waveform), true);
      assert.ok(waveform.some((sample) => sample !== 0));

      engine.setStemMuted('shimmer', true);
      engine.morphRecipes(RECIPE_A, RECIPE_B, 0.5);

      // User mute override must survive morphRecipes
      assert.equal(engine.getMutedStems().shimmer, true);

      const volumes = engine.getStemVolumes();
      const expectedSubGain = (RECIPE_A.swatches[0].gain + RECIPE_B.swatches[0].gain) / 2;
      assert.ok(Math.abs(volumes.sub - expectedSubGain) < 1e-6);

      engine.setStemGain('air', 1.5); // clamps to 1
      assert.equal(engine.getStemVolumes().air, 1);
      engine.setStemGain('air', -0.4); // clamps to 0
      assert.equal(engine.getStemVolumes().air, 0);

      // Solo and restore
      engine.soloStem('sub');
      assert.deepEqual(engine.getMutedStems(), {
        sub: false,
        chord: true,
        air: true,
        shimmer: true,
      });
      engine.soloStem(null);
      assert.deepEqual(engine.getMutedStems(), {
        sub: false,
        chord: false,
        air: false,
        shimmer: true,
      });
    } finally {
      await engine.dispose();
    }
  });

  it('handles visibilitychange suspend/resume, resume() rejection safety, and dispose() cleanup', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const harness = createMockAudioHarness();
    const engine = new SoundEngine({
      createContext: () => harness.ctx,
      windowTarget: harness.windowTarget,
      documentTarget: harness.documentTarget,
    });

    try {
      await engine.init(RECIPE_A);
      assert.equal(engine.isPlaying(), true);

      // Hide tab -> ramps down and schedules suspend
      harness.setDocumentHidden(true);
      const deadline = Date.now() + 700;
      while (harness.counts.suspendCalls === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(harness.counts.suspendCalls >= 1);
      assert.equal(engine.isPlaying(), false);

      // Rejecting ctx.resume() must not cause unhandled rejection
      harness.setRejectNextResume(true);
      harness.setDocumentHidden(false);
      await new Promise((resolve) => setTimeout(resolve, 30));

      // Next explicit resume succeeds
      await engine.resume();
      assert.equal(engine.isPlaying(), true);

      await engine.pause();
      assert.equal(engine.isPlaying(), false);
    } finally {
      await engine.dispose();
    }

    assert.equal(harness.counts.closeCalls, 1);
    assert.equal(engine.isInitialized(), false);
    assert.equal(engine.isPlaying(), false);
    assert.equal(harness.rawCtx.onstatechange, null);

    // Every started oscillator and buffer source must have been stopped
    for (const osc of harness.nodes.oscillators) {
      if (osc.started) {
        assert.equal(osc.stopped, true);
      }
    }
    for (const src of harness.nodes.bufferSources) {
      if (src.started) {
        assert.equal(src.stopped, true);
      }
    }
  });

  it('recovers cleanly when visibility restores before a pending ctx.suspend() promise settles', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const harness = createMockAudioHarness();
    const engine = new SoundEngine({
      createContext: () => harness.ctx,
      windowTarget: harness.windowTarget,
      documentTarget: harness.documentTarget,
    });

    try {
      await engine.init(RECIPE_A);
      const resumeCallsAfterInit = harness.counts.resumeCalls;
      assert.equal(harness.rawCtx.state, 'running');
      assert.equal(engine.isPlaying(), true);

      harness.setDeferNextSuspend(true);
      harness.setDocumentHidden(true);

      const suspendStartDeadline = Date.now() + 700;
      while (harness.counts.suspendCalls === 0 && Date.now() < suspendStartDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(harness.counts.suspendCalls, 1);
      assert.equal(harness.rawCtx.state, 'running');

      // Restore visibility while ctx.suspend() is still pending
      harness.setDocumentHidden(false);
      assert.equal(harness.counts.resumeCalls, resumeCallsAfterInit);

      // Now settle ctx.suspend() -> transitions to 'suspended', engine must resume
      harness.resolveDeferredSuspend();
      const resumeDeadline = Date.now() + 500;
      while (
        (harness.counts.resumeCalls <= resumeCallsAfterInit || harness.rawCtx.state !== 'running') &&
        Date.now() < resumeDeadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      assert.ok(harness.counts.resumeCalls > resumeCallsAfterInit);
      assert.equal(harness.rawCtx.state, 'running');
      assert.equal(engine.isPlaying(), true);
    } finally {
      await engine.dispose();
    }
  });

  it('clears stale solo snapshot when setStemMuted breaks solo before re-soloing another stem', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const harness = createMockAudioHarness();
    const engine = new SoundEngine({
      createContext: () => harness.ctx,
      windowTarget: harness.windowTarget,
      documentTarget: harness.documentTarget,
    });

    try {
      await engine.init(RECIPE_A);

      engine.soloStem('sub');
      assert.equal(engine.getMutedStems().air, true);

      // Break solo by explicitly unmuting air; stale snapshot must be cleared
      engine.setStemMuted('air', false);
      assert.equal(engine.getMutedStems().air, false);

      // Re-solo chord -> captures fresh snapshot { sub: false, chord: true, air: false, shimmer: true }
      engine.soloStem('chord');
      assert.equal(engine.getMutedStems().air, true);

      engine.soloStem(null);
      assert.deepEqual(engine.getMutedStems(), {
        sub: false,
        chord: true,
        air: false,
        shimmer: true,
      });
    } finally {
      await engine.dispose();
    }
  });
});
