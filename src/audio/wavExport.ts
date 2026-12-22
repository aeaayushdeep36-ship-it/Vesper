import type { AcousticRecipe } from '../types/postcard';
import { createReverbIR } from './reverbIR';
import { getChordFrequencies, getScaleFrequencies, getSubFrequency } from './scales';

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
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

/**
 * Renders a deterministic stereo WAV audio clip directly from an AcousticRecipe
 * (including its 24 spatial slices) using OfflineAudioContext.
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

  const compressor = offline.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-18, 0);
  compressor.knee.setValueAtTime(18, 0);
  compressor.ratio.setValueAtTime(4, 0);

  const masterGain = offline.createGain();
  masterGain.gain.setValueAtTime(0.0001, 0);
  masterGain.gain.exponentialRampToValueAtTime(0.86, 0.35);
  masterGain.gain.setValueAtTime(0.86, Math.max(0.4, durationSec - 0.8));
  masterGain.gain.exponentialRampToValueAtTime(0.0001, durationSec);

  const dryGain = offline.createGain();
  dryGain.gain.setValueAtTime(1 - recipe.reverbWet * 0.45, 0);
  const wetGain = offline.createGain();
  wetGain.gain.setValueAtTime(clamp(recipe.reverbWet, 0.15, 0.9), 0);
  const convolver = offline.createConvolver();
  convolver.buffer = createReverbIR(offline);

  dryGain.connect(compressor);
  convolver.connect(wetGain);
  wetGain.connect(compressor);
  compressor.connect(masterGain);
  masterGain.connect(offline.destination);

  const subSwatch = recipe.swatches[0];
  const chordSwatch = recipe.swatches[1];
  const shimmerSwatch = recipe.swatches[3];

  // Sub stem
  if (!subSwatch.muted) {
    const subFreq = getSubFrequency(recipe.rootMidi);
    const subOsc = offline.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(subFreq, 0);
    const subGain = offline.createGain();
    subGain.gain.setValueAtTime(subSwatch.gain * 0.42, 0);
    subOsc.connect(subGain);
    subGain.connect(dryGain);
    subGain.connect(convolver);
    subOsc.start(0);
    subOsc.stop(durationSec);
  }

  // Chord pad with spatial slice filter automation
  if (!chordSwatch.muted) {
    const chordFilter = offline.createBiquadFilter();
    chordFilter.type = 'lowpass';
    chordFilter.Q.setValueAtTime(1.1, 0);
    chordFilter.frequency.setValueAtTime(recipe.filterCutoffHz, 0);

    const slices = recipe.slices;
    if (slices && slices.length > 0) {
      const stepSec = durationSec / slices.length;
      for (let i = 0; i < slices.length; i++) {
        const s = slices[i];
        if (!s) continue;
        const targetHz = clamp(
          recipe.filterCutoffHz * (0.62 + s.luminance * 0.88),
          280,
          4600
        );
        chordFilter.frequency.linearRampToValueAtTime(targetHz, (i + 0.5) * stepSec);
      }
    }

    const chordGain = offline.createGain();
    chordGain.gain.setValueAtTime(chordSwatch.gain * 0.24, 0);
    const chordFreqs = getChordFrequencies(recipe.rootMidi, recipe.mode);
    const detunes = [-7, 0, 5, 11];
    for (let i = 0; i < chordFreqs.length; i++) {
      const osc = offline.createOscillator();
      osc.type = i === 2 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(chordFreqs[i] ?? 220, 0);
      osc.detune.setValueAtTime(detunes[i] ?? 0, 0);
      osc.connect(chordFilter);
      osc.start(0);
      osc.stop(durationSec);
    }
    chordFilter.connect(chordGain);
    chordGain.connect(dryGain);
    chordGain.connect(convolver);
  }

  // Spatial shimmer notes across slices
  if (!shimmerSwatch.muted) {
    const scaleFreqs = getScaleFrequencies(recipe.rootMidi + 12, recipe.mode, 2);
    const slices = recipe.slices;
    const moteCount = slices && slices.length > 0 ? Math.min(slices.length, 16) : 10;
    const stepSec = (durationSec - 1.2) / Math.max(1, moteCount);

    for (let i = 0; i < moteCount; i++) {
      const t = 0.25 + i * stepSec;
      const slice = slices?.[Math.floor((i / moteCount) * slices.length)];
      const normPitch = slice ? slice.verticalCentroid * 0.65 + slice.luminance * 0.35 : (i * 0.37) % 1;
      const noteIdx = Math.min(scaleFreqs.length - 1, Math.floor(normPitch * scaleFreqs.length));
      const freq = scaleFreqs[noteIdx] ?? 440;

      const osc = offline.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      const env = offline.createGain();
      const peak = shimmerSwatch.gain * (0.12 + (slice?.luminance ?? 0.5) * 0.14);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(Math.max(0.001, peak), t + 0.05);
      env.gain.exponentialRampToValueAtTime(0.0001, Math.min(durationSec, t + 1.15));

      const panner = offline.createStereoPanner();
      panner.pan.setValueAtTime(-0.7 + (i / Math.max(1, moteCount - 1)) * 1.4, t);

      osc.connect(env);
      env.connect(panner);
      panner.connect(dryGain);
      panner.connect(convolver);
      osc.start(t);
      osc.stop(Math.min(durationSec, t + 1.2));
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
