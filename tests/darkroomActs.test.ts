import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ACT_BOUNDARIES,
  computeActState,
  DARKROOM_LENSES,
  DARKROOM_STEMS,
  DEFAULT_DARKROOM_PALETTE,
  lensToIndex,
  REVEAL_DURATION_MS,
  STORY_ACTS,
  TOTAL_STORY_SVH,
} from '../src/constants/acts.ts';

describe('Warm Darkroom Optics 5-act scroll and studio constants', () => {
  it('locks 5 acts totaling 850svh with exact cumulative boundaries', () => {
    assert.equal(STORY_ACTS.length, 5);
    const totalHeight = STORY_ACTS.reduce((sum, act) => sum + act.heightSvh, 0);
    assert.equal(totalHeight, TOTAL_STORY_SVH);
    assert.equal(TOTAL_STORY_SVH, 850);
    assert.deepEqual([...ACT_BOUNDARIES], [0.18, 0.41, 0.67, 0.86]);
  });

  it('maps global scroll progress cleanly across all 5 acts', () => {
    assert.equal(computeActState(0.0).actIndex, 0);
    assert.equal(computeActState(0.17).actIndex, 0);
    assert.equal(computeActState(0.18).actIndex, 1);
    assert.equal(computeActState(0.41).actIndex, 2);
    assert.equal(computeActState(0.67).actIndex, 3);
    assert.equal(computeActState(0.86).actIndex, 4);
    assert.equal(computeActState(1.0).actIndex, 4);
    assert.equal(computeActState(1.0).localProgress, 1);
  });

  it('locks unified 680ms reveal, 4 warm dichroic stems, and 3 optical lenses', () => {
    assert.equal(REVEAL_DURATION_MS, 680);
    assert.equal(DARKROOM_STEMS.length, 4);
    assert.deepEqual(
      DARKROOM_STEMS.map((s) => s.role),
      ['sub', 'chord', 'air', 'shimmer']
    );
    assert.equal(DARKROOM_LENSES.length, 3);
    assert.equal(lensToIndex('natural'), 0);
    assert.equal(lensToIndex('nocturne'), 1);
    assert.equal(lensToIndex('prism'), 2);
    assert.equal(DEFAULT_DARKROOM_PALETTE.warm.length, 3);
  });
});
