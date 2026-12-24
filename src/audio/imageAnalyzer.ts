import type {
  AcousticRecipe,
  ImageAnalysisResult,
  MusicalMode,
  PixelProbeSample,
  SpatialSlice,
  StemRole,
  SwatchRecord,
} from '../types/postcard';
import { hueToRootMidi, midiToNoteName, SCALES_BY_MODE } from './scales';
import { findObjectAtNormalizedPoint } from './semanticFusion';

export const ANALYSIS_SIZE = 96;
export const SPATIAL_SLICE_COUNT = 24;

const PIXEL_COUNT = ANALYSIS_SIZE * ANALYSIS_SIZE;
const DARKROOM_BG_R = 9;
const DARKROOM_BG_G = 9;
const DARKROOM_BG_B = 11;

const K_CLUSTERS = 4;
const MAX_KMEANS_ITERATIONS = 12;
const KMEANS_CONVERGENCE_EPS = 0.5;
const QUARTILE_POSITIONS = [0.125, 0.375, 0.625, 0.875] as const;

const STEM_ROLES: readonly [StemRole, StemRole, StemRole, StemRole] = [
  'sub',
  'chord',
  'air',
  'shimmer',
];

const BASE_STEM_GAINS: Record<StemRole, number> = {
  sub: 0.85,
  chord: 0.75,
  air: 0.65,
  shimmer: 0.55,
};

const CONTRAST_STD_NORM = 0.35;
const TEXTURE_SOBEL_SCALE = 1.8;

