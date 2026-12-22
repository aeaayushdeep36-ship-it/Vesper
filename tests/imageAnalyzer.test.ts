import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';
import type { AcousticRecipe, StemRole } from '../src/types/postcard.ts';

interface ImageAnalyzerModule {
  ANALYSIS_SIZE: number;
  analyzePixelData: (rgba: Uint8ClampedArray, width: number, height: number) => AcousticRecipe;
}

const EXPECTED_ROLES: readonly [StemRole, StemRole, StemRole, StemRole] = [
  'sub',
  'chord',
  'air',
  'shimmer',
];

function relativeLuminanceFromHex(hex: string): number {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function assertValidRecipe(recipe: AcousticRecipe): void {
  assert.ok(['dorian', 'minor9', 'sus2', 'lydian'].includes(recipe.mode), `Invalid mode: ${recipe.mode}`);
  assert.ok(Number.isInteger(recipe.rootMidi) && recipe.rootMidi >= 45 && recipe.rootMidi <= 60);
  assert.ok(Number.isFinite(recipe.warmth) && recipe.warmth >= -1 && recipe.warmth <= 1);
  assert.ok(Number.isFinite(recipe.brightness) && recipe.brightness >= 0 && recipe.brightness <= 1);
  assert.ok(Number.isFinite(recipe.contrast) && recipe.contrast >= 0 && recipe.contrast <= 1);
  assert.ok(Number.isFinite(recipe.texture) && recipe.texture >= 0 && recipe.texture <= 1);
  assert.ok(
    Number.isInteger(recipe.filterCutoffHz) &&
      recipe.filterCutoffHz >= 620 &&
      recipe.filterCutoffHz <= 2400,
    `Expected filterCutoffHz integer in [620, 2400], got ${recipe.filterCutoffHz}`,
  );
  assert.ok(Number.isFinite(recipe.reverbWet) && recipe.reverbWet >= 0.25 && recipe.reverbWet <= 0.85);

  assert.equal(recipe.swatches.length, 4);
  let prevLum = -1;
  for (let i = 0; i < 4; i++) {
    const swatch = recipe.swatches[i]!;
    assert.equal(swatch.role, EXPECTED_ROLES[i]);
    assert.match(swatch.hex, /^#[0-9A-F]{6}$/);
    assert.equal(typeof swatch.label, 'string');
    assert.ok(swatch.label.length >= 1 && swatch.label.length <= 32);
    assert.ok(Number.isFinite(swatch.gain) && swatch.gain >= 0 && swatch.gain <= 1);
    assert.equal(swatch.muted, false);

    const lum = relativeLuminanceFromHex(swatch.hex);
    assert.ok(lum >= prevLum - 1e-9, `Swatches not sorted ascending by luminance at index ${i}`);
    prevLum = lum;
  }
}

function makeSolidBuffer(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

function makeBandBuffer(
  width: number,
  height: number,
  bands: readonly (readonly [number, number, number])[],
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const bandIdx = Math.min(bands.length - 1, Math.floor((y / height) * bands.length));
    const [r, g, b] = bands[bandIdx]!;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

function makeSmoothGradientBuffer(width: number, height: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const t = y / Math.max(1, height - 1);
    const r = Math.round(25 + t * 180);
    const g = Math.round(35 + t * 150);
    const b = Math.round(55 + t * 120);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

function makeCheckerboardBuffer(width: number, height: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // 2x2 block checkerboard avoids 1px Nyquist cancellation in 3x3 Sobel
      const isLight = (Math.floor(x / 2) + Math.floor(y / 2)) % 2 === 0;
      const v = isLight ? 245 : 12;
      const idx = (y * width + x) * 4;
      buf[idx] = v;
      buf[idx + 1] = v;
      buf[idx + 2] = v;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

after(async () => {
  await closeLoader();
});

describe('src/audio/imageAnalyzer.ts', () => {
  let analyzer: ImageAnalyzerModule;

  before(async () => {
    analyzer = await loadSrcModule<ImageAnalyzerModule>('/src/audio/imageAnalyzer.ts');
  });

  it('exports ANALYSIS_SIZE === 96 and produces deterministic results on repeated runs', () => {
    assert.equal(analyzer.ANALYSIS_SIZE, 96);

    const buf = makeBandBuffer(96, 96, [
      [18, 28, 48],
      [48, 72, 110],
      [130, 145, 175],
      [215, 225, 240],
    ]);

    const first = analyzer.analyzePixelData(buf, 96, 96);
    const second = analyzer.analyzePixelData(new Uint8ClampedArray(buf), 96, 96);

    assertValidRecipe(first);
    assert.deepEqual(first, second);
  });

  it('resamples non-96x96 buffers deterministically and matches equivalent 96x96 geometry', () => {
    const small = makeBandBuffer(48, 48, [
      [20, 30, 60],
      [80, 90, 130],
      [160, 140, 120],
      [230, 210, 180],
    ]);
    const native = makeBandBuffer(96, 96, [
      [20, 30, 60],
      [80, 90, 130],
      [160, 140, 120],
      [230, 210, 180],
    ]);

    const smallRecipeA = analyzer.analyzePixelData(small, 48, 48);
    const smallRecipeB = analyzer.analyzePixelData(small, 48, 48);
    const nativeRecipe = analyzer.analyzePixelData(native, 96, 96);
    const wideRecipe = analyzer.analyzePixelData(
      makeSolidBuffer(128, 96, 180, 140, 100),
      128,
      96,
    );

    assertValidRecipe(smallRecipeA);
    assertValidRecipe(wideRecipe);
    assert.deepEqual(smallRecipeA, smallRecipeB);
    assert.deepEqual(smallRecipeA, nativeRecipe);
  });

  it('throws on invalid dimensions or undersized pixel buffers', () => {
    const validBuf = makeSolidBuffer(96, 96, 50, 60, 70);
    assert.throws(() => analyzer.analyzePixelData(validBuf, 0, 96));
    assert.throws(() => analyzer.analyzePixelData(validBuf, 96, 0));
    assert.throws(() => analyzer.analyzePixelData(validBuf, -96, 96));
    assert.throws(() => analyzer.analyzePixelData(validBuf, 96, -1));
    assert.throws(() => analyzer.analyzePixelData(validBuf, 96.5, 96));
    assert.throws(() => analyzer.analyzePixelData(new Uint8ClampedArray(96 * 96 * 4 - 1), 96, 96));
  });

  it('extracts 4 luminance-sorted swatches strictly matching sub, chord, air, shimmer', () => {
    const buf = makeBandBuffer(96, 96, [
      [15, 22, 34],
      [62, 85, 112],
      [142, 160, 178],
      [232, 224, 210],
    ]);

    const recipe = analyzer.analyzePixelData(buf, 96, 96);
    assertValidRecipe(recipe);

    assert.equal(recipe.swatches[0].role, 'sub');
    assert.equal(recipe.swatches[1].role, 'chord');
    assert.equal(recipe.swatches[2].role, 'air');
    assert.equal(recipe.swatches[3].role, 'shimmer');
  });

  it('handles uniform, 2-color, grayscale, fully transparent, and semi-transparent buffers without NaN', () => {
    const uniform = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 51, 102, 153), 96, 96);
    assertValidRecipe(uniform);
    assert.ok(uniform.contrast < 1e-6, `Expected near-zero contrast, got ${uniform.contrast}`);

    const twoColor = analyzer.analyzePixelData(
      makeBandBuffer(96, 96, [
        [16, 32, 48],
        [224, 192, 160],
      ]),
      96,
      96,
    );
    assertValidRecipe(twoColor);

    const grayscale = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 128, 128, 128), 96, 96);
    assertValidRecipe(grayscale);

    const transparent = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 255, 10, 10, 0), 96, 96);
    assertValidRecipe(transparent);
    assert.equal(transparent.swatches[0].hex, '#09090B');

    const semiTransparent = analyzer.analyzePixelData(
      makeSolidBuffer(96, 96, 255, 255, 255, 128),
      96,
      96,
    );
    assertValidRecipe(semiTransparent);
    assert.ok(semiTransparent.brightness > transparent.brightness);
    assert.ok(semiTransparent.brightness < 0.7);
  });

  it('maps warmth to the 4 canonical MusicalMode thresholds', () => {
    const cool = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 20, 60, 220), 96, 96);
    assert.ok(cool.warmth < -0.15);
    assert.equal(cool.mode, 'dorian');

    const neutral = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 100, 110, 120), 96, 96);
    assert.ok(neutral.warmth >= -0.15 && neutral.warmth < 0.05);
    assert.equal(neutral.mode, 'minor9');

    const warmNeutral = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 145, 130, 110), 96, 96);
    assert.ok(warmNeutral.warmth >= 0.05 && warmNeutral.warmth < 0.22);
    assert.equal(warmNeutral.mode, 'sus2');

    const warmAmber = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 235, 160, 40), 96, 96);
    assert.ok(warmAmber.warmth >= 0.22);
    assert.equal(warmAmber.mode, 'lydian');
  });

  it('computes brightness-to-filterCutoffHz, contrast, and Sobel texture differentiation', () => {
    const dark = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 8, 8, 10), 96, 96);
    const bright = analyzer.analyzePixelData(makeSolidBuffer(96, 96, 245, 245, 245), 96, 96);
    assert.ok(dark.filterCutoffHz >= 620 && dark.filterCutoffHz < 750);
    assert.ok(bright.filterCutoffHz <= 2400 && bright.filterCutoffHz > 2200);
    assert.ok(bright.filterCutoffHz > dark.filterCutoffHz);

    const smooth = analyzer.analyzePixelData(makeSmoothGradientBuffer(96, 96), 96, 96);
    const sharp = analyzer.analyzePixelData(makeCheckerboardBuffer(96, 96), 96, 96);
    assertValidRecipe(smooth);
    assertValidRecipe(sharp);

    assert.ok(smooth.texture < 0.18, `Expected smooth texture < 0.18, got ${smooth.texture}`);
    assert.ok(sharp.texture > 0.35, `Expected checkerboard texture > 0.35, got ${sharp.texture}`);
    assert.ok(sharp.contrast > 0.8, `Expected high contrast > 0.8, got ${sharp.contrast}`);
  });
});
