import assert from 'node:assert/strict';
import { after, afterEach, describe, it } from 'node:test';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';
import type { AcousticRecipe } from '../src/types/postcard.ts';
import { DARKROOM_STEMS } from '../src/constants/acts.ts';

interface WavExportModule {
  renderRecipeToWav: (
    recipe: AcousticRecipe,
    durationSec?: number,
    sampleRate?: number
  ) => Promise<Blob>;
}

class MockParam {
  value = 0;
  readonly events: Array<{ op: string; value: number; time: number }> = [];

  setValueAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ op: 'set', value, time });
  }
  exponentialRampToValueAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ op: 'exp', value, time });
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ op: 'lin', value, time });
  }
  setTargetAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ op: 'target', value, time });
  }
}

class MockNode {
  readonly kind: string;
  readonly targets: unknown[] = [];

  constructor(kind: string) {
    this.kind = kind;
  }

  connect(dest: unknown): void {
    this.targets.push(dest);
  }
  disconnect(): void {
    // no-op
  }
}

class MockGainNode extends MockNode {
  gain = new MockParam();
  constructor() {
    super('gain');
  }
}

class MockBiquadFilterNode extends MockNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new MockParam();
  Q = new MockParam();
  constructor() {
    super('biquad');
  }
}

class MockOscillatorNode extends MockNode {
  type: OscillatorType = 'sine';
  frequency = new MockParam();
  detune = new MockParam();
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  constructor() {
    super('osc');
  }
  start(when = 0): void {
    this.startedAt = when;
  }
  stop(when = 0): void {
    this.stoppedAt = when;
  }
}

class MockBufferSourceNode extends MockNode {
  buffer: MockAudioBuffer | null = null;
  loop = false;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  constructor() {
    super('bufferSource');
  }
  start(when = 0): void {
    this.startedAt = when;
  }
  stop(when = 0): void {
    this.stoppedAt = when;
  }
}

class MockStereoPannerNode extends MockNode {
  pan = new MockParam();
  constructor() {
    super('panner');
  }
}

class MockConvolverNode extends MockNode {
  buffer: MockAudioBuffer | null = null;
  constructor() {
    super('convolver');
  }
}

class MockCompressorNode extends MockNode {
  threshold = new MockParam();
  knee = new MockParam();
  ratio = new MockParam();
  constructor() {
    super('compressor');
  }
}

class MockAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  private readonly channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel] ?? new Float32Array(this.length);
  }
}

interface CapturedGraph {
  gains: MockGainNode[];
  filters: MockBiquadFilterNode[];
  bufferSources: MockBufferSourceNode[];
  panners: MockStereoPannerNode[];
  convolvers: MockConvolverNode[];
  oscillators: MockOscillatorNode[];
}

let lastGraph: CapturedGraph | null = null;

class MockOfflineAudioContext {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly destination = new MockNode('destination');
  readonly graph: CapturedGraph = {
    gains: [],
    filters: [],
    bufferSources: [],
    panners: [],
    convolvers: [],
    oscillators: [],
  };

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    lastGraph = this.graph;
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate) as unknown as AudioBuffer;
  }
  createGain(): GainNode {
    const n = new MockGainNode();
    this.graph.gains.push(n);
    return n as unknown as GainNode;
  }
  createBiquadFilter(): BiquadFilterNode {
    const n = new MockBiquadFilterNode();
    this.graph.filters.push(n);
    return n as unknown as BiquadFilterNode;
  }
  createOscillator(): OscillatorNode {
    const n = new MockOscillatorNode();
    this.graph.oscillators.push(n);
    return n as unknown as OscillatorNode;
  }
  createBufferSource(): AudioBufferSourceNode {
    const n = new MockBufferSourceNode();
    this.graph.bufferSources.push(n);
    return n as unknown as AudioBufferSourceNode;
  }
  createStereoPanner(): StereoPannerNode {
    const n = new MockStereoPannerNode();
    this.graph.panners.push(n);
    return n as unknown as StereoPannerNode;
  }
  createConvolver(): ConvolverNode {
    const n = new MockConvolverNode();
    this.graph.convolvers.push(n);
    return n as unknown as ConvolverNode;
  }
  createDynamicsCompressor(): DynamicsCompressorNode {
    return new MockCompressorNode() as unknown as DynamicsCompressorNode;
  }
  async startRendering(): Promise<AudioBuffer> {
    const buf = new MockAudioBuffer(2, Math.min(this.length, 256), this.sampleRate);
    buf.getChannelData(0).fill(0.1);
    buf.getChannelData(1).fill(-0.1);
    return buf as unknown as AudioBuffer;
  }
}

