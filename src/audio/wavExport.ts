import type { AcousticRecipe } from '../types/postcard';
import { createReverbIR } from './reverbIR';
import { getChordFrequencies, getScaleFrequencies, midiToFreq } from './scales';

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function getLiftedChordRootMidi(rootMidi: number): number {
  let lifted = Number.isFinite(rootMidi) ? rootMidi : 60;
  while (lifted < 57) lifted += 12;
  while (lifted > 69) lifted -= 12;
  return lifted;
}

function getWarmBassMidi(rootMidi: number, bassOffset = 0): number {
  const liftedRoot = getLiftedChordRootMidi(rootMidi);
  let bass = liftedRoot - 12 + bassOffset;
  while (bass < 38) bass += 12;
  while (bass > 52) bass -= 12;
  return bass;
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i) & 0xff);
  }
}

/**
 * Pure deterministic stereo 16-bit PCM RIFF/WAVE encoder (testable in Node).
 */
export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Uint8Array {
  const numFrames = Math.min(left.length, right.length);
  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = clamp(left[i] ?? 0, -1, 1);
    const r = clamp(right[i] ?? 0, -1, 1);
    view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
    view.setInt16(offset + 2, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}

const AIR_NOISE_DURATION_SEC = 4;
const AIR_NOISE_SEED_LEFT = 0x56455341;
const AIR_NOISE_SEED_RIGHT = 0x56455342;
const REVERB_SEND_GAIN = 0.62;
const SUB_EXPORT_SCALE = 0.105;
const AIR_EXPORT_SCALE = 0.045;

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generatePinkBrownNoiseChannel(length: number, seed: number): Float32Array {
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

function createOfflineNoiseBuffer(offline: BaseAudioContext): AudioBuffer {
  const length = Math.max(1, Math.round(offline.sampleRate * AIR_NOISE_DURATION_SEC));
  const buffer = offline.createBuffer(2, length, offline.sampleRate);
  buffer.getChannelData(0).set(generatePinkBrownNoiseChannel(length, AIR_NOISE_SEED_LEFT));
  buffer.getChannelData(1).set(generatePinkBrownNoiseChannel(length, AIR_NOISE_SEED_RIGHT));
  return buffer;
}

/**
 * Renders a deterministic stereo WAV audio clip directly from an AcousticRecipe
 * (including its 24 spatial slices and active acoustic lens) using OfflineAudioContext.
 * Mirrors the live SoundEngine: warm non-rumble bass, lifted felt-piano strummed chords,
 * dual-bandpass stereo Air room sheen, 0.62 reverb send, and BPM-synced celesta/harp melody.
 */
export async function renderRecipeToWav(
  recipe: AcousticRecipe,
  durationSec = 10,
  sampleRate = 44100
): Promise<Blob> {
  if (typeof OfflineAudioContext === 'undefined') {
    throw new Error('OfflineAudioContext is not supported in this browser.');
  }

  const totalFrames = Math.max(1, Math.round(sampleRate * durationSec));
  const offline = new OfflineAudioContext(2, totalFrames, sampleRate);

  const lens = recipe.lens ?? 'natural';
  const lensCutoffMul = lens === 'nocturne' ? 0.72 : lens === 'prism' ? 1.32 : 1;
  const lensReverbBias = lens === 'nocturne' ? 0.14 : lens === 'prism' ? -0.06 : 0;
  const lensContrastBias = lens === 'prism' ? 0.18 : lens === 'nocturne' ? -0.08 : 0;

  const effectiveCutoffHz = clamp(recipe.filterCutoffHz * lensCutoffMul, 200, 8000);
  const effectiveTexture = clamp(recipe.texture, 0, 1);
  const effectiveContrast = clamp(recipe.contrast + lensContrastBias, 0, 1);
  const effectiveReverbWet = clamp(recipe.reverbWet + lensReverbBias, 0, 1);

  const compressor = offline.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-18, 0);
  compressor.knee.setValueAtTime(18, 0);
  compressor.ratio.setValueAtTime(4, 0);

  const masterGain = offline.createGain();
  masterGain.gain.setValueAtTime(0.0001, 0);
  masterGain.gain.exponentialRampToValueAtTime(0.86, 0.35);
  masterGain.gain.setValueAtTime(0.86, Math.max(0.4, durationSec - 0.8));
  masterGain.gain.exponentialRampToValueAtTime(0.0001, durationSec);

  const wetLevel = clamp(effectiveReverbWet * 0.85, 0.18, 0.72);
  const dryGain = offline.createGain();
  dryGain.gain.setValueAtTime(Math.max(1 - wetLevel * 0.38, 0.0001), 0);
  const reverbSendGain = offline.createGain();
  reverbSendGain.gain.setValueAtTime(REVERB_SEND_GAIN, 0);
  const wetGain = offline.createGain();
  wetGain.gain.setValueAtTime(wetLevel, 0);
  const convolver = offline.createConvolver();
  convolver.buffer = createReverbIR(offline);

  dryGain.connect(compressor);
  reverbSendGain.connect(convolver);
  convolver.connect(wetGain);
  wetGain.connect(compressor);
  compressor.connect(masterGain);
  masterGain.connect(offline.destination);

  const subSwatch = recipe.swatches[0];
  const chordSwatch = recipe.swatches[1];
  const airSwatch = recipe.swatches[2];
  const shimmerSwatch = recipe.swatches[3];

  const progressions = {
    lydian: [
      [0, 4, 11, 14],
      [-3, 0, 7, 11],
      [-5, 2, 7, 11],
      [2, 4, 9, 14],
    ],
    sus2: [
      [0, 2, 7, 14],
      [-3, 2, 7, 12],
      [-7, 0, 5, 12],
      [-5, 2, 7, 14],
    ],
    dorian: [
      [0, 3, 7, 10],
      [-7, 0, 5, 9],
      [-2, 2, 5, 10],
      [-5, 2, 7, 10],
    ],
    minor9: [
      [0, 3, 7, 14],
      [-4, 0, 7, 12],
      [-7, 0, 3, 10],
      [-2, 2, 7, 10],
    ],
  } as const;
  const bassOffsets = {
    lydian: [0, -3, -5, 2],
    sus2: [0, -3, -7, -5],
    dorian: [0, -7, -2, -5],
    minor9: [0, -4, -7, -2],
  } as const;

  const liftedRoot = getLiftedChordRootMidi(recipe.rootMidi);
  const barDur = durationSec / 4;

  // Stem 1: Warm musical bass support (strictly dry, balanced level)
  if (!subSwatch.muted && subSwatch.gain > 0) {
    const subOsc = offline.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(midiToFreq(getWarmBassMidi(recipe.rootMidi, 0)), 0);
    for (let b = 0; b < 4; b++) {
      const off = bassOffsets[recipe.mode][b] ?? 0;
      const hz = midiToFreq(getWarmBassMidi(recipe.rootMidi, off));
      subOsc.frequency.setTargetAtTime(hz, b * barDur, 0.35);
    }
    const subGain = offline.createGain();
    subGain.gain.setValueAtTime(Math.max(0.0001, subSwatch.gain * SUB_EXPORT_SCALE), 0);
    subOsc.connect(subGain);
    subGain.connect(dryGain);
    subOsc.start(0);
    subOsc.stop(durationSec);
  }

  // Stem 2: Soft velvet chord halo + articulated strummed felt-piano chords per bar
  if (!chordSwatch.muted && chordSwatch.gain > 0) {
    const chordFilter = offline.createBiquadFilter();
    chordFilter.type = 'lowpass';
    chordFilter.Q.setValueAtTime(0.55, 0);
    chordFilter.frequency.setValueAtTime(clamp(effectiveCutoffHz, 200, 4600), 0);

    const slices = recipe.slices;
    if (slices && slices.length > 0) {
      const stepSec = durationSec / slices.length;
      for (let i = 0; i < slices.length; i++) {
        const s = slices[i];
        if (!s) continue;
        const targetHz = clamp(
          effectiveCutoffHz * (0.64 + s.luminance * 0.56),
          200,
          4600
        );
        chordFilter.frequency.linearRampToValueAtTime(targetHz, (i + 0.5) * stepSec);
      }
    }

    const chordBusGain = offline.createGain();
    chordBusGain.gain.setValueAtTime(Math.max(0.0001, chordSwatch.gain * 0.42), 0);

    // Whisper-soft velvet pad cushion underneath
    const padGain = offline.createGain();
    padGain.gain.setValueAtTime(0.09, 0);
    const chordFreqs = getChordFrequencies(liftedRoot, recipe.mode);
    const detunes = [-4.5, -1.5, 1.8, 4.8];
    const modeProg = progressions[recipe.mode];
    for (let i = 0; i < chordFreqs.length; i++) {
      const osc = offline.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(chordFreqs[i] ?? 261.63, 0);
      for (let b = 0; b < 4; b++) {
        const iv = modeProg[b]?.[i] ?? 0;
        osc.frequency.setTargetAtTime(midiToFreq(liftedRoot + iv), b * barDur, 0.35);
      }
      osc.detune.setValueAtTime(detunes[i] ?? 0, 0);
      osc.connect(padGain);
      osc.start(0);
      osc.stop(durationSec);
    }
    padGain.connect(chordFilter);

    // Articulated 4-note rolled felt-piano chords on each bar downbeat
    const strumOffsets = [0, 0.042, 0.084, 0.126] as const;
    for (let b = 0; b < 4; b++) {
      const barStart = b * barDur + 0.05;
      const voicing = modeProg[b] ?? modeProg[0];
      for (let v = 0; v < 4; v++) {
        const iv = voicing[v] ?? 0;
        const freq = midiToFreq(liftedRoot + iv);
        const noteStart = barStart + (strumOffsets[v] ?? v * 0.042);
        const endTime = Math.min(durationSec, noteStart + 2.5);
        if (noteStart >= durationSec - 0.05) continue;

        const bodyOsc = offline.createOscillator();
        bodyOsc.type = 'sine';
        bodyOsc.frequency.setValueAtTime(freq, noteStart);

        const overtoneOsc = offline.createOscillator();
        overtoneOsc.type = 'triangle';
        overtoneOsc.frequency.setValueAtTime(freq * 2, noteStart);

        const overtoneGain = offline.createGain();
        overtoneGain.gain.setValueAtTime(0.0001, noteStart);
        overtoneGain.gain.exponentialRampToValueAtTime(0.055, noteStart + 0.018);
        overtoneGain.gain.exponentialRampToValueAtTime(
          0.0001,
          Math.min(endTime, noteStart + 0.62)
        );

        const bodyGain = offline.createGain();
        const peak = v === 0 ? 0.22 : v === 3 ? 0.19 : 0.16;
        bodyGain.gain.setValueAtTime(0.0001, noteStart);
        bodyGain.gain.exponentialRampToValueAtTime(peak, noteStart + 0.02);
        bodyGain.gain.exponentialRampToValueAtTime(0.0001, endTime);

        bodyOsc.connect(bodyGain);
        overtoneOsc.connect(overtoneGain);
        overtoneGain.connect(bodyGain);
        bodyGain.connect(chordFilter);

        bodyOsc.start(noteStart);
        overtoneOsc.start(noteStart);
        bodyOsc.stop(endTime);
        overtoneOsc.stop(endTime);
      }
    }

    chordFilter.connect(chordBusGain);
    chordBusGain.connect(dryGain);
    chordBusGain.connect(reverbSendGain);
  }

  // Stem 3: Atmosphere / Air (dual bandpass >= 950 Hz stereo room sheen, matches live SoundEngine)
  if (!airSwatch.muted && airSwatch.gain > 0) {
    const airNoiseSource = offline.createBufferSource();
    airNoiseSource.buffer = createOfflineNoiseBuffer(offline);
    airNoiseSource.loop = true;

    const airLowFilter = offline.createBiquadFilter();
    airLowFilter.type = 'bandpass';
    airLowFilter.Q.setValueAtTime(0.85, 0);
    airLowFilter.frequency.setValueAtTime(950 + 500 * effectiveTexture, 0);

    const airHighFilter = offline.createBiquadFilter();
    airHighFilter.type = 'bandpass';
    airHighFilter.Q.setValueAtTime(0.75, 0);
    airHighFilter.frequency.setValueAtTime(2600 + 1600 * effectiveTexture, 0);

    const slices = recipe.slices;
    if (slices && slices.length > 0) {
      const stepSec = durationSec / slices.length;
      for (let i = 0; i < slices.length; i++) {
        const s = slices[i];
        if (!s) continue;
        const sliceTex = clamp(effectiveTexture * 0.55 + s.edgeEnergy * 0.45, 0, 1);
        const tAt = (i + 0.5) * stepSec;
        airLowFilter.frequency.linearRampToValueAtTime(950 + 500 * sliceTex, tAt);
        airHighFilter.frequency.linearRampToValueAtTime(2600 + 1600 * sliceTex, tAt);
      }
    }

    const highMix = clamp((effectiveTexture - 0.15) / 0.65, 0, 1);
    const airLowGain = offline.createGain();
    airLowGain.gain.setValueAtTime(Math.max(0.45 - highMix * 0.2, 0.0001), 0);
    const airHighGain = offline.createGain();
    airHighGain.gain.setValueAtTime(Math.max(0.18 + highMix * 0.32, 0.0001), 0);

    const airPanner = offline.createStereoPanner();
    airPanner.pan.setValueAtTime(0, 0);

    const airPanLfo = offline.createOscillator();
    airPanLfo.type = 'sine';
    airPanLfo.frequency.setValueAtTime(0.06, 0);
    const airPanDepthGain = offline.createGain();
    airPanDepthGain.gain.setValueAtTime(Math.max(0.06 + effectiveContrast * 0.22, 0.0001), 0);

    const airGain = offline.createGain();
    airGain.gain.setValueAtTime(Math.max(0.0001, airSwatch.gain * AIR_EXPORT_SCALE), 0);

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

    airNoiseSource.start(0);
    airPanLfo.start(0);
    airNoiseSource.stop(durationSec);
    airPanLfo.stop(durationSec);
  }

  // Stem 4: BPM-synced lyrical stepwise harp/celesta melody
  if (!shimmerSwatch.muted && shimmerSwatch.gain > 0) {
    const scaleFreqs = getScaleFrequencies(liftedRoot + 12, recipe.mode, 2);
    const slices = recipe.slices;
    const bpm = clamp(recipe.bpm ?? Math.round(72 + effectiveContrast * 20), 64, 96);
    const eighthSec = 60 / bpm / 2;
    const phraseVelocities = [1.0, 0, 0.82, 0.68, 0, 0.9, 0.74, 0] as const;

    let t = 0.25;
    let step = 0;
    let lastScaleIdx = 4;

    while (t < durationSec - 0.6 && scaleFreqs.length > 0) {
      const phrasePos = step % phraseVelocities.length;
      const vel = phraseVelocities[phrasePos] ?? 0;
      step += 1;

      if (vel > 0) {
        const phase = clamp(t / durationSec, 0, 0.999);
        const slice =
          slices && slices.length > 0
            ? slices[Math.floor(phase * slices.length)]
            : undefined;

        let noteIdx: number;
        if (slice) {
          const norm = clamp(slice.verticalCentroid * 0.55 + slice.luminance * 0.45, 0, 0.999);
          const targetIdx = Math.floor(norm * scaleFreqs.length);
          const maxStep = phrasePos === 0 ? 3 : 2;
          const stepped = lastScaleIdx + clamp(targetIdx - lastScaleIdx, -maxStep, maxStep);
          noteIdx = clamp(
            phrasePos === 0 || phrasePos === 5 ? stepped & ~1 : stepped,
            0,
            scaleFreqs.length - 1
          );
        } else {
          const motif = [0, 2, 4, 7, 6, 4, 2, 4] as const;
          noteIdx = (motif[phrasePos % motif.length] ?? 0) % scaleFreqs.length;
        }
        lastScaleIdx = noteIdx;

        const freq = scaleFreqs[noteIdx] ?? 523.25;
        const endTime = Math.min(durationSec, t + 1.75);

        const sineOsc = offline.createOscillator();
        sineOsc.type = 'sine';
        sineOsc.frequency.setValueAtTime(freq, t);

        const triOsc = offline.createOscillator();
        triOsc.type = 'triangle';
        triOsc.frequency.setValueAtTime(freq * 2, t);
        const triGain = offline.createGain();
        triGain.gain.setValueAtTime(0.14, t);

        const bellOsc = offline.createOscillator();
        bellOsc.type = 'sine';
        bellOsc.frequency.setValueAtTime(freq * 3, t);
        const bellGain = offline.createGain();
        bellGain.gain.setValueAtTime(0.0001, t);
        bellGain.gain.exponentialRampToValueAtTime(0.075, t + 0.012);
        bellGain.gain.exponentialRampToValueAtTime(0.0001, Math.min(endTime, t + 0.22));

        const env = offline.createGain();
        const peak = Math.max(
          0.001,
          shimmerSwatch.gain * 0.95 * (0.23 + (slice?.luminance ?? 0.5) * 0.13) * vel
        );
        env.gain.setValueAtTime(0.0001, t);
        env.gain.exponentialRampToValueAtTime(peak, t + 0.016);
        env.gain.exponentialRampToValueAtTime(0.0001, endTime);

        const panner = offline.createStereoPanner();
        panner.pan.setValueAtTime(clamp(-0.52 + phase * 1.04, -0.58, 0.58), t);

        sineOsc.connect(env);
        triOsc.connect(triGain);
        triGain.connect(env);
        bellOsc.connect(bellGain);
        bellGain.connect(env);
        env.connect(panner);
        panner.connect(dryGain);
        panner.connect(reverbSendGain);

        sineOsc.start(t);
        triOsc.start(t);
        bellOsc.start(t);
        sineOsc.stop(endTime);
        triOsc.stop(endTime);
        bellOsc.stop(endTime);
      }

      t += eighthSec + (phrasePos === 7 ? eighthSec * 0.35 : 0);
    }
  }

  const rendered = await offline.startRendering();
  const left = rendered.getChannelData(0);
  const right = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : left;
  const wavBytes = encodeStereoWav(left, right, rendered.sampleRate);
  const wavBuffer = wavBytes.buffer.slice(
    wavBytes.byteOffset,
    wavBytes.byteOffset + wavBytes.byteLength
  ) as ArrayBuffer;
  return new Blob([wavBuffer], { type: 'audio/wav' });
}
