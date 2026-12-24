import { useEffect, useRef, useState } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { previewSynth } from '../audio/previewSynth';
import { themeMusic } from '../audio/themeMusic';
import {
  computeActState,
  DARKROOM_LENSES,
  DARKROOM_STEMS,
  STORY_ACTS,
} from '../constants/acts';
import type { AcousticLens, StemRole } from '../types/postcard';
import { ChladniChamber } from './ChladniChamber';
import { PauseBarsIcon, PlayTriangleIcon } from './Icons';

export interface DarkroomStoryProps {
  scrollProgressRef: React.MutableRefObject<number>;
  pointerRef: React.MutableRefObject<{ x: number; y: number; down: number }>;
  lens: AcousticLens;
  hasLoadedPhoto: boolean;
  photoDataUrl?: string | null;
  isAnalyzing: boolean;
  isDragActive: boolean;
  error: string | null;
  onLensChange: (lens: AcousticLens) => void;
  onTriggerUpload: () => void;
  onTriggerCamera: () => void;
  onReturnToStudio: () => void;
}

const RULER_TICKS = Array.from({ length: 24 }, (_, i) => i + 1);

interface StemWaveSet {
  primary: string;
  echoA: string;
  echoB: string;
  duration: string;
}

/**
 * Builds a seamless 2-period SVG polyline (x = 0..480, period = 240) so
 * translating -50% loops continuously with zero seam.
 */
function sampleWavePath(
  fn: (phaseRad: number) => number,
  samples = 144,
  midY = 20
): string {
  const parts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const x = (t * 480).toFixed(1);
    const phase = t * 2 * Math.PI * 2; // 2 identical 240px periods
    const y = (midY + fn(phase)).toFixed(2);
    parts.push(`${i === 0 ? 'M' : 'L'}${x} ${y}`);
  }
  return parts.join(' ');
}

const STEM_WAVE_PATHS: Record<StemRole, StemWaveSet> = {
  sub: {
    primary: sampleWavePath((p) => -11.5 * Math.sin(p), 96),
    echoA: sampleWavePath((p) => -7.8 * Math.sin(p - 0.35), 96),
    echoB: sampleWavePath((p) => -4.2 * Math.sin(p - 0.72), 96),
    duration: '11s',
  },
  chord: {
    primary: sampleWavePath((p) => -9.2 * Math.sin(p * 2) - 2.4 * Math.sin(p * 3), 120),
    echoA: sampleWavePath((p) => -8.4 * Math.sin(p * 2 + 1.55), 120),
    echoB: sampleWavePath((p) => -5.5 * Math.sin(p * 2 + 3.05), 120),
    duration: '8.5s',
  },
  air: {
    primary: sampleWavePath((p) => -10.4 * Math.sin(p * 5) * (0.86 + 0.14 * Math.cos(p)), 160),
    echoA: sampleWavePath((p) => -7.2 * Math.sin(p * 5 - 0.75) * (0.82 + 0.18 * Math.sin(p)), 160),
    echoB: sampleWavePath((p) => -4.1 * Math.sin(p * 5 - 1.45), 160),
    duration: '6.2s',
  },
  shimmer: {
    primary: sampleWavePath(
      (p) => -11.2 * Math.sin(p * 13) * (0.35 + 0.65 * Math.abs(Math.sin(p * 1.5 + 0.4))),
      220
    ),
    echoA: sampleWavePath(
      (p) => -7.4 * Math.sin(p * 13 + 1.1) * (0.3 + 0.7 * Math.abs(Math.cos(p * 1.5))),
      220
    ),
    echoB: sampleWavePath((p) => -3.4 * Math.sin(p * 13 + 2.2), 220),
    duration: '4.6s',
  },
};

