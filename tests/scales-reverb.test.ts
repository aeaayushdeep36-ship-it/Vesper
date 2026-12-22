import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';
import type { MusicalMode } from '../src/types/postcard.ts';

interface ScalesModule {
  SCALES_BY_MODE: Record<MusicalMode, readonly number[]>;
  CHORD_VOICINGS_BY_MODE: Record<MusicalMode, readonly [number, number, number, number]>;
  MODE_DISPLAY_LABELS: Record<MusicalMode, string>;
  SCENE_DISPLAY_LABEL_TO_MODE: Record<string, MusicalMode>;
  resolveSceneDisplayMode: (label: string) => MusicalMode;
  midiToFreq: (midi: number) => number;
  midiToNoteName: (midi: number) => string;
  getSubFrequency: (rootMidi: number) => number;
  getChordFrequencies: (rootMidi: number, mode: MusicalMode) => [number, number, number, number];
  getScaleFrequencies: (rootMidi: number, mode: MusicalMode, octaves?: number) => number[];
  hueToRootMidi: (hueDeg: number) => number;
  formatKeySignature: (rootMidi: number, mode: MusicalMode) => string;
}

interface ReverbSamples {
  left: Float32Array;
  right: Float32Array;
  length: number;
}

interface ReverbIRModule {
  DEFAULT_REVERB_DURATION_SEC: number;
  DEFAULT_REVERB_DECAY: number;
  generateStereoReverbSamples: (
    sampleRate: number,
    durationSec?: number,
    decay?: number,
  ) => ReverbSamples;
  createReverbIR: (
    ctx: BaseAudioContext,
    options?: { durationSec?: number; decay?: number },
  ) => AudioBuffer;
}

const CANONICAL_MODES: readonly MusicalMode[] = ['dorian', 'minor9', 'sus2', 'lydian'];

after(async () => {
  await closeLoader();
});

