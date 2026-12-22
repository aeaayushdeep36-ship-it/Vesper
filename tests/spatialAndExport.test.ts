import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type {
  AcousticRecipe,
  ImageAnalysisResult,
  PixelProbeSample,
} from '../src/types/postcard.ts';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';

interface SpatialAnalyzerModule {
  SPATIAL_SLICE_COUNT: number;
  analyzePixelDataFull: (
    rgba: Uint8ClampedArray,
    width: number,
    height: number
  ) => ImageAnalysisResult;
  probePixelAt: (
    analysis: ImageAnalysisResult,
    xNorm: number,
    yNorm: number
  ) => PixelProbeSample;
}

interface LightPlateModule {
  renderLightPlatePixels: (
    kind: 'caustic' | 'prism' | 'aurora' | 'eclipse',
    seed: number,
    width: number,
    height: number
  ) => Uint8ClampedArray;
}

interface WavExportModule {
  encodeStereoWav: (
    left: Float32Array,
    right: Float32Array,
    sampleRate: number
  ) => Uint8Array;
}

interface ServerSecurityModule {
  validateRecipe: (input: unknown) => AcousticRecipe | null;
}

function makeGradientFrame(width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const nx = x / Math.max(1, width - 1);
      const ny = y / Math.max(1, height - 1);
      out[idx] = Math.round(nx * 240);
      out[idx + 1] = Math.round((1 - ny) * 180);
      out[idx + 2] = Math.round((1 - nx) * 210);
      out[idx + 3] = 255;
    }
  }
  return out;
}

describe('Spatial analyzer, procedural light plates, WAV encoder, and zero-hardcoded-asset invariants', () => {
  let analyzer: SpatialAnalyzerModule;
  let plates: LightPlateModule;
  let wavExport: WavExportModule;
  let security: ServerSecurityModule;

  before(async () => {
    analyzer = await loadSrcModule<SpatialAnalyzerModule>('/src/audio/imageAnalyzer.ts');
    plates = await loadSrcModule<LightPlateModule>('/src/audio/lightPlateGenerator.ts');
    wavExport = await loadSrcModule<WavExportModule>('/src/audio/wavExport.ts');
    security = (await import('../dist-server/middleware/security.js')) as ServerSecurityModule;
  });

  after(async () => {
    await closeLoader();
  });

  it('extracts 24 spatial slices, touch grid, and probes pixels deterministically', () => {
    const pixels = makeGradientFrame(96, 96);
    const res = analyzer.analyzePixelDataFull(pixels, 96, 96);

    assert.equal(res.slices.length, analyzer.SPATIAL_SLICE_COUNT);
    assert.equal(res.width, 96);
    assert.equal(res.height, 96);
    assert.equal(res.grid.length, 96 * 96 * 4);
    assert.equal(res.rgbGrid.length, 96 * 96 * 3);
    assert.ok(res.bpm >= 48 && res.bpm <= 112);
    assert.ok(res.kelvinEstimate >= 2400 && res.kelvinEstimate <= 9500);
    assert.match(res.dominantAccentHex, /^#[0-9A-F]{6}$/);

    // Left side is blue/cool, right side is red/warm
    const leftSlice = res.slices[0]!;
    const rightSlice = res.slices[res.slices.length - 1]!;
    assert.ok(rightSlice.warmth > leftSlice.warmth);

    // Touch-to-Hear probe: top of frame maps higher in MIDI pitch than bottom
    const topProbe = analyzer.probePixelAt(res, 0.5, 0.05);
    const bottomProbe = analyzer.probePixelAt(res, 0.5, 0.95);
    assert.ok(topProbe.midiNote > bottomProbe.midiNote);
    assert.match(topProbe.hex, /^#[0-9A-F]{6}$/);
    assert.ok(topProbe.noteName.length >= 2);
  });

  it('generates distinct mathematical light plates with distinct acoustic recipes', () => {
    const kinds = ['caustic', 'prism', 'aurora', 'eclipse'] as const;
    const signatures = new Set<string>();

    for (const kind of kinds) {
      const px = plates.renderLightPlatePixels(kind, 1337, 96, 96);
      assert.equal(px.length, 96 * 96 * 4);
      const analyzed = analyzer.analyzePixelDataFull(px, 96, 96);
      signatures.add(
        `${analyzed.recipe.mode}:${analyzed.recipe.rootMidi}:${analyzed.recipe.filterCutoffHz}`
      );
    }

    assert.ok(
      signatures.size >= 3,
      `Expected distinct recipes across plates, got ${signatures.size}`
    );
  });

  it('encodes valid 16-bit stereo RIFF/WAVE binary with saturation clamping', () => {
    const sampleRate = 44100;
    const frames = 100;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    left[0] = 1.5;
    right[0] = -1.5;
    left[1] = 0.5;
    right[1] = -0.5;

    const wav = wavExport.encodeStereoWav(left, right, sampleRate);
    assert.equal(wav.byteLength, 44 + frames * 4);

    const ascii = (start: number, len: number): string =>
      String.fromCharCode(...wav.slice(start, start + len));
    assert.equal(ascii(0, 4), 'RIFF');
    assert.equal(ascii(8, 4), 'WAVE');
    assert.equal(ascii(12, 4), 'fmt ');
    assert.equal(ascii(36, 4), 'data');

    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    assert.equal(view.getUint16(22, true), 2);
    assert.equal(view.getUint32(24, true), sampleRate);
    assert.equal(view.getInt16(44, true), 32767);
    assert.equal(view.getInt16(46, true), -32768);
  });

  it('validates and sanitizes spatial slices, bpm, and lens on the Express server', () => {
    const pixels = makeGradientFrame(96, 96);
    const { recipe } = analyzer.analyzePixelDataFull(pixels, 96, 96);

    const valid = security.validateRecipe({ ...recipe, lens: 'nocturne' });
    assert.ok(valid !== null);
    assert.equal(valid.slices?.length, analyzer.SPATIAL_SLICE_COUNT);
    assert.equal(valid.lens, 'nocturne');

    const clampedBpm = security.validateRecipe({ ...recipe, bpm: 999 });
    assert.ok(clampedBpm !== null);
    assert.equal(clampedBpm.bpm, 140);

    const strippedLens = security.validateRecipe({ ...recipe, lens: 'invalid_lens' });
    assert.ok(strippedLens !== null);
    assert.equal(strippedLens.lens, undefined);

    assert.equal(security.validateRecipe({ ...recipe, mode: 'bogus_mode' }), null);
  });

  it('guarantees zero hardcoded /scenes/ JPEGs or PRESET_SCENES in production source', () => {
    const repoRoot = path.resolve(process.cwd());
    assert.equal(
      fs.existsSync(path.join(repoRoot, 'public', 'scenes')),
      false,
      'public/scenes must not exist'
    );

    const srcDir = path.join(repoRoot, 'src');
    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else if (/\.(ts|tsx|css)$/.test(entry.name)) files.push(full);
      }
      return files;
    };

    for (const file of walk(srcDir)) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(
        content.includes('/scenes/'),
        false,
        `Found forbidden /scenes/ reference in ${file}`
      );
      assert.equal(
        content.includes('PRESET_SCENES'),
        false,
        `Found forbidden PRESET_SCENES reference in ${file}`
      );
    }
  });
});
