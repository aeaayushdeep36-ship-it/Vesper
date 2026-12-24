import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { after, before, describe, it } from 'node:test';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';
import type {
  ImageAnalysisResult,
  MirageSemanticRecord,
  PixelProbeSample,
} from '../src/types/postcard.ts';

interface ImageAnalyzerModule {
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

interface SemanticFusionModule {
  parseMirageRawJson: (
    rawJson: string,
    latencyMs: number,
    engineVersion?: string
  ) => MirageSemanticRecord | null;
  fuseOpticalAndMirage: (
    analysis: ImageAnalysisResult,
    record: MirageSemanticRecord
  ) => ImageAnalysisResult;
  findObjectAtNormalizedPoint: (
    objects: MirageSemanticRecord['objects'],
    xNorm: number,
    yNorm: number
  ) => { objectName: string; material?: string } | null;
}

function makeSolidRgba(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

describe('Cactus Mirage dual-plane semantic fusion & real WASM integration', () => {
  let analyzer: ImageAnalyzerModule;
  let fusion: SemanticFusionModule;

  before(async () => {
    analyzer = await loadSrcModule<ImageAnalyzerModule>('/src/audio/imageAnalyzer.ts');
    fusion = await loadSrcModule<SemanticFusionModule>('/src/audio/semanticFusion.ts');
  });

  after(async () => {
    await closeLoader();
  });

  it('parses Mirage JSON, clamps 0-1000 boxes, filters low-confidence noise, and handles invalid input', () => {
    assert.equal(fusion.parseMirageRawJson('', 10), null);
    assert.equal(fusion.parseMirageRawJson('{invalid', 10), null);

    const raw = JSON.stringify({
      scene: {
        setting: 'coastal street',
        lighting: 'golden hour sunlight',
        weather: 'clear',
      },
      objects: [
        {
          id: 1,
          name: 'vintage tram',
          bbox: [-10, 200, 520, 880],
          score: 0.89,
          description: { color: 'yellow', material: 'metal' },
        },
        {
          id: 2,
          name: 'faint noise',
          bbox: [10, 10, 50, 50],
          score: 0.12,
        },
      ],
    });

    const parsed = fusion.parseMirageRawJson(raw, 1140, '4.2.2');
    assert.ok(parsed);
    assert.equal(parsed.engineVersion, '4.2.2');
    assert.equal(parsed.latencyMs, 1140);
    assert.equal(parsed.scene.setting, 'coastal street');
    assert.equal(parsed.objects.length, 1);
    assert.deepEqual(parsed.objects[0]?.bbox, [0, 200, 520, 880]);
    assert.equal(parsed.objects[0]?.description?.material, 'metal');
  });

  it('fuses vast vs intimate scenes and object materials alongside optical math without mutating optical swatches', () => {
    // Neutral mid-grey photograph so optical baseline is balanced
    const base = analyzer.analyzePixelDataFull(makeSolidRgba(64, 64, 128, 128, 128), 64, 64);

    const vastRecord: MirageSemanticRecord = {
      scene: {
        setting: 'ocean horizon',
        lighting: 'golden hour sunset',
        weather: 'windy',
      },
      objects: [
        {
          id: 1,
          name: 'glass lighthouse',
          bbox: [500, 120, 720, 820],
          score: 0.91,
          description: { material: 'glass', color: 'white' },
        },
        {
          id: 2,
          name: 'ocean waves',
          bbox: [0, 500, 1000, 1000],
          score: 0.82,
          description: { material: 'water' },
        },
      ],
      latencyMs: 980,
      engineVersion: '4.2.2',
    };

    const intimateRecord: MirageSemanticRecord = {
      scene: {
        setting: 'indoor wooden studio desk',
        lighting: 'dim overcast shadow',
      },
      objects: [
        {
          id: 1,
          name: 'stone mug',
          bbox: [200, 300, 420, 680],
          score: 0.86,
          description: { material: 'stone' },
        },
      ],
      latencyMs: 920,
      engineVersion: '4.2.2',
    };

    const vastFused = fusion.fuseOpticalAndMirage(base, vastRecord);
    const intimateFused = fusion.fuseOpticalAndMirage(base, intimateRecord);

    // Space & reverb differentiation
    assert.equal(vastFused.semantic?.spaceTag, 'vast');
    assert.equal(intimateFused.semantic?.spaceTag, 'intimate');
    assert.ok(vastFused.recipe.reverbWet > base.recipe.reverbWet);
    assert.ok(intimateFused.recipe.reverbWet < base.recipe.reverbWet);

    // Optical swatch colors & labels preserved verbatim
    for (let i = 0; i < 4; i++) {
      assert.equal(vastFused.recipe.swatches[i]?.hex, base.recipe.swatches[i]?.hex);
      assert.equal(vastFused.recipe.swatches[i]?.label, base.recipe.swatches[i]?.label);
    }

    // Material-aware stem weighting (glass -> shimmer, water -> air, stone -> sub)
    assert.ok((vastFused.semantic?.materialWeights.shimmer ?? 0) > 0);
    assert.ok((vastFused.semantic?.materialWeights.air ?? 0) > 0);
    assert.ok((intimateFused.semantic?.materialWeights.sub ?? 0) > 0);

    // 24-slice bounding-box projection: slices 12..17 cover x=[500..720]
    assert.equal(vastFused.slices.length, 24);
    assert.equal(vastFused.slices[14]?.objectTag, 'glass lighthouse');
    assert.equal(vastFused.slices[14]?.materialTag, 'glass');
    assert.ok((vastFused.slices[14]?.semanticBoost ?? 0) > 0);

    // Editorial auto-title
    assert.equal(vastFused.semantic?.autoTitle, 'Golden Hour · Glass Lighthouse');

    // Touch-to-Hear probe hit-testing favors foreground object over full-frame ocean
    const hitLighthouse = analyzer.probePixelAt(vastFused, 0.6, 0.55);
    assert.equal(hitLighthouse.objectName, 'glass lighthouse');
    assert.equal(hitLighthouse.material, 'glass');

    const hitOcean = analyzer.probePixelAt(vastFused, 0.15, 0.8);
    assert.equal(hitOcean.objectName, 'ocean waves');
    assert.equal(hitOcean.material, 'water');
  });

  it('executes real Cactus Mirage WASM (cactus.wasm + mirage.cact) end-to-end and fuses with optical math', async () => {
    const modelDir = path.join(process.cwd(), 'public', 'models', 'mirage');
    const gluePath = path.join(modelDir, 'cactus.js');
    const wasmPath = path.join(modelDir, 'cactus.wasm');
    const cactPath = path.join(modelDir, 'mirage.cact');

    assert.ok(fs.existsSync(gluePath), 'Expected public/models/mirage/cactus.js');
    assert.ok(fs.existsSync(wasmPath), 'Expected public/models/mirage/cactus.wasm');
    assert.ok(fs.existsSync(cactPath), 'Expected public/models/mirage/mirage.cact');

    interface CactusModule {
      HEAPU8: Uint8Array;
      _malloc: (n: number) => number;
      _free: (p: number) => void;
      _cactus_load: (p: number, len: bigint) => number;
      _cactus_models: () => number;
      _cactus_describe: (
        rgb: number,
        w: number,
        h: number,
        opt: number,
        lang: number,
        kw: number,
        out: number,
        cap: number
      ) => number;
      UTF8ToString: (p: number) => string;
    }

    const code = fs.readFileSync(gluePath, 'utf8');
    const cjsRequire = createRequire(import.meta.url);
    const mod: { exports: unknown } = { exports: {} };
    vm.runInThisContext(
      `(function(module, exports, require, __filename, __dirname){${code}\n})`
    )(mod, mod.exports, cjsRequire, gluePath, modelDir);
    const createCactus = mod.exports as (arg: { wasmBinary: Uint8Array }) => Promise<CactusModule>;

    const M = await createCactus({ wasmBinary: new Uint8Array(fs.readFileSync(wasmPath)) });
    const cactBytes = new Uint8Array(fs.readFileSync(cactPath));
    const cactPtr = M._malloc(cactBytes.length);
    M.HEAPU8.set(cactBytes, cactPtr);
    const loadRc = M._cactus_load(cactPtr, BigInt(cactBytes.length));
    M._free(cactPtr);

    assert.equal(loadRc, 0);
    assert.ok((M._cactus_models() & 4) !== 0, 'Expected CACTUS_VISION bit active');

    // Build a 64x64 warm-sunset-over-cool-sea test frame
    const w = 64;
    const h = 64;
    const rgb = new Uint8Array(w * h * 3);
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx3 = (y * w + x) * 3;
        const idx4 = (y * w + x) * 4;
        const r = y < 32 ? 235 : 35;
        const g = y < 32 ? 150 : 65;
        const b = y < 32 ? 75 : 135;
        rgb[idx3] = r;
        rgb[idx3 + 1] = g;
        rgb[idx3 + 2] = b;
        rgba[idx4] = r;
        rgba[idx4 + 1] = g;
        rgba[idx4 + 2] = b;
        rgba[idx4 + 3] = 255;
      }
    }

    const enc = new TextEncoder();
    const allocStr = (s: string): number => {
      const b = enc.encode(s);
      const p = M._malloc(b.length + 1);
      M.HEAPU8.set(b, p);
      M.HEAPU8[p + b.length] = 0;
      return p;
    };

    const rgbPtr = M._malloc(rgb.length);
    M.HEAPU8.set(rgb, rgbPtr);
    const optPtr = allocStr(
      JSON.stringify({
        sections: ['scene', 'objects'],
        fields: ['bbox', 'score', 'description'],
        max_objects: 8,
        max_tokens: 256,
      })
    );
    const langPtr = allocStr('en');
    const outCap = 131072;
    const outPtr = M._malloc(outCap);

    const t0 = Date.now();
    const tokens = M._cactus_describe(rgbPtr, w, h, optPtr, langPtr, 0, outPtr, outCap);
    const elapsedMs = Date.now() - t0;
    const rawJson = M.UTF8ToString(outPtr);

    M._free(rgbPtr);
    M._free(optPtr);
    M._free(langPtr);
    M._free(outPtr);

    assert.ok(tokens > 0, `Expected positive token count, got ${tokens}`);
    const record = fusion.parseMirageRawJson(rawJson, elapsedMs, '4.2.2');
    assert.ok(record, `Expected valid MirageSemanticRecord from: ${rawJson}`);
    assert.ok(record.objects.length > 0 || Object.keys(record.scene).length > 0);

    const optical = analyzer.analyzePixelDataFull(rgba, w, h);
    const fused = fusion.fuseOpticalAndMirage(optical, record);
    assert.ok(fused.semantic);
    assert.equal(fused.slices.length, 24);
    assert.ok(fused.recipe.filterCutoffHz >= 320 && fused.recipe.filterCutoffHz <= 3400);
  });
});