describe('src/audio/scales.ts', () => {
  let scales: ScalesModule;

  before(async () => {
    scales = await loadSrcModule<ScalesModule>('/src/audio/scales.ts');
  });

  it('defines scale intervals, chord voicings, and display labels for all 4 MusicalMode values', () => {
    assert.deepEqual(Object.keys(scales.SCALES_BY_MODE).sort(), [...CANONICAL_MODES].sort());
    assert.deepEqual(Object.keys(scales.CHORD_VOICINGS_BY_MODE).sort(), [...CANONICAL_MODES].sort());
    assert.deepEqual(Object.keys(scales.MODE_DISPLAY_LABELS).sort(), [...CANONICAL_MODES].sort());

    assert.deepEqual(scales.SCALES_BY_MODE.dorian, [0, 2, 3, 5, 7, 9, 10]);
    assert.deepEqual(scales.SCALES_BY_MODE.minor9, [0, 2, 3, 5, 7, 8, 10]);
    assert.deepEqual(scales.SCALES_BY_MODE.sus2, [0, 2, 5, 7, 9]);
    assert.deepEqual(scales.SCALES_BY_MODE.lydian, [0, 2, 4, 6, 7, 9, 11]);

    assert.deepEqual(scales.CHORD_VOICINGS_BY_MODE.dorian, [0, 3, 7, 10]);
    assert.deepEqual(scales.CHORD_VOICINGS_BY_MODE.minor9, [0, 3, 7, 14]);
    assert.deepEqual(scales.CHORD_VOICINGS_BY_MODE.sus2, [0, 2, 7, 14]);
    assert.deepEqual(scales.CHORD_VOICINGS_BY_MODE.lydian, [0, 4, 11, 14]);

    for (const mode of CANONICAL_MODES) {
      assert.equal(typeof scales.MODE_DISPLAY_LABELS[mode], 'string');
      assert.ok(scales.MODE_DISPLAY_LABELS[mode].length > 0);
    }
  });

  it('maps all 6 README.md scene display labels case-insensitively and throws on unknown labels', () => {
    const expectedMappings: ReadonlyArray<readonly [string, MusicalMode]> = [
      ['D Dorian', 'dorian'],
      ['F Lydian', 'lydian'],
      ['A Minor 9th', 'minor9'],
      ['E Minor 11th', 'minor9'],
      ['C Major 9th', 'lydian'],
      ['G Sus2 / Open 5th', 'sus2'],
    ];

    for (const [label, expectedMode] of expectedMappings) {
      assert.equal(scales.SCENE_DISPLAY_LABEL_TO_MODE[label], expectedMode);
      assert.equal(scales.resolveSceneDisplayMode(label), expectedMode);
      assert.equal(scales.resolveSceneDisplayMode(`  ${label.toLowerCase()}  `), expectedMode);
      assert.equal(scales.resolveSceneDisplayMode(`\t${label.toUpperCase()}\n`), expectedMode);
    }

    assert.throws(() => scales.resolveSceneDisplayMode(''));
    assert.throws(() => scales.resolveSceneDisplayMode('   '));
    assert.throws(() => scales.resolveSceneDisplayMode('B Phrygian Dominant'));
  });

  it('converts MIDI note numbers to frequencies and note names accurately', () => {
    assert.ok(Math.abs(scales.midiToFreq(69) - 440) < 1e-9);
    assert.ok(Math.abs(scales.midiToFreq(45) - 110) < 1e-9);
    assert.ok(Math.abs(scales.midiToFreq(57) - 220) < 1e-9);

    assert.equal(scales.midiToNoteName(50), 'D3');
    assert.equal(scales.midiToNoteName(45), 'A2');
    assert.equal(scales.midiToNoteName(60), 'C4');
    assert.equal(scales.midiToNoteName(48), 'C3');
    assert.equal(scales.midiToNoteName(69), 'A4');
  });

  it('computes sub, chord, and scale frequencies across all modes', () => {
    const rootMidi = 50; // D3
    assert.ok(Math.abs(scales.getSubFrequency(rootMidi) - scales.midiToFreq(38)) < 1e-9);

    for (const mode of CANONICAL_MODES) {
      const chord = scales.getChordFrequencies(rootMidi, mode);
      assert.equal(chord.length, 4);
      const intervals = scales.CHORD_VOICINGS_BY_MODE[mode];
      for (let i = 0; i < 4; i++) {
        const expectedFreq = scales.midiToFreq(rootMidi + intervals[i]!);
        assert.ok(Math.abs(chord[i]! - expectedFreq) < 1e-9);
      }

      const twoOctaves = scales.getScaleFrequencies(rootMidi, mode);
      const oneOctave = scales.getScaleFrequencies(rootMidi, mode, 1);
      const clampedOctave = scales.getScaleFrequencies(rootMidi, mode, 0);

      assert.equal(oneOctave.length, scales.SCALES_BY_MODE[mode].length);
      assert.equal(twoOctaves.length, scales.SCALES_BY_MODE[mode].length * 2);
      assert.deepEqual(clampedOctave, oneOctave);
      assert.ok(Math.abs(twoOctaves[0]! - scales.midiToFreq(rootMidi)) < 1e-9);

      for (let i = 1; i < twoOctaves.length; i++) {
        assert.ok(twoOctaves[i]! > twoOctaves[i - 1]!);
      }
    }
  });

  it('maps hues across [0, 360) plus negative and >= 360 wraps to integers in [45, 60]', () => {
    const sampleHues = [
      0, 15, 30, 45, 90, 120, 180, 210, 270, 330, 359.9,
      -1, -30, -180, -360, -725,
      360, 390, 540, 720, 1085,
    ];

    for (const hue of sampleHues) {
      const midi = scales.hueToRootMidi(hue);
      assert.ok(Number.isInteger(midi), `Expected integer rootMidi for hue=${hue}, got ${midi}`);
      assert.ok(midi >= 45 && midi <= 60, `Expected rootMidi in [45, 60] for hue=${hue}, got ${midi}`);
    }

    assert.equal(scales.hueToRootMidi(-30), scales.hueToRootMidi(330));
    assert.equal(scales.hueToRootMidi(390), scales.hueToRootMidi(30));
    assert.equal(scales.hueToRootMidi(360), scales.hueToRootMidi(0));
  });

  it('formats uppercase key signatures', () => {
    assert.equal(scales.formatKeySignature(50, 'dorian'), 'D DORIAN');
    assert.equal(scales.formatKeySignature(53, 'lydian'), 'F LYDIAN');
    assert.equal(scales.formatKeySignature(57, 'minor9'), 'A MINOR 9TH');
    assert.equal(scales.formatKeySignature(55, 'sus2'), 'G SUS2');
  });
});