export function DarkroomStory({
  scrollProgressRef,
  pointerRef,
  lens,
  hasLoadedPhoto,
  photoDataUrl,
  isAnalyzing,
  isDragActive,
  error,
  onLensChange,
  onTriggerUpload,
  onTriggerCamera,
  onReturnToStudio,
}: DarkroomStoryProps): JSX.Element {
  const storyRootRef = useRef<HTMLDivElement | null>(null);
  const [activeAct, setActiveAct] = useState<number>(0);
  const [revealedActs, setRevealedActs] = useState<ReadonlySet<number>>(() => new Set([0]));
  const [activeStemIdx, setActiveStemIdx] = useState<number>(1);
  const [hearLightOn, setHearLightOn] = useState<boolean>(false);
  const [themeMusicOn, setThemeMusicOn] = useState<boolean>(
    () => themeMusic.isEnabled() && themeMusic.isPlaying()
  );
  const [playgroundChip, setPlaygroundChip] = useState<{
    x: number;
    y: number;
    note: string;
  } | null>(null);

  useEffect(() => {
    let rafId = 0;

    const updateScroll = (): void => {
      rafId = 0;
      const root = storyRootRef.current;
      if (!root) return;
      const maxScroll = Math.max(1, root.scrollHeight - window.innerHeight);
      const progress = Math.min(1, Math.max(0, window.scrollY / maxScroll));
      scrollProgressRef.current = progress;

      const state = computeActState(progress);
      setActiveAct((prev) => (prev === state.actIndex ? prev : state.actIndex));
      setRevealedActs((prev) => {
        if (prev.has(state.actIndex)) return prev;
        const next = new Set(prev);
        next.add(state.actIndex);
        return next;
      });

      if (state.actIndex === 2) {
        const stemBeat = Math.min(3, Math.floor(state.localProgress * 4));
        setActiveStemIdx((prev) => (prev === stemBeat ? prev : stemBeat));
      }

      root.style.setProperty('--story-p', progress.toFixed(4));
      root.style.setProperty('--act-p', state.localProgress.toFixed(4));
    };

    const onScroll = (): void => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(updateScroll);
      }
    };

    updateScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [scrollProgressRef]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent): void => {
      pointerRef.current.x = e.clientX / Math.max(window.innerWidth, 1);
      pointerRef.current.y = e.clientY / Math.max(window.innerHeight, 1);
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
    };
  }, [pointerRef]);

  useEffect(() => {
    const unsubscribe = previewSynth.subscribeHearLightState((playing) => {
      setHearLightOn(playing);
      themeMusic.setDucked(playing);
    });
    return () => {
      unsubscribe();
      themeMusic.setDucked(false);
      previewSynth.stopAll();
    };
  }, []);

  useEffect(() => {
    return themeMusic.subscribe((snap) => {
      setThemeMusicOn(snap.enabled && snap.playing);
    });
  }, []);

  const jumpToAct = (actIndex: number): void => {
    const act = STORY_ACTS[actIndex];
    if (!act) return;
    const el = document.getElementById(act.id);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleToggleHearLight = (): void => {
    previewSynth.toggleHearLight();
  };

  const handleAuditionStem = (role: StemRole, idx: number): void => {
    setActiveStemIdx(idx);
    previewSynth.auditionStem(role);
  };

  const noteFromNormalizedY = (ny: number): string => {
    const notes = ['D5', 'B4', 'A4', 'F#4', 'E4', 'D4', 'B3', 'A3'];
    const idx = Math.min(notes.length - 1, Math.max(0, Math.floor(ny * notes.length)));
    return notes[idx] ?? 'F#4';
  };

  const handlePlaygroundDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(rect.height, 1)));
    pointerRef.current.down = 1;
    previewSynth.startPlaygroundProbe(nx, ny, lens);
    setPlaygroundChip({
      x: nx * 100,
      y: ny * 100,
      note: noteFromNormalizedY(ny),
    });
  };

  const handlePlaygroundMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!playgroundChip) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(rect.height, 1)));
    previewSynth.updatePlaygroundProbe(nx, ny, lens);
    setPlaygroundChip({
      x: nx * 100,
      y: ny * 100,
      note: noteFromNormalizedY(ny),
    });
  };

  const handlePlaygroundUp = (): void => {
    pointerRef.current.down = 0;
    previewSynth.stopPlaygroundProbe();
    setPlaygroundChip(null);
  };

  return (
    <div ref={storyRootRef} className="dk-story">
      {/* Persistent Story Top Header */}
      <header className="dk-story-header">
        <button
          type="button"
          className="dk-wordmark"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <span className="dk-wordmark__stack">
            <span className="dk-wordmark__name">VESPER</span>
          </span>
        </button>

        <div className="dk-story-header__actions">
          <button
            type="button"
            className={`dk-pill dk-pill--glass dk-sound-toggle${themeMusicOn ? ' is-on' : ''}`}
            onClick={() => themeMusic.toggle()}
            aria-pressed={themeMusicOn}
            aria-label={themeMusicOn ? 'Mute background music' : 'Play background music'}
          >
            {themeMusicOn ? <span className="dk-live-dot" aria-hidden="true" /> : null}
            <span>{themeMusicOn ? 'Music On' : 'Music Off'}</span>
          </button>

          {hasLoadedPhoto ? (
            <button
              type="button"
              className="dk-pill dk-pill--amber"
              onClick={onReturnToStudio}
            >
              <span className="dk-live-dot" aria-hidden="true" />
              <span>Studio →</span>
            </button>
          ) : null}

          <button
            type="button"
            className="dk-pill dk-pill--glass"
            onClick={onTriggerUpload}
            disabled={isAnalyzing}
          >
            + Photo
          </button>
        </div>
      </header>

      {/* Subtle 5-dot vertical chapter indicator */}
      <nav className="dk-chapter-dots" aria-label="Story chapters">
        {STORY_ACTS.map((act) => {
          const isActive = activeAct === act.index;
          return (
            <button
              key={act.id}
              type="button"
              className={`dk-chapter-dot${isActive ? ' is-active' : ''}`}
              onClick={() => jumpToAct(act.index)}
              aria-label={`Jump to Act ${act.code}: ${act.label}`}
              aria-current={isActive ? 'step' : undefined}
              title={act.railLabel ?? act.label}
            />
          );
        })}
      </nav>

      {/* ACT 1 — THE APERTURE (150svh) */}
      <section
        id="act-aperture"
        className={`dk-act dk-act--1${revealedActs.has(0) ? ' is-revealed' : ''}`}
        style={{ height: '150svh' }}
        aria-label="Act 1: The Aperture"
      >
        <div className="dk-act-stage dk-grid">
          <div className="dk-act1-headline">
            <h1 className="dk-display dk-hero-title">
              <span className="dk-kinetic-line dk-shear-left">
                <span className="dk-reveal-mask">
                  <span className="dk-reveal-word dk-delay-1">HEAR WHAT</span>
                </span>
              </span>
              <span className="dk-kinetic-line dk-shear-right">
                <span className="dk-reveal-mask">
                  <span className="dk-reveal-word dk-delay-2">LIGHT</span>
                </span>{' '}
                <span className="dk-splice-write dk-delay-3">
                  <em className="dk-splice">remembers.</em>
                </span>
              </span>
            </h1>
          </div>

          <div className="dk-act1-bottom">
            <div className="dk-act1-controls">
              <button
                type="button"
                className="dk-action-link"
                onClick={onTriggerUpload}
                disabled={isAnalyzing}
              >
                → Choose Photo
              </button>

              <button
                type="button"
                className={`dk-hear-light-btn${hearLightOn ? ' is-playing' : ''}`}
                onClick={handleToggleHearLight}
                aria-pressed={hearLightOn}
              >
                <span className="dk-mini-wave" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                {hearLightOn ? (
                  <PauseBarsIcon width={11} height={11} />
                ) : (
                  <PlayTriangleIcon width={11} height={11} />
                )}
                <span>{hearLightOn ? 'Listening' : 'Hear Light'}</span>
              </button>

              <button
                type="button"
                className="dk-action-link"
                onClick={onTriggerCamera}
                disabled={isAnalyzing}
              >
                + Take Photo
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ACT 2 — REFRACTION (200svh) */}
      <section
        id="act-refraction"
        className={`dk-act dk-act--2${revealedActs.has(1) ? ' is-revealed' : ''}`}
        style={{ height: '200svh' }}
        aria-label="Act 2: Refraction"
      >
        <div className="dk-act-stage dk-grid">
          <p className="dk-eyebrow dk-act2-eyebrow dk-fade-drift">02 / 05 · REFRACTION</p>

          <div className="dk-act2-copy">
            <h2 className="dk-display dk-act-title">
              <span className="dk-kinetic-line">
                <span className="dk-reveal-mask">
                  <span className="dk-reveal-word dk-delay-1">COLOR</span>
                </span>
              </span>
              <span className="dk-kinetic-line">
                <span className="dk-splice-write dk-delay-2">
                  <em className="dk-splice">becomes</em>
                </span>{' '}
                <span className="dk-reveal-mask">
                  <span className="dk-reveal-word dk-delay-3">CHORD.</span>
                </span>
              </span>
            </h2>
          </div>

          <div className="dk-act2-ruler-wrap" aria-hidden="true">
            <div className="dk-24-ruler">
              {RULER_TICKS.map((n) => (
                <span
                  key={n}
                  className={`dk-24-tick${n % 6 === 1 || n === 24 ? ' is-major' : ''}`}
                />
              ))}
            </div>
            <div className="dk-24-labels">
              <span>SLICE 01</span>
              <span>06</span>
              <span>12</span>
              <span>18</span>
              <span>24</span>
            </div>
          </div>
        </div>
      </section>

      {/* ACT 3 — THE FOUR STEMS (220svh) */}
      <section
        id="act-stems"
        className={`dk-act dk-act--3${revealedActs.has(2) ? ' is-revealed' : ''}`}
        style={{ height: '220svh' }}
        aria-label="Act 3: The Four Stems"
      >
        <div className="dk-act-stage dk-grid dk-act3-stage">
          <div className="dk-act3-header dk-fade-drift">
            <p className="dk-eyebrow dk-act3-eyebrow">
              <span className="dk-eyebrow-dot" aria-hidden="true" />
              <span>03 / 05 · THE FOUR STEMS</span>
            </p>
            <span className="dk-act3-header__rule" aria-hidden="true" />
            <span className="dk-act3-header__tag">VESPER — ACT III</span>
          </div>

          <div className="dk-act3-left">
            <h2 className="dk-display dk-act3-title">
              <span className="dk-kinetic-line">
                <span className="dk-reveal-mask">
                  <span className="dk-reveal-word dk-delay-1">FOUR</span>
                </span>
              </span>
              <span className="dk-kinetic-line">
                <span className="dk-splice-write dk-delay-2">
                  <em className="dk-splice">living</em>
                </span>
              </span>
              <span className="dk-kinetic-line">
                <span className="dk-reveal-mask">
                  <span className="dk-reveal-word dk-delay-3">VOICES.</span>
                </span>
              </span>
            </h2>
          </div>

          <div className="dk-act3-right">
            <ChladniChamber activeStemIdx={activeStemIdx} />

            <ul
              className="dk-stem-ledger"
              aria-label="Four acoustic stems"
              style={{ listStyle: 'none', margin: 0, padding: 0 }}
            >
              {DARKROOM_STEMS.map((stem, idx) => {
                const isFocused = activeStemIdx === idx;
                const wave = STEM_WAVE_PATHS[stem.role];
                return (
                  <li key={stem.role} style={{ listStyle: 'none' }}>
                    <button
                      type="button"
                      className={`dk-stem-row dk-stem-row--${stem.role}${isFocused ? ' is-active' : ''}`}
                      aria-pressed={isFocused}
                      onClick={() => handleAuditionStem(stem.role, idx)}
                    >
                      <span className="dk-stem-row__meta">
                        <span className="dk-stem-row__head">
                          <span className="dk-stem-row__idx">{stem.indexCode}</span>
                          <span className="dk-stem-row__name">{stem.label}</span>
                        </span>
                        <span className="dk-stem-row__sub">
                          <span className="dk-stem-row__poetic">{stem.poeticRole}</span>
                          <span className="dk-stem-row__freq">{stem.freqTag}</span>
                        </span>
                      </span>

                      <span
                        className="dk-stem-row__wave"
                        aria-hidden="true"
                        style={{ '--wave-dur': wave.duration } as React.CSSProperties}
                      >
                        <svg
                          className="dk-stem-wave__svg"
                          viewBox="0 0 480 40"
                          preserveAspectRatio="none"
                        >
                          <path className="dk-stem-wave__echo-b" d={wave.echoB} />
                          <path className="dk-stem-wave__echo-a" d={wave.echoA} />
                          <path className="dk-stem-wave__primary" d={wave.primary} />
                        </svg>
                      </span>

                      <span className="dk-stem-row__play" aria-hidden="true">
                        <PlayTriangleIcon width={9} height={9} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </section>

      {/* ACT 4 — LENSES & TOUCH-TO-HEAR (160svh) */}
      <section
        id="act-lenses"
        className={`dk-act dk-act--4${revealedActs.has(3) ? ' is-revealed' : ''}`}
        style={{ height: '160svh' }}
        aria-label="Act 4: Lenses and Touch-to-Hear"
      >
        <div className="dk-act-stage dk-grid dk-act4-stage">
          <p className="dk-eyebrow dk-act4-eyebrow dk-fade-drift">04 / 05 · LENSES &amp; TOUCH</p>

          <div className="dk-act4-left">
            <h2 className="dk-display dk-act-title">
              <span className="dk-kinetic-line">
                <span className="dk-reveal-mask">
                  <span className="dk-reveal-word dk-delay-1">TUNE THE</span>
                </span>
              </span>
              <span className="dk-kinetic-line">
                <span className="dk-splice-write dk-delay-2">
                  <em className="dk-splice">glass.</em>
                </span>
              </span>
            </h2>

            <div className="dk-lens-pills" role="radiogroup" aria-label="Acoustic lenses">
              {DARKROOM_LENSES.map((item) => {
                const selected = lens === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`dk-lens-pill${selected ? ' is-active' : ''}`}
                    onClick={() => onLensChange(item.id)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className="dk-act4-playground"
            onPointerDown={handlePlaygroundDown}
            onPointerMove={handlePlaygroundMove}
            onPointerUp={handlePlaygroundUp}
            onPointerCancel={handlePlaygroundUp}
            role="application"
            aria-label="Interactive Touch-to-Hear optical surface"
          >
            <div className="dk-playground-corner dk-playground-corner--tl" />
            <div className="dk-playground-corner dk-playground-corner--tr" />
            <div className="dk-playground-corner dk-playground-corner--bl" />
            <div className="dk-playground-corner dk-playground-corner--br" />

            {photoDataUrl ? (
              <img
                src={photoDataUrl}
                alt="Selected photograph preview"
                className="dk-playground-photo"
                draggable={false}
              />
            ) : null}

            <span className="dk-playground-badge">9:16 · TOUCH TO HEAR</span>

            {playgroundChip ? (
              <div
                className="dk-reticle-anchor"
                style={{
                  left: `${playgroundChip.x}%`,
                  top: `${playgroundChip.y}%`,
                }}
              >
                <div className="dk-leica-reticle" />
                <div
                  className="dk-reticle-chip"
                  style={
                    playgroundChip.x < 18
                      ? { left: 0, transform: playgroundChip.y < 20 ? 'translate(0, 14px)' : 'translate(0, calc(-100% - 14px))' }
                      : playgroundChip.x > 82
                        ? { left: 'auto', right: 0, transform: playgroundChip.y < 20 ? 'translate(0, 14px)' : 'translate(0, calc(-100% - 14px))' }
                        : playgroundChip.y < 20
                          ? { transform: 'translate(-50%, 14px)' }
                          : undefined
                  }
                >
                  <span className="dk-reticle-dot" />
                  <span>{`${playgroundChip.note} · ${lens.toUpperCase()}`}</span>
                </div>
              </div>
            ) : (
              <span className="dk-playground-hint">Press &amp; drag</span>
            )}
          </div>
        </div>
      </section>

      {/* ACT 5 — THE OPEN CHAMBER (120svh) */}
      <section
        id="act-chamber"
        className={`dk-act dk-act--5${revealedActs.has(4) ? ' is-revealed' : ''}`}
        style={{ height: '120svh' }}
        aria-label="Act 5: The Open Chamber"
      >
        <div className="dk-act-stage dk-grid">
          <div className={`dk-chamber-portal${isDragActive ? ' is-drag-active' : ''}`}>
            <p className="dk-eyebrow dk-fade-drift">05 / 05 · THE OPEN CHAMBER</p>
            <h2 className="dk-display dk-act-title">
              {isDragActive ? (
                <>
                  RELEASE TO <em className="dk-splice">compose.</em>
                </>
              ) : isAnalyzing ? (
                <>
                  DEVELOPING <em className="dk-splice">light…</em>
                </>
              ) : (
                <>
                  <span className="dk-reveal-mask">
                    <span className="dk-reveal-word dk-delay-1">ENTER THE</span>
                  </span>{' '}
                  <span className="dk-splice-write dk-delay-2">
                    <em className="dk-splice">chamber.</em>
                  </span>
                </>
              )}
            </h2>

            <p className="dk-micro-note">JPG · PNG · WEBP · PROCESSED LOCALLY</p>

            <div className="dk-chamber-actions">
              <button
                type="button"
                className="dk-cta-primary"
                onClick={onTriggerUpload}
                disabled={isAnalyzing}
              >
                LOAD PHOTOGRAPH
              </button>
              <button
                type="button"
                className="dk-cta-secondary"
                onClick={onTriggerCamera}
                disabled={isAnalyzing}
              >
                LIVE CAMERA
              </button>
            </div>

            {error ? (
              <p className="dk-error-banner" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
