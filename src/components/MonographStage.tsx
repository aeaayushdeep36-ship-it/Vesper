import { useEffect, useRef, useState } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { probePixelAt } from '../audio/imageAnalyzer';
import { formatKeySignature } from '../audio/scales';
import { soundEngine } from '../audio/soundEngine';
import type {
  AcousticLens,
  ImageAnalysisResult,
  PixelProbeSample,
  StemRole,
} from '../types/postcard';
import {
  buildFourStemInkWashes,
  ENAMEL_PIGMENTS,
  getDominantStemAt,
} from '../utils/monographVisuals';
import type { FourStemInkWashes } from '../utils/monographVisuals';

export interface MonographStageProps {
  imageSrc: string;
  analysis: ImageAnalysisResult;
  isPlaying: boolean;
  lens: AcousticLens;
  probeLocked: boolean;
  focusedChapterStem: StemRole | null;
  stemLevels: Record<StemRole, number>;
  mutedStems: Record<StemRole, boolean>;
  prefersReducedMotion: boolean;
  onUnlockAudioIfNeeded: () => Promise<void>;
  onProbeChange?: (sample: PixelProbeSample | null, stem: StemRole | null) => void;
}

interface EnamelRipple {
  xNorm: number;
  yNorm: number;
  hex: string;
  startMs: number;
  durationMs: number;
}

const LENS_LABELS: Record<AcousticLens, string> = {
  natural: 'Natural',
  nocturne: 'Nocturne',
  prism: 'Prism',
};

const STEM_ORDER: readonly StemRole[] = ['sub', 'chord', 'air', 'shimmer'];
const HOLD_THRESHOLD_MS = 180;
const MOVE_SLOP_PX = 10;