describe('src/audio/reverbIR.ts', () => {
  let reverb: ReverbIRModule;

  before(async () => {
    reverb = await loadSrcModule<ReverbIRModule>('/src/audio/reverbIR.ts');
  });

  it('exports default 3.5s duration and generates 168000 finite decorrelated deterministic samples at 48kHz', () => {
    assert.equal(reverb.DEFAULT_REVERB_DURATION_SEC, 3.5);
    assert.ok(Number.isFinite(reverb.DEFAULT_REVERB_DECAY) && reverb.DEFAULT_REVERB_DECAY > 0);

    const irA = reverb.generateStereoReverbSamples(48000);
    const irB = reverb.generateStereoReverbSamples(48000);

    assert.equal(irA.length, 168000);
    assert.ok(irA.left instanceof Float32Array);
    assert.ok(irA.right instanceof Float32Array);
    assert.equal(irA.left.length, 168000);
    assert.equal(irA.right.length, 168000);

    // Deterministic across repeated calls
    assert.deepEqual(irA.left, irB.left);
    assert.deepEqual(irA.right, irB.right);

    let peak = 0;
    let diffCount = 0;
    for (let i = 0; i < irA.length; i++) {
      const l = irA.left[i]!;
      const r = irA.right[i]!;
      assert.ok(Number.isFinite(l), `Non-finite left sample at ${i}`);
      assert.ok(Number.isFinite(r), `Non-finite right sample at ${i}`);
      const absMax = Math.max(Math.abs(l), Math.abs(r));
      if (absMax > peak) {
        peak = absMax;
      }
      if (l !== r) {
        diffCount += 1;
      }
    }

    assert.ok(peak <= 0.95, `Expected peak <= 0.95, got ${peak}`);
    assert.ok(peak > 0.1, `Expected audible peak > 0.1, got ${peak}`);
    assert.ok(diffCount > irA.length * 0.9, `Expected decorrelated L/R channels, diffCount=${diffCount}`);
  });

  it('exhibits decaying RMS energy from early reflections to late tail', () => {
    const sampleRate = 48000;
    const ir = reverb.generateStereoReverbSamples(sampleRate);

    const rms = (buf: Float32Array, start: number, end: number): number => {
      let sumSq = 0;
      for (let i = start; i < end; i++) {
        const v = buf[i]!;
        sumSq += v * v;
      }
      return Math.sqrt(sumSq / (end - start));
    };

    const earlyLeft = rms(ir.left, 0, Math.floor(sampleRate * 0.4));
    const midLeft = rms(ir.left, Math.floor(sampleRate * 1.2), Math.floor(sampleRate * 1.6));
    const tailLeft = rms(ir.left, ir.length - Math.floor(sampleRate * 0.4), ir.length);

    const earlyRight = rms(ir.right, 0, Math.floor(sampleRate * 0.4));
    const midRight = rms(ir.right, Math.floor(sampleRate * 1.2), Math.floor(sampleRate * 1.6));
    const tailRight = rms(ir.right, ir.length - Math.floor(sampleRate * 0.4), ir.length);

    assert.ok(earlyLeft > midLeft && midLeft > tailLeft, `Left RMS did not decay monotonically: ${earlyLeft}, ${midLeft}, ${tailLeft}`);
    assert.ok(earlyRight > midRight && midRight > tailRight, `Right RMS did not decay monotonically: ${earlyRight}, ${midRight}, ${tailRight}`);
    assert.ok(tailLeft < earlyLeft * 0.15, `Expected left tail < 15% of early RMS`);
    assert.ok(tailRight < earlyRight * 0.15, `Expected right tail < 15% of early RMS`);
  });

  it('creates and populates a 2-channel AudioBuffer via BaseAudioContext.createBuffer', () => {
    const channels: Float32Array[] = [];
    const mockBuffer = {
      numberOfChannels: 2,
      length: 0,
      sampleRate: 44100,
      duration: 0,
      getChannelData(channel: number): Float32Array {
        const ch = channels[channel];
        if (!ch) {
          throw new Error(`Invalid channel ${channel}`);
        }
        return ch;
      },
      copyToChannel(source: Float32Array, channelNumber: number): void {
        const ch = channels[channelNumber];
        if (!ch) {
          throw new Error(`Invalid channel ${channelNumber}`);
        }
        ch.set(source);
      },
      copyFromChannel(destination: Float32Array, channelNumber: number): void {
        const ch = channels[channelNumber];
        if (!ch) {
          throw new Error(`Invalid channel ${channelNumber}`);
        }
        destination.set(ch);
      },
    };

    let createdArgs: [number, number, number] | null = null;
    const mockContext = {
      sampleRate: 44100,
      createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBuffer {
        createdArgs = [numberOfChannels, length, sampleRate];
        channels.length = 0;
        for (let c = 0; c < numberOfChannels; c++) {
          channels.push(new Float32Array(length));
        }
        mockBuffer.numberOfChannels = numberOfChannels;
        mockBuffer.length = length;
        mockBuffer.sampleRate = sampleRate;
        mockBuffer.duration = length / sampleRate;
        return mockBuffer as unknown as AudioBuffer;
      },
    } as unknown as BaseAudioContext;

    const audioBuffer = reverb.createReverbIR(mockContext);
    assert.deepEqual(createdArgs, [2, Math.round(44100 * 3.5), 44100]);
    assert.equal(audioBuffer.numberOfChannels, 2);

    const expected = reverb.generateStereoReverbSamples(44100);
    assert.deepEqual(audioBuffer.getChannelData(0), expected.left);
    assert.deepEqual(audioBuffer.getChannelData(1), expected.right);
  });
});
