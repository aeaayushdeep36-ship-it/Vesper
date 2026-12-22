import type { ImageAnalysisResult, StemRole } from '../types/postcard';

export type SurfacePolarity = 'day' | 'obsidian';

export const ENAMEL_PIGMENTS: Record<
  StemRole,
  { name: string; hex: string; rgb: [number, number, number]; label: string }
> = {
  sub: { name: 'Oxblood', hex: '#7C3F32', rgb: [124, 63, 50], label: 'Sub' },
  chord: { name: 'Aged Ochre', hex: '#AE8134', rgb: [174, 129, 52], label: 'Chord' },
  air: { name: 'Prussian Slate', hex: '#5A7C8E', rgb: [90, 124, 142], label: 'Air' },
  shimmer: { name: 'Pale Gold', hex: '#B9AE8C', rgb: [185, 174, 140], label: 'Shimmer' },
};

export interface PolarityAndTint {
  polarity: SurfacePolarity;
  meanLuma: number;
  p90Luma: number;
  photoHue: number;
  photoBgChroma: number;
  photoAccentChroma: number;
}

export interface FourStemInkWashes {
  sub: HTMLCanvasElement;
  chord: HTMLCanvasElement;
  air: HTMLCanvasElement;
  shimmer: HTMLCanvasElement;
  latentPlate: HTMLCanvasElement;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

/**
 * Converts sRGB hex string to approximate perceptual hue (0..360) and chroma (0..0.3)
 * for OKLCH-clamped gallery paper tinting.
 */
export function hexToApproxOklch(hex: string): { h: number; c: number } {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255 || 0;
  const g = parseInt(clean.slice(2, 4), 16) / 255 || 0;
  const b = parseInt(clean.slice(4, 6), 16) / 255 || 0;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-4) {
    return { h: 72, c: 0 };
  }

  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }

  // Approximate OKLCH chroma scaled conservatively from RGB saturation * lightness envelope
  const l = (max + min) * 0.5;
  const s = d / (1 - Math.abs(2 * l - 1) + 1e-6);
  const approxChroma = clamp01(s) * 0.16;
  return { h: Math.round(((h % 360) + 360) % 360), c: approxChroma };
}

/**
 * Locked Constitution Dual-Gate Auto-Dim & OKLCH Chroma Clamp:
 * - Auto-dim to 'obsidian' ONLY when meanLuma < 0.18 && p90Luma < 0.42
 * - Background tint chroma strictly clamped to <= 0.022
 * - Accent tint chroma strictly clamped to <= 0.11
 */
export function computePolarityAndTint(
  analysis: Pick<ImageAnalysisResult, 'grid' | 'dominantAccentHex'>
): PolarityAndTint {
  const grid = analysis.grid;
  const pixelCount = Math.floor(grid.length / 4);
  const lumas = new Float32Array(pixelCount);

  let sum = 0;
  for (let i = 0; i < pixelCount; i++) {
    const y = clamp01(grid[i * 4] ?? 0);
    lumas[i] = y;
    sum += y;
  }

  const meanLuma = pixelCount > 0 ? sum / pixelCount : 0.5;
  lumas.sort();
  const p90Idx = Math.min(pixelCount - 1, Math.floor(pixelCount * 0.9));
  const p90Luma = pixelCount > 0 ? (lumas[p90Idx] ?? 0.5) : 0.5;

  const polarity: SurfacePolarity =
    meanLuma < 0.18 && p90Luma < 0.42 ? 'obsidian' : 'day';

  const { h, c } = hexToApproxOklch(analysis.dominantAccentHex);
  return {
    polarity,
    meanLuma,
    p90Luma,
    photoHue: h,
    photoBgChroma: Math.min(0.022, Math.max(0.004, c * 0.18)),
    photoAccentChroma: Math.min(0.11, Math.max(0.04, c * 0.85)),
  };
}

/**
 * Determines the dominant musical stem at a normalized photograph coordinate (0..1)
 * using the 4-stem tonal/spatial heuristics so Touch-to-Hear ripples match the enamel palette.
 */
export function getDominantStemAt(
  analysis: ImageAnalysisResult,
  xNorm: number,
  yNorm: number
): StemRole {
  const side = Math.round(Math.sqrt(analysis.grid.length / 4));
  if (side <= 0) return 'chord';

  const gx = Math.min(side - 1, Math.max(0, Math.floor(xNorm * side)));
  const gy = Math.min(side - 1, Math.max(0, Math.floor(yNorm * side)));
  const idx = gy * side + gx;

  const y = analysis.grid[idx * 4] ?? 0.5;
  const warmth = analysis.grid[idx * 4 + 1] ?? 0;

  const subWeight = smoothstep(0.52, 0.08, y) * (0.45 + 0.55 * yNorm);
  const chordWeight =
    Math.exp(-Math.pow((y - 0.48) / 0.26, 2)) * (0.55 + 0.45 * clamp01((warmth + 1) * 0.5));
  const airWeight =
    smoothstep(0.28, 0.85, y) *
    (0.4 + 0.6 * clamp01((-warmth + 1) * 0.5)) *
    (1 - 0.45 * yNorm);
  const shimmerWeight = Math.pow(smoothstep(0.68, 0.96, y), 1.6);

  let best: StemRole = 'chord';
  let bestVal = chordWeight;
  if (subWeight > bestVal) {
    best = 'sub';
    bestVal = subWeight;
  }
  if (airWeight > bestVal) {
    best = 'air';
    bestVal = airWeight;
  }
  if (shimmerWeight > bestVal) {
    best = 'shimmer';
  }
  return best;
}

