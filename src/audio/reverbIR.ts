export const DEFAULT_REVERB_DURATION_SEC = 3.5;
export const DEFAULT_REVERB_DECAY = 2.8;

const SEED_LEFT = 0x5645534c;
const SEED_RIGHT = 0x56455352;
const TARGET_PEAK = 0.949999;

const EARLY_TAP_DELAYS_SEC = [
  0.007,
  0.013,
  0.019,
  0.027,
  0.036,
  0.047,
  0.059,
  0.072,
] as const;

export interface StereoReverbSamples {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  length: number;
}

export interface ReverbIROptions {
  durationSec?: number;
  decay?: number;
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

function assertPositiveFinite(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
  return value;
}

function synthesizeChannel(
  length: number,
  sampleRate: number,
  decay: number,
  seed: number,
  tapOffsetSec: number
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(length);
  const rand = createMulberry32(seed);

  const earlyWindowSamples = Math.min(length, Math.round(sampleRate * 0.095));
  const tapGain = new Float32Array(earlyWindowSamples);
  const fadeInSamples = Math.max(1, Math.round(sampleRate * 0.02));

  // Soft diffused early clusters (avoids metallic slap)
  for (let t = 0; t < EARLY_TAP_DELAYS_SEC.length; t++) {
    const baseSec = EARLY_TAP_DELAYS_SEC[t];
    if (baseSec === undefined) continue;
    const center = Math.round((baseSec + tapOffsetSec) * sampleRate);
    const amplitude = 0.28 * Math.pow(0.84, t);
    const spread = Math.max(1, Math.round(sampleRate * 0.002));
    for (let k = -spread; k <= spread; k++) {
      const idx = center + k;
      if (idx >= 0 && idx < earlyWindowSamples) {
        const w = Math.cos((k / spread) * Math.PI * 0.5);
        const sign = (t + k) % 2 === 0 ? 1 : -1;
        tapGain[idx] = (tapGain[idx] ?? 0) + sign * amplitude * w * 0.16;
      }
    }
  }

  // 1-pole highpass coefficient (~160 Hz) removes sub-bass mud from the reverb tail
  const hpAlpha = Math.exp((-2 * Math.PI * 160) / sampleRate);
  let hpPrevIn = 0;
  let hpPrevOut = 0;
  let lpState = 0;

  for (let i = 0; i < length; i++) {
    const progress = i / length;
    const fadeIn =
      i < fadeInSamples ? 0.5 - 0.5 * Math.cos((i / fadeInSamples) * Math.PI) : 1;
    const envelope = Math.pow(1 - progress, decay) * fadeIn;
    const white = rand() * 2 - 1;
    const earlyTap = i < earlyWindowSamples ? (tapGain[i] ?? 0) : 0;
    const raw = (white * 0.62 + earlyTap) * envelope;

    // Gentle highpass to keep deep bass clean and punchy
    const hpOut = hpAlpha * (hpPrevOut + raw - hpPrevIn);
    hpPrevIn = raw;
    hpPrevOut = hpOut;

    // Progressive low-pass damping: silky darkroom wood/hall tail
    const alpha = 0.26 - 0.16 * progress;
    lpState = lpState + alpha * (hpOut - lpState);
    out[i] = lpState;
  }

  return out;
}

export function generateStereoReverbSamples(
  sampleRate: number,
  durationSec = DEFAULT_REVERB_DURATION_SEC,
  decay = DEFAULT_REVERB_DECAY
): StereoReverbSamples {
  assertPositiveFinite(sampleRate, 'sampleRate');
  assertPositiveFinite(durationSec, 'durationSec');
  assertPositiveFinite(decay, 'decay');

  const length = Math.max(1, Math.round(sampleRate * durationSec));
  const left = synthesizeChannel(length, sampleRate, decay, SEED_LEFT, 0);
  const right = synthesizeChannel(length, sampleRate, decay, SEED_RIGHT, 0.0023);

  let maxAbs = 0;
  for (let i = 0; i < length; i++) {
    const l = Math.abs(left[i] ?? 0);
    const r = Math.abs(right[i] ?? 0);
    if (l > maxAbs) maxAbs = l;
    if (r > maxAbs) maxAbs = r;
  }

  if (maxAbs > 0 && Number.isFinite(maxAbs)) {
    const scale = TARGET_PEAK / maxAbs;
    for (let i = 0; i < length; i++) {
      const l = (left[i] ?? 0) * scale;
      const r = (right[i] ?? 0) * scale;
      left[i] = Number.isFinite(l) ? l : 0;
      right[i] = Number.isFinite(r) ? r : 0;
    }
  } else {
    for (let i = 0; i < length; i++) {
      left[i] = 0;
      right[i] = 0;
    }
  }

  return { left, right, length };
}

export function createReverbIR(
  ctx: BaseAudioContext,
  options?: ReverbIROptions
): AudioBuffer {
  const durationSec = options?.durationSec ?? DEFAULT_REVERB_DURATION_SEC;
  const decay = options?.decay ?? DEFAULT_REVERB_DECAY;
  const { left, right, length } = generateStereoReverbSamples(
    ctx.sampleRate,
    durationSec,
    decay
  );

  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  buffer.getChannelData(0).set(left);
  buffer.getChannelData(1).set(right);
  return buffer;
}
