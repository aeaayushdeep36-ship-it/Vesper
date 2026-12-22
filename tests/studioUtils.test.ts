import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';

interface ScaledDimensions {
  width: number;
  height: number;
}

interface CoverCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

interface ImageCompressModule {
  MAX_UPLOAD_DIMENSION: number;
  MAX_COMPRESSED_BYTES: number;
  computeScaledDimensions: (
    srcWidth: number,
    srcHeight: number,
    maxDimension: number
  ) => ScaledDimensions;
}

interface StoryCardExportModule {
  STORY_CARD_WIDTH: number;
  STORY_CARD_HEIGHT: number;
  computeCoverCropRect: (
    srcWidth: number,
    srcHeight: number,
    targetAspectRatio: number
  ) => CoverCropRect;
}

let imageCompress: ImageCompressModule;
let storyCardExport: StoryCardExportModule;

describe('Phase 4 studio utilities', () => {
  before(async () => {
    imageCompress = await loadSrcModule<ImageCompressModule>(
      'src/utils/imageCompress.ts'
    );
    storyCardExport = await loadSrcModule<StoryCardExportModule>(
      'src/utils/storyCardExport.ts'
    );
  });

  after(async () => {
    await closeLoader();
  });

  it('exposes spec-compliant compression limits', () => {
    assert.equal(imageCompress.MAX_UPLOAD_DIMENSION, 960);
    assert.equal(imageCompress.MAX_COMPRESSED_BYTES, 140 * 1024);
  });

  it('scales oversized landscape and portrait images proportionally within maxDimension', () => {
    const landscape = imageCompress.computeScaledDimensions(4000, 3000, 960);
    assert.deepEqual(landscape, { width: 960, height: 720 });

    const portrait = imageCompress.computeScaledDimensions(3024, 4032, 960);
    assert.deepEqual(portrait, { width: 720, height: 960 });

    const small = imageCompress.computeScaledDimensions(600, 800, 960);
    assert.deepEqual(small, { width: 600, height: 800 });
  });

  it('throws on non-positive image dimensions', () => {
    assert.throws(() => imageCompress.computeScaledDimensions(0, 100, 960));
    assert.throws(() => imageCompress.computeScaledDimensions(100, -5, 960));
  });

  it('exports 1080x1920 story card dimensions and centers 4:5 cover crops', () => {
    assert.equal(storyCardExport.STORY_CARD_WIDTH, 1080);
    assert.equal(storyCardExport.STORY_CARD_HEIGHT, 1920);

    // Wide 16:9 image cropped to 4:5 should trim left/right equally
    const wideCrop = storyCardExport.computeCoverCropRect(1600, 900, 0.8);
    assert.equal(wideCrop.sy, 0);
    assert.equal(wideCrop.sh, 900);
    assert.equal(wideCrop.sw, 720);
    assert.equal(wideCrop.sx, 440);

    // Tall 9:16 image cropped to 4:5 should trim top/bottom equally
    const tallCrop = storyCardExport.computeCoverCropRect(756, 1344, 0.8);
    assert.equal(tallCrop.sx, 0);
    assert.equal(tallCrop.sw, 756);
    assert.equal(Math.round(tallCrop.sh), 945);
    assert.equal(Math.round(tallCrop.sy), 200);
  });
});