interface Centroid {
  r: number;
  g: number;
  b: number;
  count: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function computeLuminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function byteToHex(value: number): string {
  const clamped = Math.round(clamp(value, 0, 255));
  return clamped.toString(16).padStart(2, '0').toUpperCase();
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const delta = max - min;

  if (delta === 0) {
    return { h: 0, s: 0, l };
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hueSector = 0;
  if (max === rn) {
    hueSector = (gn - bn) / delta + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    hueSector = (bn - rn) / delta + 2;
  } else {
    hueSector = (rn - gn) / delta + 4;
  }

  const h = (((hueSector * 60) % 360) + 360) % 360;
  return { h, s, l };
}

function generateSwatchLabel(r: number, g: number, b: number): string {
  const { h, s, l } = rgbToHsl(r, g, b);

  if (s < 0.09) {
    if (l < 0.12) return 'Obsidian Shadow';
    if (l < 0.28) return 'Charcoal Ink';
    if (l < 0.48) return 'Slate Ash';
    if (l < 0.70) return 'Silver Mist';
    if (l < 0.88) return 'Warm Parchment';
    return 'Halide White';
  }

  let tone = 'Muted';
  if (l < 0.16) {
    tone = 'Deep';
  } else if (l < 0.34) {
    tone = s < 0.35 ? 'Smoked' : 'Dusk';
  } else if (l < 0.54) {
    tone = s < 0.32 ? 'Muted' : 'Velvet';
  } else if (l < 0.76) {
    tone = s < 0.35 ? 'Hazy' : 'Warm';
  } else {
    tone = 'Pale';
  }

  let hueName = 'Amber';
  if (h < 15 || h >= 345) {
    hueName = l < 0.35 ? 'Ember' : 'Crimson';
  } else if (h < 35) {
    hueName = 'Terracotta';
  } else if (h < 52) {
    hueName = 'Amber';
  } else if (h < 72) {
    hueName = 'Ochre';
  } else if (h < 105) {
    hueName = 'Moss';
  } else if (h < 158) {
    hueName = s < 0.35 ? 'Sage' : 'Cedar';
  } else if (h < 188) {
    hueName = 'Teal';
  } else if (h < 216) {
    hueName = 'Cerulean';
  } else if (h < 248) {
    hueName = 'Cobalt';
  } else if (h < 278) {
    hueName = 'Indigo';
  } else if (h < 316) {
    hueName = 'Plum';
  } else {
    hueName = 'Rose';
  }

  return `${tone} ${hueName}`.slice(0, 32);
}

function mapWarmthToMode(warmth: number): MusicalMode {
  if (warmth < -0.15) return 'dorian';
  if (warmth < 0.05) return 'minor9';
  if (warmth < 0.22) return 'sus2';
  return 'lydian';
}

function runDeterministicKMeans(
  rBuf: Uint8Array,
  gBuf: Uint8Array,
  bBuf: Uint8Array,
  lumBuf: Float64Array
): Centroid[] {
  const sortedIndices = new Int32Array(PIXEL_COUNT);
  for (let i = 0; i < PIXEL_COUNT; i++) {
    sortedIndices[i] = i;
  }
  sortedIndices.sort((a, b) => {
    const la = lumBuf[a] ?? 0;
    const lb = lumBuf[b] ?? 0;
    if (la < lb) return -1;
    if (la > lb) return 1;
    return a - b;
  });

  const centroids: Centroid[] = [];
  for (let k = 0; k < K_CLUSTERS; k++) {
    const q = QUARTILE_POSITIONS[k] ?? 0.5;
    const sortedPos = Math.min(PIXEL_COUNT - 1, Math.floor(PIXEL_COUNT * q));
    const pxIdx = sortedIndices[sortedPos] ?? 0;
    centroids.push({
      r: rBuf[pxIdx] ?? 0,
      g: gBuf[pxIdx] ?? 0,
      b: bBuf[pxIdx] ?? 0,
      count: 0,
    });
  }

  const minDistSq = new Float64Array(PIXEL_COUNT);
  const sumR = new Float64Array(K_CLUSTERS);
  const sumG = new Float64Array(K_CLUSTERS);
  const sumB = new Float64Array(K_CLUSTERS);
  const counts = new Int32Array(K_CLUSTERS);

  for (let iter = 0; iter < MAX_KMEANS_ITERATIONS; iter++) {
    sumR.fill(0);
    sumG.fill(0);
    sumB.fill(0);
    counts.fill(0);

    for (let i = 0; i < PIXEL_COUNT; i++) {
      const pr = rBuf[i] ?? 0;
      const pg = gBuf[i] ?? 0;
      const pb = bBuf[i] ?? 0;

      let bestK = 0;
      let bestDistSq = Infinity;
      for (let k = 0; k < K_CLUSTERS; k++) {
        const c = centroids[k];
        if (!c) continue;
        const dr = pr - c.r;
        const dg = pg - c.g;
        const db = pb - c.b;
        const distSq = dr * dr + dg * dg + db * db;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestK = k;
        }
      }

      minDistSq[i] = bestDistSq;
      sumR[bestK] = (sumR[bestK] ?? 0) + pr;
      sumG[bestK] = (sumG[bestK] ?? 0) + pg;
      sumB[bestK] = (sumB[bestK] ?? 0) + pb;
      counts[bestK] = (counts[bestK] ?? 0) + 1;
    }

    let maxDelta = 0;

    for (let k = 0; k < K_CLUSTERS; k++) {
      const c = centroids[k];
      if (!c) continue;
      const count = counts[k] ?? 0;
      let nextR = c.r;
      let nextG = c.g;
      let nextB = c.b;

      if (count > 0) {
        nextR = (sumR[k] ?? 0) / count;
        nextG = (sumG[k] ?? 0) / count;
        nextB = (sumB[k] ?? 0) / count;
      } else {
        let farIdx = -1;
        let farDistSq = 0;
        for (let i = 0; i < PIXEL_COUNT; i++) {
          const d = minDistSq[i] ?? 0;
          if (d > farDistSq) {
            farDistSq = d;
            farIdx = i;
          }
        }
        if (farIdx >= 0 && farDistSq > 0) {
          nextR = rBuf[farIdx] ?? c.r;
          nextG = gBuf[farIdx] ?? c.g;
          nextB = bBuf[farIdx] ?? c.b;
          minDistSq[farIdx] = -1;
          for (let i = 0; i < PIXEL_COUNT; i++) {
            const cur = minDistSq[i] ?? 0;
            if (cur <= 0) continue;
            const dr = (rBuf[i] ?? 0) - nextR;
            const dg = (gBuf[i] ?? 0) - nextG;
            const db = (bBuf[i] ?? 0) - nextB;
            const dNew = dr * dr + dg * dg + db * db;
            if (dNew < cur) {
              minDistSq[i] = dNew;
            }
          }
        }
      }

      const delta = Math.hypot(nextR - c.r, nextG - c.g, nextB - c.b);
      if (delta > maxDelta) {
        maxDelta = delta;
      }
      c.r = nextR;
      c.g = nextG;
      c.b = nextB;
      c.count = count;
    }

    if (maxDelta < KMEANS_CONVERGENCE_EPS) {
      break;
    }
  }

  // Final deterministic assignment pass so cluster counts match final centroids
  counts.fill(0);
  for (let i = 0; i < PIXEL_COUNT; i++) {
    const pr = rBuf[i] ?? 0;
    const pg = gBuf[i] ?? 0;
    const pb = bBuf[i] ?? 0;
    let bestK = 0;
    let bestDistSq = Infinity;
    for (let k = 0; k < K_CLUSTERS; k++) {
      const c = centroids[k];
      if (!c) continue;
      const dr = pr - c.r;
      const dg = pg - c.g;
      const db = pb - c.b;
      const distSq = dr * dr + dg * dg + db * db;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestK = k;
      }
    }
    counts[bestK] = (counts[bestK] ?? 0) + 1;
  }