function makeSoftTintedCanvas(
  w: number,
  h: number,
  alphaField: Float32Array,
  rgb: [number, number, number],
  blurPx: number
): HTMLCanvasElement {
  const raw = document.createElement('canvas');
  raw.width = w;
  raw.height = h;
  const rawCtx = raw.getContext('2d');
  if (rawCtx) {
    const imgData = rawCtx.createImageData(w, h);
    const out = imgData.data;
    const [r, g, b] = rgb;
    for (let i = 0; i < alphaField.length; i++) {
      const o = i * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = Math.round(clamp01(alphaField[i] ?? 0) * 255);
    }
    rawCtx.putImageData(imgData, 0, 0);
  }

  const soft = document.createElement('canvas');
  soft.width = w;
  soft.height = h;
  const softCtx = soft.getContext('2d');
  if (softCtx) {
    if ('filter' in softCtx && blurPx > 0) {
      softCtx.filter = `blur(${blurPx}px)`;
    }
    softCtx.drawImage(raw, 0, 0);
  }
  return soft;
}

/**
 * Runs ONCE per uploaded photograph to pre-compute:
 * 1) All 4 quarter-res (max 256px) enamel ink-wash canvases (SUB, CHORD, AIR, SHIMMER)
 * 2) One 640px warm baryta latent plate canvas for the 1.2s compositor-only Develop bloom.
 */
export function buildFourStemInkWashes(img: HTMLImageElement): FourStemInkWashes {
  const natW = Math.max(1, img.naturalWidth || img.width);
  const natH = Math.max(1, img.naturalHeight || img.height);

  // 1. Quarter-resolution 256px analysis canvas for all 4 stems
  const scale = Math.min(1, 256 / Math.max(natW, natH));
  const w = Math.max(16, Math.round(natW * scale));
  const h = Math.max(16, Math.round(natH * scale));

  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = w;
  sampleCanvas.height = h;
  const sCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  const subField = new Float32Array(w * h);
  const chordField = new Float32Array(w * h);
  const airField = new Float32Array(w * h);
  const shimmerField = new Float32Array(w * h);

  if (sCtx) {
    sCtx.drawImage(img, 0, 0, w, h);
    const data = sCtx.getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y++) {
      const yNorm = h > 1 ? y / (h - 1) : 0.5;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const o = i * 4;
        const r = (data[o] ?? 0) / 255;
        const g = (data[o + 1] ?? 0) / 255;
        const b = (data[o + 2] ?? 0) / 255;
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;

        subField[i] = smoothstep(0.52, 0.08, luma) * (0.45 + 0.55 * yNorm);
        chordField[i] =
          Math.exp(-Math.pow((luma - 0.48) / 0.26, 2)) *
          (0.55 + 0.45 * clamp01((r - b + 0.2) / 0.7));
        airField[i] =
          smoothstep(0.28, 0.85, luma) *
          (0.4 + 0.6 * clamp01((b - r + 0.25) / 0.75)) *
          (1 - 0.45 * yNorm);
        shimmerField[i] = Math.pow(smoothstep(0.68, 0.96, luma), 1.6);
      }
    }
  }

  // 2. One-time 640px warm baryta latent plate for 1.2s Develop bloom
  const latentScale = Math.min(1, 640 / Math.max(natW, natH));
  const lw = Math.max(32, Math.round(natW * latentScale));
  const lh = Math.max(32, Math.round(natH * latentScale));
  const latentPlate = document.createElement('canvas');
  latentPlate.width = lw;
  latentPlate.height = lh;
  const lCtx = latentPlate.getContext('2d');
  if (lCtx) {
    lCtx.drawImage(img, 0, 0, lw, lh);
    lCtx.fillStyle = 'rgba(232, 220, 200, 0.54)';
    lCtx.fillRect(0, 0, lw, lh);
  }

  return {
    sub: makeSoftTintedCanvas(w, h, subField, ENAMEL_PIGMENTS.sub.rgb, 9),
    chord: makeSoftTintedCanvas(w, h, chordField, ENAMEL_PIGMENTS.chord.rgb, 7),
    air: makeSoftTintedCanvas(w, h, airField, ENAMEL_PIGMENTS.air.rgb, 10),
    shimmer: makeSoftTintedCanvas(w, h, shimmerField, ENAMEL_PIGMENTS.shimmer.rgb, 4),
    latentPlate,
  };
}
