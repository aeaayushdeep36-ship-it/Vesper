import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';
import type { AcousticRecipe, SpatialSlice } from '../src/types/postcard.ts';

interface SoundEngineInstance {
  init: (initialRecipe?: AcousticRecipe) => Promise<void>;
  applyRecipe: (recipe: AcousticRecipe) => void;
  setPlayheadPhase: (phase: number) => void;
  dispose: () => Promise<void>;
}

interface SoundEngineModule {
  SoundEngine: new (options?: {
    createContext?: () => AudioContext;
    documentTarget?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
  }) => SoundEngineInstance;
}

class MockParam {
  value: number;
  readonly label: string;
  readonly zeroViolations: number[] = [];
  readonly history: number[] = [];

  constructor(label: string, initial: number) {
    this.label = label;
    this.value = initial;
  }

  private record(val: number): void {
    this.value = val;
    this.history.push(val);
    if (this.label === 'gain' && val <= 0) {
      this.zeroViolations.push(val);
    }
  }

  setValueAtTime(v: number): this {
    this.record(v);
    return this;
  }

  linearRampToValueAtTime(v: number): this {
    this.record(v);
    return this;
  }

  exponentialRampToValueAtTime(v: number): this {
    this.record(v);
    return this;
  }

  setTargetAtTime(v: number): this {
    this.record(v);
    return this;
  }

  cancelScheduledValues(): this {
    return this;
  }
}

class MockNode {
  disconnected = false;
  connect(dest: object): object {
    return dest;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

class MockGain extends MockNode {
  readonly gain = new MockParam('gain', 1);
}

class MockOsc extends MockNode {
  type: OscillatorType = 'sine';
  readonly frequency = new MockParam('frequency', 440);
  readonly detune = new MockParam('detune', 0);
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  stopped = false;
  onended: (() => void) | null = null;

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(when?: number): void {
    this.stopped = true;
    this.stoppedAt = when ?? 0;
  }
}

class MockFilter extends MockNode {
  type: BiquadFilterType = 'lowpass';
  readonly frequency = new MockParam('frequency', 1000);
  readonly Q = new MockParam('Q', 1);
}

class MockPanner extends MockNode {
  readonly pan = new MockParam('pan', 0);
}

class MockDelay extends MockNode {
  readonly delayTime = new MockParam('delayTime', 0);
}

class MockBufferSource extends MockNode {
  buffer: AudioBuffer | null = null;
  loop = false;
  start(): void {}
  stop(): void {}
}

class MockConvolver extends MockNode {
  buffer: AudioBuffer | null = null;
}

class MockCompressor extends MockNode {
  readonly threshold = new MockParam('threshold', -18);
  readonly knee = new MockParam('knee', 18);
  readonly ratio = new MockParam('ratio', 4);
  readonly attack = new MockParam('attack', 0.005);
  readonly release = new MockParam('release', 0.25);
}

class MockAnalyser extends MockNode {
  fftSize = 256;
  getByteTimeDomainData(target: Uint8Array): void {
    target.fill(128);
  }
}

class MockContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  readonly sampleRate = 48000;
  readonly destination = new MockNode();
  onstatechange: (() => void) | null = null;

  readonly gains: MockGain[] = [];
  readonly oscs: MockOsc[] = [];
  readonly filters: MockFilter[] = [];
  readonly panners: MockPanner[] = [];

  createGain(): MockGain {
    const g = new MockGain();
    this.gains.push(g);
    return g;
  }

  createOscillator(): MockOsc {
    const o = new MockOsc();
    this.oscs.push(o);
    return o;
  }

  createBiquadFilter(): MockFilter {
    const f = new MockFilter();
    this.filters.push(f);
    return f;
  }

  createStereoPanner(): MockPanner {
    const p = new MockPanner();
    this.panners.push(p);
    return p;
  }

  createDelay(): MockDelay {
    return new MockDelay();
  }

  createChannelMerger(): MockNode {
    return new MockNode();
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (c: number) => data[c] ?? new Float32Array(length),
      copyFromChannel: () => {},
      copyToChannel: () => {},
    } as unknown as AudioBuffer;
  }

  createBufferSource(): MockBufferSource {
    return new MockBufferSource();
  }

  createConvolver(): MockConvolver {
    return new MockConvolver();
  }

  createDynamicsCompressor(): MockCompressor {
    return new MockCompressor();
  }

  createAnalyser(): MockAnalyser {
    return new MockAnalyser();
  }

  async resume(): Promise<void> {
    this.state = 'running';
  }

  async suspend(): Promise<void> {
    this.state = 'suspended';
  }

  async close(): Promise<void> {
    this.state = 'closed';
  }
}

function makeSlices(): SpatialSlice[] {
  return Array.from({ length: 24 }, (_, i) => ({
    luminance: 0.25 + (i / 23) * 0.65,
    warmth: Math.sin(i * 0.4) * 0.5,
    saturation: 0.45,
    edgeEnergy: (i % 5) * 0.18,
    verticalCentroid: 0.3 + ((i * 3) % 7) * 0.1,
    semanticBoost: i === 10 ? 0.25 : 0,
  }));
}