function makeBaseRecipe(overrides: Partial<AcousticRecipe> = {}): AcousticRecipe {
  return {
    mode: 'dorian',
    rootMidi: 50,
    warmth: -0.1,
    brightness: 0.55,
    contrast: 0.45,
    texture: 0.4,
    filterCutoffHz: 1400,
    reverbWet: 0.5,
    bpm: 76,
    lens: 'natural',
    swatches: [
      { role: 'sub', hex: '#141820', label: 'Sub', gain: 0.85, muted: false },
      { role: 'chord', hex: '#2D3A4A', label: 'Chord', gain: 0.75, muted: false },
      { role: 'air', hex: '#5D7082', label: 'Air', gain: 0.65, muted: false },
      { role: 'shimmer', hex: '#B99F7D', label: 'Shimmer', gain: 0.55, muted: false },
    ],
    ...overrides,
  };
}

const originalOffline = (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext;

describe('renderRecipeToWav parity with live SoundEngine (F1–F4)', async () => {
  const { renderRecipeToWav } = await loadSrcModule<WavExportModule>('/src/audio/wavExport.ts');

  afterEach(() => {
    lastGraph = null;
    (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext = originalOffline;
  });

  after(closeLoader);

  it('F1: renders Stem 3 (Air) with dual >=950Hz bandpass filters and omits it when muted', async () => {
    (globalThis as { OfflineAudioContext: unknown }).OfflineAudioContext = MockOfflineAudioContext;

    const blob = await renderRecipeToWav(makeBaseRecipe(), 4, 22050);
    assert.equal(blob.type, 'audio/wav');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...bytes.slice(8, 12)), 'WAVE');

    assert.ok(lastGraph);
    assert.equal(lastGraph.bufferSources.length, 1);
    assert.equal(lastGraph.bufferSources[0]?.loop, true);
    const bandpasses = lastGraph.filters.filter((f) => f.type === 'bandpass');
    assert.equal(bandpasses.length, 2);
    for (const bp of bandpasses) {
      assert.ok(bp.frequency.value >= 950, `Expected Air bandpass >= 950 Hz, got ${bp.frequency.value}`);
    }

    // Now mute Air and verify no noise buffer source or bandpass filters are created
    const mutedRecipe = makeBaseRecipe();
    mutedRecipe.swatches = [
      mutedRecipe.swatches[0],
      mutedRecipe.swatches[1],
      { ...mutedRecipe.swatches[2], muted: true },
      mutedRecipe.swatches[3],
    ];
    await renderRecipeToWav(mutedRecipe, 4, 22050);
    assert.ok(lastGraph);
    assert.equal(lastGraph.bufferSources.length, 0);
    assert.equal(lastGraph.filters.filter((f) => f.type === 'bandpass').length, 0);
  });

  it('F2: applies acoustic lens transforms (nocturne vs natural vs prism) to cutoff and reverb', async () => {
    (globalThis as { OfflineAudioContext: unknown }).OfflineAudioContext = MockOfflineAudioContext;

    const inspectLens = async (lens: 'natural' | 'nocturne' | 'prism') => {
      await renderRecipeToWav(makeBaseRecipe({ lens }), 4, 22050);
      assert.ok(lastGraph);
      const lowpass = lastGraph.filters.find((f) => f.type === 'lowpass');
      assert.ok(lowpass);
      const convolver = lastGraph.convolvers[0];
      assert.ok(convolver);
      const wetGain = convolver.targets[0] as MockGainNode;
      assert.ok(wetGain);
      return { cutoff: lowpass.frequency.value, wet: wetGain.gain.value };
    };

    const nat = await inspectLens('natural');
    const noc = await inspectLens('nocturne');
    const pri = await inspectLens('prism');

    assert.ok(noc.cutoff < nat.cutoff, `Nocturne cutoff (${noc.cutoff}) should be < Natural (${nat.cutoff})`);
    assert.ok(pri.cutoff > nat.cutoff, `Prism cutoff (${pri.cutoff}) should be > Natural (${nat.cutoff})`);
    assert.ok(noc.wet > nat.wet, `Nocturne wet (${noc.wet}) should be > Natural (${nat.wet})`);
    assert.ok(pri.wet < nat.wet, `Prism wet (${pri.wet}) should be < Natural (${pri.wet})`);
  });

  it('F4: routes stems through 0.62 reverbSendGain instead of connecting directly to convolver', async () => {
    (globalThis as { OfflineAudioContext: unknown }).OfflineAudioContext = MockOfflineAudioContext;

    await renderRecipeToWav(makeBaseRecipe(), 4, 22050);
    assert.ok(lastGraph);
    const convolver = lastGraph.convolvers[0];
    assert.ok(convolver);

    const directToConvolver = [
      ...lastGraph.gains,
      ...lastGraph.panners,
      ...lastGraph.filters,
    ].filter((n) => n.targets.includes(convolver));

    assert.equal(directToConvolver.length, 1, 'Only reverbSendGain should connect directly to convolver');
    const sendNode = directToConvolver[0] as MockGainNode;
    assert.equal(sendNode.kind, 'gain');
    assert.ok(Math.abs(sendNode.gain.value - 0.62) < 1e-6);
  });

  it('F3: trims Sub export scale, lifts Shimmer peaks, and aligns UI stem freqTags', async () => {
    (globalThis as { OfflineAudioContext: unknown }).OfflineAudioContext = MockOfflineAudioContext;

    const fullGainRecipe = makeBaseRecipe({
      swatches: [
        { role: 'sub', hex: '#141820', label: 'Sub', gain: 1.0, muted: false },
        { role: 'chord', hex: '#2D3A4A', label: 'Chord', gain: 1.0, muted: true },
        { role: 'air', hex: '#5D7082', label: 'Air', gain: 1.0, muted: true },
        { role: 'shimmer', hex: '#B99F7D', label: 'Shimmer', gain: 1.0, muted: false },
      ],
    });
    await renderRecipeToWav(fullGainRecipe, 4, 22050);
    assert.ok(lastGraph);

    // Sub oscillator connects to subGain
    const subOsc = lastGraph.oscillators[0];
    assert.ok(subOsc);
    const subGain = subOsc.targets[0] as MockGainNode;
    assert.ok(subGain.gain.value <= 0.11, `Expected trimmed Sub gain <= 0.11, got ${subGain.gain.value}`);

    // Shimmer envelopes should peak >= 0.22 at gain=1.0, vel=1.0
    const shimmerPeaks = lastGraph.gains
      .flatMap((g) => g.gain.events)
      .filter((e) => e.op === 'exp' && e.value > 0.2 && e.value < 0.8);
    assert.ok(shimmerPeaks.length > 0, 'Expected lifted Shimmer note peaks >= 0.22');

    // UI stem frequency tags match real DSP bands
    const byRole = Object.fromEntries(DARKROOM_STEMS.map((s) => [s.role, s.freqTag]));
    assert.equal(byRole.sub, '73–165 Hz');
    assert.equal(byRole.air, '1–4 kHz');
    assert.equal(byRole.shimmer, '0.4–4.7 kHz');
  });
});