export function MonographStage({
  imageSrc,
  analysis,
  isPlaying,
  lens,
  probeLocked,
  focusedChapterStem,
  stemLevels,
  mutedStems,
  prefersReducedMotion,
  onUnlockAudioIfNeeded,
  onProbeChange,
}: MonographStageProps): JSX.Element {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latentCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const washesRef = useRef<FourStemInkWashes | null>(null);
  const ripplesRef = useRef<EnamelRipple[]>([]);
  const activeStylusRef = useRef<{ xNorm: number; yNorm: number; hex: string } | null>(null);

  const isProbingRef = useRef<boolean>(false);
  const holdTimerRef = useRef<number | null>(null);
  const downInfoRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    timeMs: number;
    sample: PixelProbeSample;
    stem: StemRole;
  } | null>(null);

  const [isDeveloping, setIsDeveloping] = useState<boolean>(true);
  const [liveProbe, setLiveProbe] = useState<{
    sample: PixelProbeSample;
    stem: StemRole;
  } | null>(null);

  // Latest props in refs for 60fps Canvas2D draw without React re-renders
  const stateRef = useRef({
    isPlaying,
    focusedChapterStem,
    stemLevels,
    mutedStems,
    prefersReducedMotion,
  });
  stateRef.current = {
    isPlaying,
    focusedChapterStem,
    stemLevels,
    mutedStems,
    prefersReducedMotion,
  };

  // Pre-compute all 4 stem 256px ink washes + 640px warm latent plate ONCE per photo
  useEffect(() => {
    let cancelled = false;
    setIsDeveloping(true);
    washesRef.current = null;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      const built = buildFourStemInkWashes(img);
      washesRef.current = built;

      const latentEl = latentCanvasRef.current;
      if (latentEl) {
        latentEl.width = built.latentPlate.width;
        latentEl.height = built.latentPlate.height;
        const ctx = latentEl.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, latentEl.width, latentEl.height);
          ctx.drawImage(built.latentPlate, 0, 0);
        }
      }
    };
    img.src = imageSrc;

    const doneTimer = window.setTimeout(() => {
      if (!cancelled) setIsDeveloping(false);
    }, 1220);

    return () => {
      cancelled = true;
      window.clearTimeout(doneTimer);
    };
  }, [imageSrc]);

  // Single DPR-capped non-textual Canvas2D overlay (4-stem ink washes + whisper hairline + ripples)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let cssW = 1;
    let cssH = 1;
    let rafId: number | null = null;

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      cssW = Math.max(1, rect.width);
      cssH = Math.max(1, rect.height);
      const isMobile = window.innerWidth < 768;
      const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (nowMs: number): void => {
      if (document.visibilityState === 'hidden') {
        rafId = null;
        return;
      }

      ctx.clearRect(0, 0, cssW, cssH);
      const s = stateRef.current;
      const washes = washesRef.current;

      // 1. 4-stem pre-computed watercolor ink washes (combined opacity <= 0.28 so >= 72% photo integrity preserved)
      if (washes) {
        const focus = s.focusedChapterStem;
        const weights: Record<StemRole, number> = {
          sub: s.mutedStems.sub ? 0 : (s.stemLevels.sub / 100) * (focus === 'sub' ? 0.26 : focus ? 0.05 : 0.09),
          chord: s.mutedStems.chord ? 0 : (s.stemLevels.chord / 100) * (focus === 'chord' ? 0.26 : focus ? 0.05 : 0.09),
          air: s.mutedStems.air ? 0 : (s.stemLevels.air / 100) * (focus === 'air' ? 0.24 : focus ? 0.04 : 0.07),
          shimmer: s.mutedStems.shimmer ? 0 : (s.stemLevels.shimmer / 100) * (focus === 'shimmer' ? 0.26 : focus ? 0.04 : 0.08),
        };

        const total = weights.sub + weights.chord + weights.air + weights.shimmer;
        const norm = total > 0.28 ? 0.28 / total : 1;

        ctx.save();
        for (const role of STEM_ORDER) {
          const alpha = weights[role] * norm;
          if (alpha < 0.005) continue;
          ctx.globalAlpha = alpha;
          ctx.globalCompositeOperation =
            role === 'shimmer' ? 'screen' : role === 'sub' ? 'multiply' : 'soft-light';
          ctx.drawImage(washes[role], 0, 0, cssW, cssH);
        }
        ctx.restore();
      }

      // 2. Whisper-quiet hairline light-breath scanner during playback
      if (s.isPlaying) {
        const phase = soundEngine.getPlayheadPhase();
        const x = phase * cssW;
        ctx.save();
        if (s.prefersReducedMotion) {
          ctx.fillStyle = 'rgba(243, 239, 231, 0.72)';
          ctx.fillRect(x - 1, cssH - 8, 2, 8);
        } else {
          const tailW = Math.min(48, cssW * 0.12);
          const grad = ctx.createLinearGradient(x - tailW, 0, x, 0);
          grad.addColorStop(0, 'rgba(243, 239, 231, 0)');
          grad.addColorStop(1, 'rgba(243, 239, 231, 0.16)');
          ctx.fillStyle = grad;
          ctx.fillRect(x - tailW, 0, tailW, cssH);

          ctx.fillStyle = 'rgba(243, 239, 231, 0.56)';
          ctx.fillRect(x, 0, 1, cssH);
        }
        ctx.restore();
      }

      // 3. Concentric enamel Touch-to-Hear ripples (non-textual)
      const ripples = ripplesRef.current;
      if (ripples.length > 0) {
        const nextRipples: EnamelRipple[] = [];
        const maxR = Math.min(72, Math.max(36, Math.min(cssW, cssH) * 0.14));
        ctx.save();
        for (const r of ripples) {
          const t = (nowMs - r.startMs) / r.durationMs;
          if (t >= 1) continue;
          nextRipples.push(r);

          const easeOut = 1 - Math.pow(1 - t, 3);
          const radius = s.prefersReducedMotion ? 16 : 6 + (maxR - 6) * easeOut;
          const alpha = 0.78 * Math.pow(1 - t, 1.8);
          ctx.strokeStyle = r.hex;
          ctx.globalAlpha = alpha;
          ctx.lineWidth = Math.max(0.6, 1.5 - t);
          ctx.beginPath();
          ctx.arc(r.xNorm * cssW, r.yNorm * cssH, radius, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
        ripplesRef.current = nextRipples;
      }

      // 4. Active stylus dot (3.5px enamel dot + 1px warm paper halo, zero text)
      const stylus = activeStylusRef.current;
      if (stylus) {
        const sx = stylus.xNorm * cssW;
        const sy = stylus.yNorm * cssH;
        ctx.save();
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(243, 239, 231, 0.88)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = stylus.hex;
        ctx.fill();
        ctx.restore();
      }

      rafId = window.requestAnimationFrame(draw);
    };

    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden' && rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      } else if (document.visibilityState !== 'hidden' && rafId === null) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    resize();
    rafId = window.requestAnimationFrame(draw);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [imageSrc]);

  useEffect(() => {
    return () => {
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      soundEngine.releaseProbe();
    };
  }, []);

  const spawnRipple = (xNorm: number, yNorm: number, stem: StemRole): void => {
    const hex = ENAMEL_PIGMENTS[stem].hex;
    const next: EnamelRipple = {
      xNorm,
      yNorm,
      hex,
      startMs: performance.now(),
      durationMs: prefersReducedMotion ? 280 : 1200,
    };
    const arr = ripplesRef.current;
    if (arr.length >= 4) arr.shift();
    arr.push(next);
  };

  const samplePointer = (
    clientX: number,
    clientY: number
  ): { sample: PixelProbeSample; stem: StemRole } | null => {
    const el = frameRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const xNorm = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const yNorm = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    const sample = probePixelAt(analysis, xNorm, yNorm);
    const stem = getDominantStemAt(analysis, xNorm, yNorm);
    return { sample, stem };
  };

  const startActiveProbe = (
    sample: PixelProbeSample,
    stem: StemRole,
    el: HTMLDivElement,
    pointerId: number
  ): void => {
    isProbingRef.current = true;
    try {
      el.setPointerCapture(pointerId);
    } catch {
      // Ignore capture errors
    }
    const hex = ENAMEL_PIGMENTS[stem].hex;
    activeStylusRef.current = { xNorm: sample.xNorm, yNorm: sample.yNorm, hex };
    spawnRipple(sample.xNorm, sample.yNorm, stem);
    setLiveProbe({ sample, stem });
    onProbeChange?.(sample, stem);
    soundEngine.setPlayheadPhase(sample.xNorm);
    void onUnlockAudioIfNeeded().then(() => {
      if (isProbingRef.current) {
        soundEngine.triggerProbe(sample);
      }
    });
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const hit = samplePointer(e.clientX, e.clientY);
    if (!hit) return;

    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    // Desktop mouse OR explicit Probe Lock starts probing immediately
    if (e.pointerType === 'mouse' || probeLocked) {
      startActiveProbe(hit.sample, hit.stem, e.currentTarget, e.pointerId);
      return;
    }

    // Mobile resting mode: keep vertical scroll free; arm continuous probe after 180ms hold
    const el = e.currentTarget;
    downInfoRef.current = {
      pointerId: e.pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      timeMs: performance.now(),
      sample: hit.sample,
      stem: hit.stem,
    };
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      const info = downInfoRef.current;
      if (!info) return;
      startActiveProbe(info.sample, info.stem, el, info.pointerId);
    }, HOLD_THRESHOLD_MS);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isProbingRef.current) {
      const info = downInfoRef.current;
      if (info && info.pointerId === e.pointerId) {
        const dist = Math.hypot(e.clientX - info.clientX, e.clientY - info.clientY);
        if (dist > MOVE_SLOP_PX && holdTimerRef.current !== null) {
          window.clearTimeout(holdTimerRef.current);
          holdTimerRef.current = null;
          downInfoRef.current = null;
        }
      }
      return;
    }

    const hit = samplePointer(e.clientX, e.clientY);
    if (!hit) return;
    activeStylusRef.current = {
      xNorm: hit.sample.xNorm,
      yNorm: hit.sample.yNorm,
      hex: ENAMEL_PIGMENTS[hit.stem].hex,
    };
    setLiveProbe(hit);
    onProbeChange?.(hit.sample, hit.stem);
    soundEngine.updateProbe(hit.sample);
  };

  const endProbe = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    // Quick tap (< 180ms) in resting mobile mode plays a single non-blocking enamel ripple
    const info = downInfoRef.current;
    if (!isProbingRef.current && info && info.pointerId === e.pointerId) {
      const elapsed = performance.now() - info.timeMs;
      const dist = Math.hypot(e.clientX - info.clientX, e.clientY - info.clientY);
      if (elapsed < HOLD_THRESHOLD_MS && dist <= MOVE_SLOP_PX) {
        spawnRipple(info.sample.xNorm, info.sample.yNorm, info.stem);
        setLiveProbe({ sample: info.sample, stem: info.stem });
        onProbeChange?.(info.sample, info.stem);
        soundEngine.setPlayheadPhase(info.sample.xNorm);
        void onUnlockAudioIfNeeded().then(() => {
          soundEngine.triggerProbe(info.sample);
          window.setTimeout(() => soundEngine.releaseProbe(), 550);
        });
      }
    }
    downInfoRef.current = null;

    if (!isProbingRef.current) return;
    isProbingRef.current = false;
    activeStylusRef.current = null;
    soundEngine.releaseProbe();
    onProbeChange?.(null, null);
    window.setTimeout(() => {
      if (!isProbingRef.current) setLiveProbe(null);
    }, 650);
  };

  const keySig = formatKeySignature(analysis.recipe.rootMidi, analysis.recipe.mode);
  const activeStemForPlacard = liveProbe?.stem ?? focusedChapterStem;
  const placardDotHex = activeStemForPlacard
    ? ENAMEL_PIGMENTS[activeStemForPlacard].hex
    : ENAMEL_PIGMENTS.chord.hex;

  const placardKicker = liveProbe
    ? `Touch-to-Hear · ${ENAMEL_PIGMENTS[liveProbe.stem].label}`
    : `${LENS_LABELS[lens]} Lens · ${isPlaying ? 'Listening' : 'Ready'}`;

  const placardReadout = liveProbe
    ? `${liveProbe.sample.noteName} · ${ENAMEL_PIGMENTS[liveProbe.stem].label}`
    : `${keySig} · ${analysis.bpm} BPM`;

  return (
    <div className="v-stage-col">
      <div className={`v-photo-mat${probeLocked ? ' is-probe-armed' : ''}`}>
        <div
          ref={frameRef}
          className={`v-photo-frame${isDeveloping ? ' is-developing' : ''}${probeLocked ? ' is-probe-armed' : ''}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endProbe}
          onPointerCancel={endProbe}
          role="application"
          aria-label="Developed photograph listening frame. Tap or hold anywhere on the image to hear local tonal stems."
        >
          <canvas
            ref={latentCanvasRef}
            className="v-photo-plate v-photo-plate--latent"
            aria-hidden="true"
          />
          <img
            src={imageSrc}
            alt="Developed photograph"
            className="v-photo-plate v-photo-plate--true"
            draggable={false}
          />
          <canvas
            ref={canvasRef}
            className="v-photo-canvas"
            aria-hidden="true"
          />
        </div>
      </div>

      {/* Dedicated 64px Placard Strip strictly BELOW the photo — Zero-Overlay Text Guarantee */}
      <div className="v-placard" aria-live="polite">
        <div className="v-placard__left">
          <span className="v-placard__kicker">
            <span
              className="v-placard__stem-dot"
              style={{ backgroundColor: placardDotHex }}
              aria-hidden="true"
            />
            <span>{placardKicker}</span>
          </span>
          <p className="v-placard__readout">{placardReadout}</p>
        </div>

        <div className="v-placard__ribbons" aria-label="Four-stem enamel levels">
          {STEM_ORDER.map((role) => {
            const muted = mutedStems[role];
            const scaleX = muted ? 0.12 : Math.max(0.12, stemLevels[role] / 100);
            return (
              <span key={role} className="v-mini-ribbon" title={ENAMEL_PIGMENTS[role].label}>
                <span
                  className="v-mini-ribbon__fill"
                  style={{
                    backgroundColor: ENAMEL_PIGMENTS[role].hex,
                    transform: `scaleX(${scaleX})`,
                    opacity: muted ? 0.28 : 1,
                  }}
                />
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
