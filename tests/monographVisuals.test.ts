import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computePolarityAndTint,
  ENAMEL_PIGMENTS,
  getDominantStemAt,
} from '../src/utils/monographVisuals.ts';
import type { ImageAnalysisResult } from '../src/types/postcard.ts';

function makeUniformGrid(side: number, luma: number, warmth = 0): Float32Array {
  const grid = new Float32Array(side * side * 4);
  for (let i = 0; i < side * side; i++) {
    grid[i * 4] = luma;
    grid[i * 4 + 1] = warmth;
    grid[i * 4 + 2] = 0.2;
    grid[i * 4 + 3] = 0.4;
  }
  return grid;
}

describe('Sunlit Listening Room Monograph visual rules', () => {
  it('auto-dims to obsidian strictly when meanLuma < 0.18 && p90Luma < 0.42', () => {
    const nightGrid = makeUniformGrid(16, 0.12);
    const nightRes = computePolarityAndTint({
      grid: nightGrid,
      dominantAccentHex: '#3A4A68',
    });
    assert.equal(nightRes.polarity, 'obsidian');

    // Dark background with bright 15% subject highlights (p90 >= 0.42) stays in daylight baryta
    const portraitGrid = makeUniformGrid(16, 0.1);
    for (let i = 0; i < Math.floor(256 * 0.15); i++) {
      portraitGrid[i * 4] = 0.75;
    }
    const portraitRes = computePolarityAndTint({
      grid: portraitGrid,
      dominantAccentHex: '#E8B872',
    });
    assert.equal(portraitRes.polarity, 'day');

    const dayGrid = makeUniformGrid(16, 0.62);
    const dayRes = computePolarityAndTint({
      grid: dayGrid,
      dominantAccentHex: '#FF00AA',
    });
    assert.equal(dayRes.polarity, 'day');
  });

  it('strictly clamps OKLCH background chroma <= 0.022 and accent chroma <= 0.11 even on neon input', () => {
    const res = computePolarityAndTint({
      grid: makeUniformGrid(16, 0.55),
      dominantAccentHex: '#00FF44',
    });
    assert.ok(res.photoBgChroma <= 0.022, `bg chroma ${res.photoBgChroma} exceeded 0.022`);
    assert.ok(res.photoAccentChroma <= 0.11, `accent chroma ${res.photoAccentChroma} exceeded 0.11`);
  });

  it('maps shadows, warm midtones, cool upper air, and specular highlights to the 4 enamel stems', () => {
    const makeMock = (luma: number, warmth: number): ImageAnalysisResult => ({
      recipe: {
        mode: 'dorian',
        rootMidi: 50,
        warmth,
        brightness: luma,
        contrast: 0.4,
        texture: 0.3,
        filterCutoffHz: 1100,
        reverbWet: 0.5,
        swatches: [
          { role: 'sub', hex: ENAMEL_PIGMENTS.sub.hex, label: 'Sub', gain: 0.85, muted: false },
          { role: 'chord', hex: ENAMEL_PIGMENTS.chord.hex, label: 'Chord', gain: 0.75, muted: false },
          { role: 'air', hex: ENAMEL_PIGMENTS.air.hex, label: 'Air', gain: 0.65, muted: false },
          { role: 'shimmer', hex: ENAMEL_PIGMENTS.shimmer.hex, label: 'Shimmer', gain: 0.55, muted: false },
        ],
      },
      slices: [],
      bpm: 72,
      width: 16,
      height: 16,
      grid: makeUniformGrid(16, luma, warmth),
      rgbGrid: new Uint8Array(16 * 16 * 3),
      dominantAccentHex: '#AE8134',
      kelvinEstimate: 5200,
    });

    assert.equal(getDominantStemAt(makeMock(0.08, 0), 0.5, 0.9), 'sub');
    assert.equal(getDominantStemAt(makeMock(0.48, 0.7), 0.5, 0.5), 'chord');
    assert.equal(getDominantStemAt(makeMock(0.66, -0.8), 0.5, 0.1), 'air');
    assert.equal(getDominantStemAt(makeMock(0.95, 0.1), 0.5, 0.2), 'shimmer');
  });
});