  for (let k = 0; k < K_CLUSTERS; k++) {
    const c = centroids[k];
    if (!c) continue;
    c.r = Math.round(clamp(c.r, 0, 255));
    c.g = Math.round(clamp(c.g, 0, 255));
    c.b = Math.round(clamp(c.b, 0, 255));
    c.count = counts[k] ?? 0;
  }

  return centroids;
}

export function analyzePixelDataFull(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): ImageAnalysisResult {
  if (
    !(rgba instanceof Uint8ClampedArray) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    rgba.length < width * height * 4
  ) {
    throw new Error(
      'Invalid pixel buffer: expected integer positive dimensions and rgba.length >= width * height * 4'
    );
  }

  const rBuf = new Uint8Array(PIXEL_COUNT);
  const gBuf = new Uint8Array(PIXEL_COUNT);
  const bBuf = new Uint8Array(PIXEL_COUNT);
  const lumBuf = new Float64Array(PIXEL_COUNT);

  const exactSize = width === ANALYSIS_SIZE && height === ANALYSIS_SIZE;

  let lumSum = 0;
  let warmthWeightedSum = 0;
  let warmthWeightTotal = 0;
  let hueCosSum = 0;
  let hueSinSum = 0;
  let hueWeightTotal = 0;

  for (let y = 0; y < ANALYSIS_SIZE; y++) {
    const srcY = exactSize
      ? y
      : Math.min(height - 1, Math.floor((y * height) / ANALYSIS_SIZE));
    for (let x = 0; x < ANALYSIS_SIZE; x++) {
      const srcX = exactSize
        ? x
        : Math.min(width - 1, Math.floor((x * width) / ANALYSIS_SIZE));
      const srcOffset = (srcY * width + srcX) * 4;

      const rawR = rgba[srcOffset] ?? 0;
      const rawG = rgba[srcOffset + 1] ?? 0;
      const rawB = rgba[srcOffset + 2] ?? 0;
      const rawA = rgba[srcOffset + 3] ?? 255;

      let r: number;
      let g: number;
      let b: number;
      if (rawA === 255) {
        r = rawR;
        g = rawG;
        b = rawB;
      } else if (rawA === 0) {
        r = DARKROOM_BG_R;
        g = DARKROOM_BG_G;
        b = DARKROOM_BG_B;
      } else {
        const alpha = rawA / 255;
        const invAlpha = 1 - alpha;
        r = Math.round(rawR * alpha + DARKROOM_BG_R * invAlpha);
        g = Math.round(rawG * alpha + DARKROOM_BG_G * invAlpha);
        b = Math.round(rawB * alpha + DARKROOM_BG_B * invAlpha);
      }

      const dstIdx = y * ANALYSIS_SIZE + x;
      rBuf[dstIdx] = r;
      gBuf[dstIdx] = g;
      bBuf[dstIdx] = b;

      const lum = computeLuminance(r, g, b);
      lumBuf[dstIdx] = lum;
      lumSum += lum;

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const deltaC = maxC - minC;
      const sat = deltaC / 255;

      const warmthWeight = 0.2 + 0.8 * sat;
      warmthWeightedSum += ((r - b) / 255) * warmthWeight;
      warmthWeightTotal += warmthWeight;

      if (deltaC > 0) {
        let hueSector = 0;
        if (maxC === r) {
          hueSector = (g - b) / deltaC + (g < b ? 6 : 0);
        } else if (maxC === g) {
          hueSector = (b - r) / deltaC + 2;
        } else {
          hueSector = (r - g) / deltaC + 4;
        }
        const hueDeg = (((hueSector * 60) % 360) + 360) % 360;
        const hueRad = (hueDeg * Math.PI) / 180;
        hueCosSum += sat * Math.cos(hueRad);
        hueSinSum += sat * Math.sin(hueRad);
        hueWeightTotal += sat;
      }
    }
  }

  const brightness = clamp(lumSum / PIXEL_COUNT, 0, 1);

  let lumVarSum = 0;
  for (let i = 0; i < PIXEL_COUNT; i++) {
    const diff = (lumBuf[i] ?? 0) - brightness;
    lumVarSum += diff * diff;
  }
  const stdL = Math.sqrt(Math.max(0, lumVarSum / PIXEL_COUNT));
  const contrast = clamp(stdL / CONTRAST_STD_NORM, 0, 1);

  let sobelMagSum = 0;
  const edgeBuf = new Float32Array(PIXEL_COUNT);
  const interiorSpan = ANALYSIS_SIZE - 2;
  for (let y = 1; y < ANALYSIS_SIZE - 1; y++) {
    const rowPrev = (y - 1) * ANALYSIS_SIZE;
    const rowCurr = y * ANALYSIS_SIZE;
    const rowNext = (y + 1) * ANALYSIS_SIZE;
    for (let x = 1; x < ANALYSIS_SIZE - 1; x++) {
      const lTL = lumBuf[rowPrev + x - 1] ?? 0;
      const lTC = lumBuf[rowPrev + x] ?? 0;
      const lTR = lumBuf[rowPrev + x + 1] ?? 0;
      const lML = lumBuf[rowCurr + x - 1] ?? 0;
      const lMR = lumBuf[rowCurr + x + 1] ?? 0;
      const lBL = lumBuf[rowNext + x - 1] ?? 0;
      const lBC = lumBuf[rowNext + x] ?? 0;
      const lBR = lumBuf[rowNext + x + 1] ?? 0;

      const gx = -lTL + lTR - 2 * lML + 2 * lMR - lBL + lBR;
      const gy = -lTL - 2 * lTC - lTR + lBL + 2 * lBC + lBR;
      const mag = Math.hypot(gx, gy) / 4;
      edgeBuf[rowCurr + x] = clamp(mag * TEXTURE_SOBEL_SCALE, 0, 1);
      sobelMagSum += mag;
    }
  }
  const meanSobelMag = sobelMagSum / (interiorSpan * interiorSpan);
  const texture = clamp(meanSobelMag * TEXTURE_SOBEL_SCALE, 0, 1);

  const warmth =
    warmthWeightTotal > 0 ? clamp(warmthWeightedSum / warmthWeightTotal, -1, 1) : 0;
  const mode = mapWarmthToMode(warmth);

  let meanHueDeg = 0;
  if (hueWeightTotal > 0 && Math.hypot(hueCosSum, hueSinSum) >= 1e-6) {
    meanHueDeg = (((Math.atan2(hueSinSum, hueCosSum) * 180) / Math.PI) + 360) % 360;
  }
  const rootMidi = hueToRootMidi(meanHueDeg);

  const filterCutoffHz = Math.round(620 * Math.pow(2400 / 620, brightness));
  const reverbWet = clamp(
    0.70 - texture * 0.32 + (1 - brightness) * 0.12,
    0.25,
    0.85
  );
  const bpm = Math.round(clamp(56 + texture * 22 + contrast * 14, 54, 92));

  const centroids = runDeterministicKMeans(rBuf, gBuf, bBuf, lumBuf);
  const sortedCentroids = centroids
    .map((c, idx) => ({
      ...c,
      lum: computeLuminance(c.r, c.g, c.b),
      idx,
    }))
    .sort((a, b) => {
      if (a.lum !== b.lum) return a.lum - b.lum;
      if (a.r !== b.r) return a.r - b.r;
      if (a.g !== b.g) return a.g - b.g;
      if (a.b !== b.b) return a.b - b.b;
      return a.idx - b.idx;
    });

  const swatchList: SwatchRecord[] = [];
  for (let i = 0; i < K_CLUSTERS; i++) {
    const role = STEM_ROLES[i];
    const c = sortedCentroids[i];
    if (!role || !c) {
      throw new Error('Failed to construct 4-swatch acoustic palette');
    }
    const coverage = c.count / PIXEL_COUNT;
    const rawGain = BASE_STEM_GAINS[role] + (coverage - 0.25) * 0.2;
    const gain = Math.round(clamp(rawGain, 0.45, 0.9) * 1000) / 1000;

    swatchList.push({
      role,
      hex: rgbToHex(c.r, c.g, c.b),
      label: generateSwatchLabel(c.r, c.g, c.b),
      gain,
      muted: false,
    });
  }

  const [s0, s1, s2, s3] = swatchList;
  if (!s0 || !s1 || !s2 || !s3) {
    throw new Error('Failed to build 4-swatch tuple');
  }

  // Build 96x96x4 packed touch grid + 96x96x3 RGB grid
  const grid = new Float32Array(PIXEL_COUNT * 4);
  const rgbGrid = new Uint8Array(PIXEL_COUNT * 3);
  for (let i = 0; i < PIXEL_COUNT; i++) {
    const r = rBuf[i] ?? DARKROOM_BG_R;
    const g = gBuf[i] ?? DARKROOM_BG_G;
    const b = bBuf[i] ?? DARKROOM_BG_B;
    const lum = lumBuf[i] ?? 0;
    const edge = edgeBuf[i] ?? 0;
    const hsl = rgbToHsl(r, g, b);
    const pxWarmth = clamp((r - b) / 255, -1, 1);

    const gIdx = i * 4;
    grid[gIdx] = lum;
    grid[gIdx + 1] = pxWarmth;
    grid[gIdx + 2] = edge;
    grid[gIdx + 3] = hsl.s;

    const cIdx = i * 3;
    rgbGrid[cIdx] = Math.round(clamp(r, 0, 255));
    rgbGrid[cIdx + 1] = Math.round(clamp(g, 0, 255));
    rgbGrid[cIdx + 2] = Math.round(clamp(b, 0, 255));
  }

  // Compute 24 vertical spatial slices (left -> right) for living playhead scan
  const sliceWidth = ANALYSIS_SIZE / SPATIAL_SLICE_COUNT;
  const slices: SpatialSlice[] = [];
  for (let s = 0; s < SPATIAL_SLICE_COUNT; s++) {
    const xStart = Math.floor(s * sliceWidth);
    const xEnd = Math.min(ANALYSIS_SIZE, Math.floor((s + 1) * sliceWidth));
    let sumLum = 0;
    let sumWarm = 0;
    let sumEdge = 0;
    let sumSat = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sHueCos = 0;
    let sHueSin = 0;
    let sHueW = 0;
    let yWeightSum = 0;
    let yLumSum = 0;
    let count = 0;

    for (let y = 0; y < ANALYSIS_SIZE; y++) {
      const yNormUp = 1 - y / (ANALYSIS_SIZE - 1);
      const rowOff = y * ANALYSIS_SIZE;
      for (let x = xStart; x < xEnd; x++) {
        const idx = rowOff + x;
        const r = rBuf[idx] ?? DARKROOM_BG_R;
        const g = gBuf[idx] ?? DARKROOM_BG_G;
        const b = bBuf[idx] ?? DARKROOM_BG_B;
        const lum = lumBuf[idx] ?? 0;
        const edge = edgeBuf[idx] ?? 0;
        const hsl = rgbToHsl(r, g, b);
        const pxWarmth = clamp((r - b) / 255, -1, 1);

        sumLum += lum;
        sumWarm += pxWarmth;
        sumEdge += edge;
        sumSat += hsl.s;
        sumR += r;
        sumG += g;
        sumB += b;

        const hw = hsl.s * (0.35 + lum * 0.65);
        if (hw > 0.02) {
          const rad = (hsl.h * Math.PI) / 180;
          sHueCos += Math.cos(rad) * hw;
          sHueSin += Math.sin(rad) * hw;
          sHueW += hw;
        }

        const lumW = lum + 0.05;
        yWeightSum += yNormUp * lumW;
        yLumSum += lumW;
        count += 1;
      }
    }

    const inv = count > 0 ? 1 / count : 0;
    let sliceHue = meanHueDeg;
    if (sHueW > 0 && Math.hypot(sHueCos, sHueSin) >= 1e-6) {
      sliceHue = (((Math.atan2(sHueSin, sHueCos) * 180) / Math.PI) + 360) % 360;
    }

    slices.push({
      index: s,
      luminance: Math.round(clamp(sumLum * inv, 0, 1) * 1000) / 1000,
      warmth: Math.round(clamp(sumWarm * inv, -1, 1) * 1000) / 1000,
      edgeEnergy: Math.round(clamp(sumEdge * inv, 0, 1) * 1000) / 1000,
      hue: Math.round(sliceHue * 10) / 10,
      saturation: Math.round(clamp(sumSat * inv, 0, 1) * 1000) / 1000,
      verticalCentroid: Math.round(clamp(yLumSum > 0 ? yWeightSum / yLumSum : 0.5, 0, 1) * 1000) / 1000,
      hex: rgbToHex(sumR * inv, sumG * inv, sumB * inv),
    });
  }

  let dominantAccentHex = s3.hex;
  let bestAccentScore = -1;
  for (const sw of [s1, s2, s3]) {
    const r = Number.parseInt(sw.hex.slice(1, 3), 16);
    const g = Number.parseInt(sw.hex.slice(3, 5), 16);
    const b = Number.parseInt(sw.hex.slice(5, 7), 16);
    const hsl = rgbToHsl(r, g, b);
    const readability = hsl.l >= 0.35 && hsl.l <= 0.85 ? 1 : 0.45;
    const score = hsl.s * readability + hsl.l * 0.2;
    if (score > bestAccentScore) {
      bestAccentScore = score;
      dominantAccentHex = sw.hex;
    }
  }

  const kelvinEstimate = Math.round(clamp(5600 - warmth * 3000, 2400, 9500));

  const recipe: AcousticRecipe = {
    mode,
    rootMidi,
    warmth,
    brightness,
    contrast,
    texture,
    filterCutoffHz,
    reverbWet,
    swatches: [s0, s1, s2, s3],
    bpm,
    lens: 'natural',
    slices,
  };

  return {
    recipe,
    slices,
    bpm,
    width: ANALYSIS_SIZE,
    height: ANALYSIS_SIZE,
    grid,
    rgbGrid,
    dominantAccentHex,
    kelvinEstimate,
  };
}

