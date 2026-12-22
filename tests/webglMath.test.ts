import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';

interface WebglMathModule {
  damp: (current: number, target: number, lambda: number, dtSec: number) => number;
  computeSafeDpr: (dpr: number, isTouchOrSmall: boolean) => number;
  evaluateCameraRail: (
    scrollProgress: number,
    manualExplode: boolean,
    isPortrait: boolean
  ) => {
    position: [number, number, number];
    target: [number, number, number];
    explodeAmount: number;
  };
  computeStemLayerOffsets: (explodeAmount: number) => readonly [number, number, number, number];
  packAnalysisHeightTexture: (grid: Float32Array, width: number, height: number) => Uint8Array;
  buildSubdividedPlane: (
    segX: number,
    segY: number
  ) => { positions: Float32Array; uvs: Float32Array; indices: Uint16Array };
}

describe('Zero-dependency WebGL 2 3D math, camera rail, damping, and geometry budget', () => {
  let math: WebglMathModule;

  before(async () => {
    math = await loadSrcModule<WebglMathModule>('/src/webgl/math.ts');
  });

  after(async () => {
    await closeLoader();
  });

  it('converges identically at 60Hz and 120Hz via exponential damping', () => {
    let v60 = 0;
    for (let i = 0; i < 60; i++) {
      v60 = math.damp(v60, 1, 6, 1 / 60);
    }
    let v120 = 0;
    for (let i = 0; i < 120; i++) {
      v120 = math.damp(v120, 1, 6, 1 / 120);
    }
    assert.ok(Math.abs(v60 - v120) < 1e-6, `60Hz (${v60}) vs 120Hz (${v120}) drifted`);

    // Clamps tab-resume spikes (>50ms) so camera never snaps
    const spike = math.damp(0, 1, 6, 5.0);
    const capped = math.damp(0, 1, 6, 0.05);
    assert.equal(spike, capped);
  });

  it('clamps DPR safely for mobile (<=1.5) and desktop (<=2.0)', () => {
    assert.equal(math.computeSafeDpr(3, true), 1.5);
    assert.equal(math.computeSafeDpr(3, false), 2);
    assert.equal(math.computeSafeDpr(1, true), 1);
    assert.equal(math.computeSafeDpr(Number.NaN, false), 1);
  });

  it('explodes 4 stem plates cleanly along Z and adapts camera distance for portrait phones', () => {
    const heroDesktop = math.evaluateCameraRail(0, false, false);
    const heroPortrait = math.evaluateCameraRail(0, false, true);
    assert.ok(heroPortrait.position[2] > heroDesktop.position[2]);
    assert.equal(heroDesktop.explodeAmount, 0);

    const scrolled = math.evaluateCameraRail(0.8, false, false);
    assert.equal(scrolled.explodeAmount, 1);

    const manual = math.evaluateCameraRail(0, true, false);
    assert.equal(manual.explodeAmount, 1);

    const [zSub, zChord, zAir, zShimmer] = math.computeStemLayerOffsets(1);
    assert.ok(zSub < zChord && zChord < zAir && zAir < zShimmer);
  });

  it('packs 96x96 analysis grid into RGBA8 heightmap and builds 64x64 mobile-safe mesh', () => {
    const grid = new Float32Array(96 * 96 * 4);
    grid[0] = 1.0;  // lum
    grid[1] = -1.0; // warmth -> 0
    grid[2] = 0.5;  // edge -> 128
    grid[3] = 0.25; // sat -> 64

    const packed = math.packAnalysisHeightTexture(grid, 96, 96);
    assert.equal(packed.length, 96 * 96 * 4);
    assert.equal(packed[0], 255);
    assert.equal(packed[1], 0);
    assert.equal(packed[2], 128);
    assert.equal(packed[3], 64);

    const plane = math.buildSubdividedPlane(64, 64);
    assert.equal(plane.positions.length, 65 * 65 * 3);
    assert.equal(plane.uvs.length, 65 * 65 * 2);
    assert.equal(plane.indices.length, 64 * 64 * 6);
  });
});
