import assert from 'node:assert/strict';
import { after, afterEach, describe, it } from 'node:test';
import { closeLoader, loadSrcModule } from './helpers/loadSrcModule.ts';

interface ThemeMusicSnapshot {
  enabled: boolean;
  playing: boolean;
}

interface ThemeMusicInstance {
  getSnapshot: () => ThemeMusicSnapshot;
  isEnabled: () => boolean;
  isPlaying: () => boolean;
  subscribe: (listener: (state: ThemeMusicSnapshot) => void) => () => void;
  enableAndPlay: () => void;
  disable: () => void;
  toggle: () => void;
  suspendForStudio: () => void;
  resumeFromStudio: () => void;
  setDucked: (ducked: boolean) => void;
}

interface ThemeMusicModule {
  themeMusic: ThemeMusicInstance;
}

class FakeAudioParam {
  value = 0;
  setValueAtTime(v: number): void {
    this.value = v;
  }
  exponentialRampToValueAtTime(v: number): void {
    this.value = v;
  }
  cancelScheduledValues(): void {
    // no-op
  }
}

class FakeNode {
  connect(): void {
    // no-op
  }
  disconnect(): void {
    // no-op
  }
}

class FakeGainNode extends FakeNode {
  gain = new FakeAudioParam();
}

class FakeBiquadFilterNode extends FakeNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeAudioParam();
  Q = new FakeAudioParam();
}

class FakeOscillatorNode extends FakeNode {
  type: OscillatorType = 'sine';
  frequency = new FakeAudioParam();
  detune = new FakeAudioParam();
  onended: (() => void) | null = null;
  start(): void {
    // no-op
  }
  stop(): void {
    // no-op
  }
}

let audioContextConstructedCount = 0;

class FakeAudioContext {
  currentTime = 0;
  state: AudioContextState = 'running';
  destination = new FakeNode();
  constructor() {
    audioContextConstructedCount += 1;
  }
  createGain(): GainNode {
    return new FakeGainNode() as unknown as GainNode;
  }
  createBiquadFilter(): BiquadFilterNode {
    return new FakeBiquadFilterNode() as unknown as BiquadFilterNode;
  }
  createOscillator(): OscillatorNode {
    return new FakeOscillatorNode() as unknown as OscillatorNode;
  }
  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
}

const originalWindow = (globalThis as { window?: unknown }).window;

function installFakeWindow(): { timersCleared: number } {
  const timers = new Set<ReturnType<typeof setInterval>>();
  const state = { timersCleared: 0 };

  (globalThis as { window: unknown }).window = {
    AudioContext: FakeAudioContext,
    setInterval: (fn: () => void, ms: number) => {
      const id = setInterval(fn, ms);
      timers.add(id);
      return id;
    },
    clearInterval: (id: ReturnType<typeof setInterval>) => {
      if (timers.delete(id)) {
        state.timersCleared += 1;
      }
      clearInterval(id);
    },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };

  return state;
}

describe('themeMusic lifecycle and Studio handoff', async () => {
  const { themeMusic } = await loadSrcModule<ThemeMusicModule>('/src/audio/themeMusic.ts');

  afterEach(() => {
    if ((globalThis as { window?: unknown }).window) {
      themeMusic.disable();
    }
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  after(closeLoader);

  it('never instantiates AudioContext on module import', () => {
    assert.equal(audioContextConstructedCount, 0);
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: false, playing: false });
  });

  it('enables, suspends for Studio, resumes on return, and stays silent when disabled', () => {
    const tracker = installFakeWindow();
    const seen: ThemeMusicSnapshot[] = [];
    const unsubscribe = themeMusic.subscribe((snap) => seen.push(snap));

    themeMusic.enableAndPlay();
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: true, playing: true });
    assert.equal(audioContextConstructedCount, 1);

    themeMusic.suspendForStudio();
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: true, playing: false });
    assert.ok(tracker.timersCleared >= 1);

    themeMusic.resumeFromStudio();
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: true, playing: true });

    themeMusic.disable();
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: false, playing: false });

    themeMusic.resumeFromStudio();
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: false, playing: false });

    themeMusic.toggle();
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: true, playing: true });

    themeMusic.toggle();
    assert.deepEqual(themeMusic.getSnapshot(), { enabled: false, playing: false });

    unsubscribe();
    assert.deepEqual(seen[0], { enabled: false, playing: false });
    assert.ok(seen.some((s) => s.enabled && s.playing));
  });
});