export function analyzePixelData(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): AcousticRecipe {
  return analyzePixelDataFull(rgba, width, height).recipe;
}

export function probePixelAt(
  analysis: ImageAnalysisResult,
  xNorm: number,
  yNorm: number
): PixelProbeSample {
  const cx = clamp(xNorm, 0, 1);
  const cy = clamp(yNorm, 0, 1);
  const px = Math.min(analysis.width - 1, Math.max(0, Math.round(cx * (analysis.width - 1))));
  const py = Math.min(analysis.height - 1, Math.max(0, Math.round(cy * (analysis.height - 1))));

  let sumLum = 0;
  let sumWarm = 0;
  let sumEdge = 0;
  let sumSat = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  for (let dy = -2; dy <= 2; dy++) {
    const ny = py + dy;
    if (ny < 0 || ny >= analysis.height) continue;
    for (let dx = -2; dx <= 2; dx++) {
      const nx = px + dx;
      if (nx < 0 || nx >= analysis.width) continue;
      const idx = ny * analysis.width + nx;
      const gIdx = idx * 4;
      const cIdx = idx * 3;
      sumLum += analysis.grid[gIdx] ?? 0;
      sumWarm += analysis.grid[gIdx + 1] ?? 0;
      sumEdge += analysis.grid[gIdx + 2] ?? 0;
      sumSat += analysis.grid[gIdx + 3] ?? 0;
      sumR += analysis.rgbGrid[cIdx] ?? 0;
      sumG += analysis.rgbGrid[cIdx + 1] ?? 0;
      sumB += analysis.rgbGrid[cIdx + 2] ?? 0;
      count += 1;
    }
  }

  const inv = count > 0 ? 1 / count : 1;
  const luminance = clamp(sumLum * inv, 0, 1);
  const warmth = clamp(sumWarm * inv, -1, 1);
  const edgeEnergy = clamp(sumEdge * inv, 0, 1);
  const saturation = clamp(sumSat * inv, 0, 1);
  const hex = rgbToHex(sumR * inv, sumG * inv, sumB * inv);

  const scaleIntervals = SCALES_BY_MODE[analysis.recipe.mode];
  const yUp = 1 - cy;
  const totalSteps = scaleIntervals.length * 2;
  const stepIdx = Math.min(
    totalSteps - 1,
    Math.max(0, Math.floor((yUp * 0.72 + luminance * 0.28) * totalSteps))
  );
  const octave = Math.floor(stepIdx / scaleIntervals.length);
  const degree = scaleIntervals[stepIdx % scaleIntervals.length] ?? 0;
  const midiNote = analysis.recipe.rootMidi + 12 + octave * 12 + degree;

  const semanticHit = analysis.semantic
    ? findObjectAtNormalizedPoint(analysis.semantic.record.objects, cx, cy)
    : null;

  const sample: PixelProbeSample = {
    xNorm: cx,
    yNorm: cy,
    luminance,
    warmth,
    edgeEnergy,
    saturation,
    hex,
    midiNote,
    noteName: midiToNoteName(midiNote),
  };
  if (semanticHit) {
    sample.objectName = semanticHit.objectName;
    if (semanticHit.material) {
      sample.material = semanticHit.material;
    }
  }
  return sample;
}