function makeLowRootRecipe(): AcousticRecipe {
  return {
    mode: 'dorian',
    rootMidi: 45, // Lowest possible root (A2) — previously caused 73 Hz chord mud
    warmth: -0.35,
    brightness: 0.35,
    contrast: 0.5,
    texture: 0.0, // Minimum texture — previously caused 180 Hz engine rumble
    filterCutoffHz: 1400,
    reverbWet: 0.45,
    bpm: 84,
    slices: makeSlices(),
    swatches: [
      { role: 'sub', hex: '#18202C', label: 'Deep Indigo', gain: 0.8, muted: false },
      { role: 'chord', hex: '#3B4D66', label: 'Slate Blue', gain: 0.8, muted: false },
      { role: 'air', hex: '#7B8FA3', label: 'Mist', gain: 0.8, muted: false },
      { role: 'shimmer', hex: '#E4C79B', label: 'Warm Gold', gain: 0.8, muted: false },
    ],
  };
}

describe('Audio engine musicality & anti-rumble guarantees', () => {
  after(async () => {
    await closeLoader();
  });

  it('keeps air bandpass filters above 900 Hz even at zero texture/edgeEnergy (no engine rumble)', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const ctx = new MockContext();
    const engine = new SoundEngine({
      createContext: () => ctx as unknown as AudioContext,
      documentTarget: {
        visibilityState: 'visible',
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });

    await engine.init(makeLowRootRecipe());
    engine.setPlayheadPhase(0.05);

    const bandpassFilters = ctx.filters.filter((f) => f.type === 'bandpass');
    assert.ok(bandpassFilters.length >= 2, 'Expected at least 2 air bandpass filters');
    for (const bp of bandpassFilters) {
      assert.ok(
        bp.frequency.value >= 900,
        `Air bandpass frequency ${bp.frequency.value} Hz dropped into engine-rumble band (<900 Hz)`
      );
      for (const freq of bp.frequency.history) {
        assert.ok(
          freq >= 900,
          `Air bandpass scheduled ${freq} Hz in low-mid rumble range (<900 Hz)`
        );
      }
    }

    await engine.dispose();
  });

  it('lifts low rootMidi chord voices into clear felt-piano register and triggers rolled chords + melody with zero <=0 gains', async () => {
    const { SoundEngine } = await loadSrcModule<SoundEngineModule>('/src/audio/soundEngine.ts');
    const ctx = new MockContext();
    const engine = new SoundEngine({
      createContext: () => ctx as unknown as AudioContext,
      documentTarget: {
        visibilityState: 'visible',
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });

    await engine.init(makeLowRootRecipe());

    // Initial build creates 7 continuous oscs (2 sub + 4 chord + 1 air LFO)
    // plus 8 felt-piano strum oscs (4 fundamental + 4 hammer overtone) on play start = 15
    assert.ok(
      ctx.oscs.length >= 15,
      `Expected rolled felt-piano chord voices on init (got ${ctx.oscs.length} oscs)`
    );

    // Check chord pad oscillators (indices 2..5) are lifted >= 180 Hz even for rootMidi = 45
    for (let i = 2; i <= 5; i++) {
      const chordOsc = ctx.oscs[i];
      assert.ok(chordOsc, `Missing chord oscillator ${i}`);
      assert.ok(
        chordOsc.frequency.value >= 180,
        `Chord osc ${i} at ${chordOsc.frequency.value} Hz is too low/muddy for rootMidi=45`
      );
    }

    // Check sub-bass oscillators (indices 0..1) stay in warm audible bass (>= 70 Hz)
    assert.ok(
      (ctx.oscs[0]?.frequency.value ?? 0) >= 70,
      `Sub oscillator at ${ctx.oscs[0]?.frequency.value} Hz is too sub-rumble`
    );

    // Advance into bar 2 (Dorian -7 interval) and verify chord stays >= 140 Hz and triggers another felt chord
    const oscsBeforeBar2 = ctx.oscs.length;
    ctx.currentTime = 3.0;
    engine.setPlayheadPhase(0.32);
    assert.ok(
      ctx.oscs.length >= oscsBeforeBar2 + 8,
      'Expected bar 2 transition to trigger a fresh 4-note felt-piano strum'
    );
    for (let i = 2; i <= 5; i++) {
      assert.ok(
        (ctx.oscs[i]?.frequency.value ?? 0) >= 140,
        `Bar 2 Dorian chord osc ${i} dropped to ${ctx.oscs[i]?.frequency.value} Hz`
      );
    }

    // Advance time & let shimmer melody sequencer fire at least once
    ctx.currentTime = 4.0;
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.ok(
      ctx.oscs.length > oscsBeforeBar2 + 8,
      'Expected BPM-synced melody sequencer to spawn celesta/harp note voices'
    );

    // Verify ZERO <= 0 gain assignments anywhere across all GainNodes
    const totalZeroViolations = ctx.gains.reduce(
      (acc, g) => acc + g.gain.zeroViolations.length,
      0
    );
    assert.equal(totalZeroViolations, 0, 'Found <= 0 gain assignment in GainNodes');

    await engine.dispose();

    // Verify every spawned one-shot oscillator was stopped and disconnected on dispose
    for (let i = 7; i < ctx.oscs.length; i++) {
      const voiceOsc = ctx.oscs[i];
      assert.ok(voiceOsc?.stopped, `Spawned voice osc ${i} was not stopped on dispose`);
      assert.ok(voiceOsc?.disconnected, `Spawned voice osc ${i} was not disconnected on dispose`);
    }
  });
});
