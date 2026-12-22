import { useEffect, useRef, useState } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { probePixelAt } from '../audio/imageAnalyzer';
import { formatKeySignature } from '../audio/scales';
import { soundEngine } from '../audio/soundEngine';
import type { ImageAnalysisResult, PixelProbeSample } from '../types/postcard';

export interface OpticalStageProps {
  imageSrc: string | null;
  analysis: ImageAnalysisResult | null;
  isPlaying: boolean;
  isAnalyzing: boolean;
  accentHex: string;
  caption: string;
  sourceBadge: string | null;
  prefersReducedMotion: boolean;
  onUnlockAudioIfNeeded: () => Promise<void>;
}

interface ReticleState {
  xPct: number;
  yPct: number;
  sample: PixelProbeSample;
  active: boolean;
}

export function OpticalStage({
  imageSrc,
  analysis,
  isPlaying,
  isAnalyzing,
  accentHex,
  caption,
  sourceBadge,
  prefersReducedMotion,
  onUnlockAudioIfNeeded,
}: OpticalStageProps): JSX.Element {
  const idleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const isProbingRef = useRef<boolean>(false);
  const reticleTimeoutRef = useRef<number | null>(null);
  const waveformRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(128)));

  const [reticle, setReticle] = useState<ReticleState | null>(null);
  const [activeSliceIdx, setActiveSliceIdx] = useState<number>(0);

  // Pre-upload procedural optical-acoustic light-field canvas (zero hardcoded JPEGs)
  useEffect(() => {
    if (imageSrc) {
      return;
    }
    const canvas = idleCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let animT = 0;
    let rafId: number | null = null;

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (): void => {
      animT += prefersReducedMotion ? 0 : 0.012;
      ctx.clearRect(0, 0, width, height);

      // Deep darkroom obsidian base
      ctx.fillStyle = '#0B0B0F';
      ctx.fillRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.48;
      const maxR = Math.min(width, height) * 0.42;

      // Breathing mathematical tungsten + cyan optical light-field
      const driftX = Math.sin(animT * 0.7) * maxR * 0.14;
      const driftY = Math.cos(animT * 0.5) * maxR * 0.1;

      const warmGlow = ctx.createRadialGradient(
        cx + driftX,
        cy + driftY,
        maxR * 0.04,
        cx,
        cy,
        maxR * 1.15
      );
      warmGlow.addColorStop(0, 'rgba(200, 169, 126, 0.28)');
      warmGlow.addColorStop(0.45, 'rgba(138, 102, 68, 0.11)');
      warmGlow.addColorStop(1, 'rgba(8, 8, 10, 0)');
      ctx.fillStyle = warmGlow;
      ctx.fillRect(0, 0, width, height);

      const coolGlow = ctx.createRadialGradient(
        cx - driftX * 1.2,
        cy - driftY,
        maxR * 0.02,
        cx - driftX,
        cy,
        maxR * 0.9
      );
      coolGlow.addColorStop(0, 'rgba(116, 152, 186, 0.18)');
      coolGlow.addColorStop(1, 'rgba(8, 8, 10, 0)');
      ctx.fillStyle = coolGlow;
      ctx.fillRect(0, 0, width, height);

      // Precision optical aperture rings
      ctx.save();
      ctx.strokeStyle = 'rgba(244, 241, 234, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * 0.92, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(200, 169, 126, 0.34)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const pts = 84;
      for (let i = 0; i <= pts; i++) {
        const a = (i / pts) * Math.PI * 2;
        const r =
          maxR * 0.68 +
          Math.sin(a * 5 + animT * 1.8) * 5 +
          Math.cos(a * 9 - animT * 1.1) * 2.5;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();

      // Rangefinder crosshair ticks
      ctx.strokeStyle = 'rgba(244, 241, 234, 0.22)';
      ctx.lineWidth = 1;
      const tickLen = 10;
      ctx.beginPath();
      ctx.moveTo(cx - tickLen, cy);
      ctx.lineTo(cx + tickLen, cy);
      ctx.moveTo(cx, cy - tickLen);
      ctx.lineTo(cx, cy + tickLen);
      ctx.stroke();

      // Subtle sweeping vertical optical hairline
      const sweepX = ((Math.sin(animT * 0.65) * 0.5 + 0.5) * 0.76 + 0.12) * width;
      ctx.strokeStyle = 'rgba(244, 241, 234, 0.16)';
      ctx.beginPath();
      ctx.moveTo(sweepX, height * 0.14);
      ctx.lineTo(sweepX, height * 0.86);
      ctx.stroke();

      // Bottom 24-column optical ruler ticks
      const rulerY = height - 22;
      const padX = Math.max(20, width * 0.08);
      const spanW = width - padX * 2;
      for (let i = 0; i < 24; i++) {
        const tx = padX + (i / 23) * spanW;
        const isMajor = i % 6 === 0;
        ctx.strokeStyle = isMajor
          ? 'rgba(244, 241, 234, 0.34)'
          : 'rgba(244, 241, 234, 0.14)';
        ctx.beginPath();
        ctx.moveTo(tx, rulerY);
        ctx.lineTo(tx, rulerY - (isMajor ? 10 : 5));
        ctx.stroke();
      }
      ctx.restore();

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    resize();
    draw();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [imageSrc, prefersReducedMotion]);

  // Post-upload live spatial playhead + slice bar + waveform overlay
  useEffect(() => {
    if (!imageSrc || !analysis) {
      return;
    }
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let rafId: number | null = null;
    let lastReportedSlice = -1;

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawOverlay = (): void => {
      ctx.clearRect(0, 0, width, height);
      const phase = soundEngine.getPlayheadPhase();
      const slices = analysis.slices;
      const sliceIdx =
        slices.length > 0
          ? Math.min(slices.length - 1, Math.floor(phase * slices.length))
          : 0;

      if (sliceIdx !== lastReportedSlice) {
        lastReportedSlice = sliceIdx;
        setActiveSliceIdx(sliceIdx);
      }

      const activeSlice = slices[sliceIdx];
      const scanColor = activeSlice?.hex || accentHex;
      const scanX = phase * width;

      // Soft vertical luminance bloom behind playhead
      if (isPlaying || !prefersReducedMotion) {
        const grad = ctx.createLinearGradient(scanX - 36, 0, scanX + 36, 0);
        grad.addColorStop(0, 'rgba(244, 241, 234, 0)');
        grad.addColorStop(0.5, `${scanColor}42`);
        grad.addColorStop(1, 'rgba(244, 241, 234, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(scanX - 36, 0, 72, height);
      }

      // Crisp 1.5px optical playhead hairline
      ctx.strokeStyle = isPlaying
        ? 'rgba(244, 241, 234, 0.92)'
        : 'rgba(244, 241, 234, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(scanX, 0);
      ctx.lineTo(scanX, height);
      ctx.stroke();

      // Playhead vertical brightness centroid dot
      if (activeSlice) {
        const dotY = (1 - activeSlice.verticalCentroid) * (height * 0.72) + height * 0.1;
        ctx.fillStyle = '#F4F1EA';
        ctx.beginPath();
        ctx.arc(scanX, dotY, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = scanColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(scanX, dotY, 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Bottom 24-column live luminance bar
      const barBaseY = height - 16;
      const padX = 16;
      const innerW = Math.max(1, width - padX * 2);
      const step = innerW / Math.max(1, slices.length);
      for (let i = 0; i < slices.length; i++) {
        const s = slices[i];
        if (!s) continue;
        const barH = 3 + s.luminance * 14;
        ctx.fillStyle =
          i === sliceIdx ? '#F4F1EA' : 'rgba(244, 241, 234, 0.32)';
        ctx.fillRect(
          padX + i * step + 2,
          barBaseY - barH,
          Math.max(2, step - 4),
          barH
        );
      }

      // Subtle live oscilloscope hairline near top of stage when playing
      if (isPlaying && soundEngine.getWaveformData(waveformRef.current)) {
        const samples = waveformRef.current;
        const waveY = 34;
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(244, 241, 234, 0.42)';
        ctx.lineWidth = 1;
        for (let i = 0; i < samples.length; i++) {
          const t = i / (samples.length - 1);
          const v = ((samples[i] ?? 128) - 128) / 128;
          const wx = padX + t * innerW;
          const wy = waveY + v * 14;
          if (i === 0) ctx.moveTo(wx, wy);
          else ctx.lineTo(wx, wy);
        }
        ctx.stroke();
      }

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(drawOverlay);
      }
    };

    resize();
    drawOverlay();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [imageSrc, analysis, isPlaying, accentHex, prefersReducedMotion]);

  useEffect(() => {
    return () => {
      if (reticleTimeoutRef.current !== null) {
        window.clearTimeout(reticleTimeoutRef.current);
      }
      soundEngine.releaseProbe();
    };
  }, []);

  const samplePointer = (e: ReactPointerEvent<HTMLDivElement>): PixelProbeSample | null => {
    if (!analysis || !stageRef.current) return null;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const xNorm = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const yNorm = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return probePixelAt(analysis, xNorm, yNorm);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!analysis || !imageSrc) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const sample = samplePointer(e);
    if (!sample) return;

    if (reticleTimeoutRef.current !== null) {
      window.clearTimeout(reticleTimeoutRef.current);
      reticleTimeoutRef.current = null;
    }

    isProbingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors
    }

    setReticle({
      xPct: sample.xNorm * 100,
      yPct: sample.yNorm * 100,
      sample,
      active: true,
    });

    soundEngine.setPlayheadPhase(sample.xNorm);
    void onUnlockAudioIfNeeded().then(() => {
      if (isProbingRef.current) {
        soundEngine.triggerProbe(sample);
      }
    });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isProbingRef.current || !analysis) return;
    const sample = samplePointer(e);
    if (!sample) return;
    setReticle({
      xPct: sample.xNorm * 100,
      yPct: sample.yNorm * 100,
      sample,
      active: true,
    });
    soundEngine.updateProbe(sample);
  };

  const endProbe = (): void => {
    if (!isProbingRef.current) return;
    isProbingRef.current = false;
    soundEngine.releaseProbe();
    setReticle((prev) => (prev ? { ...prev, active: false } : null));
    reticleTimeoutRef.current = window.setTimeout(() => {
      setReticle(null);
      reticleTimeoutRef.current = null;
    }, 650);
  };

  const activeSlice = analysis?.slices[activeSliceIdx];
  const keySig = analysis
    ? formatKeySignature(analysis.recipe.rootMidi, analysis.recipe.mode)
    : null;

  return (
    <div
      ref={stageRef}
      className={`vesper-stage${imageSrc ? ' is-developed' : ''}${isAnalyzing ? ' is-scanning' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endProbe}
      onPointerCancel={endProbe}
      role={imageSrc ? 'application' : 'img'}
      aria-label={
        imageSrc
          ? 'Interactive photograph acoustic stage. Touch or drag anywhere on the image to hear local color and luminance.'
          : 'Vesper optical-acoustic aperture stage waiting for a photograph.'
      }
    >
      {!imageSrc ? (
        <>
          <canvas ref={idleCanvasRef} className="vesper-stage__canvas" aria-hidden="true" />
          <div className="vesper-stage__idle-meta" aria-hidden="true">
            <span>OPTICAL APERTURE · 96×96</span>
            <span>f/1.4 · ZERO PRESETS</span>
          </div>
          <div className="vesper-stage__idle-center">
            <span className="vesper-stage__idle-badge">DROP OR DEVELOP ANY PHOTO</span>
          </div>
        </>
      ) : (
        <>
          <img
            src={imageSrc}
            alt={caption || 'Developed photograph'}
            className="vesper-stage__photo"
            draggable={false}
          />
          <canvas ref={overlayCanvasRef} className="vesper-stage__canvas" aria-hidden="true" />
          <div className="vesper-stage__scrim" aria-hidden="true" />

          {isAnalyzing ? <div className="vesper-stage__scanline" aria-hidden="true" /> : null}

          <div className="vesper-stage__hud-top">
            <span className="vesper-stage__chip">
              {sourceBadge ?? 'USER PHOTO'}
            </span>
            {keySig && analysis ? (
              <span className="vesper-stage__chip vesper-stage__chip--accent">
                {`${keySig} · ${analysis.bpm} BPM`}
              </span>
            ) : null}
          </div>

          <div className="vesper-stage__hud-bottom">
            <span className="vesper-stage__touch-hint">
              {reticle
                ? `${reticle.sample.noteName} · ${Math.round(reticle.sample.luminance * 100)}% LUM · ${reticle.sample.hex}`
                : activeSlice
                  ? `SLICE ${String(activeSlice.index + 1).padStart(2, '0')}/24 · ${Math.round(activeSlice.luminance * 100)}% LUM · TOUCH PHOTO TO PLAY`
                  : 'TOUCH & DRAG PHOTO TO PLAY'}
            </span>
          </div>

          {reticle ? (
            <div
              className={`vesper-reticle${reticle.active ? ' is-active' : ''}`}
              style={{
                left: `${reticle.xPct}%`,
                top: `${reticle.yPct}%`,
                borderColor: reticle.sample.hex,
              }}
              aria-hidden="true"
            >
              <span
                className="vesper-reticle__core"
                style={{ backgroundColor: reticle.sample.hex }}
              />
              <span className="vesper-reticle__label">{reticle.sample.noteName}</span>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