function getSourceDimensions(source: CanvasImageSource): {
  width: number;
  height: number;
} {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (typeof VideoFrame !== 'undefined' && source instanceof VideoFrame) {
    return { width: source.displayWidth, height: source.displayHeight };
  }
  if (typeof SVGImageElement !== 'undefined' && source instanceof SVGImageElement) {
    return {
      width: source.width.baseVal.value,
      height: source.height.baseVal.value,
    };
  }
  if ('naturalWidth' in source && 'naturalHeight' in source) {
    const w = source.naturalWidth;
    const h = source.naturalHeight;
    if (typeof w === 'number' && typeof h === 'number') {
      return { width: w, height: h };
    }
  }
  if ('videoWidth' in source && 'videoHeight' in source) {
    const w = source.videoWidth;
    const h = source.videoHeight;
    if (typeof w === 'number' && typeof h === 'number') {
      return { width: w, height: h };
    }
  }
  if ('width' in source && 'height' in source) {
    const w = source.width;
    const h = source.height;
    if (typeof w === 'number' && typeof h === 'number') {
      return { width: w, height: h };
    }
  }
  return { width: 0, height: 0 };
}

export function analyzeImageSourceFull(source: CanvasImageSource): ImageAnalysisResult {
  const { width, height } = getSourceDimensions(source);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Image source must have positive intrinsic dimensions');
  }

  if (typeof document === 'undefined') {
    throw new Error('analyzeImageSourceFull requires a browser document environment');
  }

  const canvas = document.createElement('canvas');
  canvas.width = ANALYSIS_SIZE;
  canvas.height = ANALYSIS_SIZE;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas rendering context');
  }

  ctx.drawImage(source, 0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
  const imageData = ctx.getImageData(0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
  return analyzePixelDataFull(imageData.data, imageData.width, imageData.height);
}

export function analyzeImageSource(source: CanvasImageSource): AcousticRecipe {
  return analyzeImageSourceFull(source).recipe;
}

export function analyzeImageUrlFull(url: string): Promise<ImageAnalysisResult> {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return Promise.reject(new Error('Image URL must be a non-empty string'));
  }
  if (typeof Image === 'undefined') {
    return Promise.reject(
      new Error('analyzeImageUrlFull requires a browser Image constructor')
    );
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
    };

    img.onload = () => {
      cleanup();
      try {
        if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
          reject(new Error(`Loaded image has invalid dimensions: ${url}`));
          return;
        }
        resolve(analyzeImageSourceFull(img));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };

    img.onerror = () => {
      cleanup();
      reject(new Error(`Failed to load image from URL: ${url}`));
    };

    img.src = url;
  });
}

export async function analyzeImageUrl(url: string): Promise<AcousticRecipe> {
  return (await analyzeImageUrlFull(url)).recipe;
}

export async function analyzeImageFileFull(file: Blob): Promise<ImageAnalysisResult> {
  if (!(file instanceof Blob)) {
    throw new Error('Expected a Blob or File instance');
  }

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      if (bitmap.width <= 0 || bitmap.height <= 0) {
        throw new Error('Decoded image bitmap has non-positive dimensions');
      }
      return analyzeImageSourceFull(bitmap);
    } catch (err) {
      if (typeof URL === 'undefined' || typeof Image === 'undefined') {
        throw err;
      }
    } finally {
      if (bitmap) {
        bitmap.close();
      }
    }
  }

  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Image file decoding is not supported in this environment');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    return await analyzeImageUrlFull(objectUrl);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function analyzeImageFile(file: Blob): Promise<AcousticRecipe> {
  return (await analyzeImageFileFull(file)).recipe;
}
