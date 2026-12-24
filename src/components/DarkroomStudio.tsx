import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { probePixelAt, SPATIAL_SLICE_COUNT } from '../audio/imageAnalyzer';
import { formatKeySignature } from '../audio/scales';
import { soundEngine } from '../audio/soundEngine';
import { DARKROOM_LENSES, DARKROOM_STEMS, lensToIndex } from '../constants/acts';
import type {
  AcousticLens,
  ImageAnalysisResult,
  MirageStatus,
  PixelProbeSample,
  StemRole,
} from '../types/postcard';
import {
  CameraApertureIcon,
  PauseBarsIcon,
  PlayTriangleIcon,
  ShareHairlineIcon,
  UploadApertureIcon,
} from './Icons';
import type { StudioPhotoState } from './PublishSheet';

export interface DarkroomStudioProps {
  photo: StudioPhotoState;
  analysis: ImageAnalysisResult;
  mirageStatus?: MirageStatus;
  isAnalyzing?: boolean;
  isPublishOpen?: boolean;
  isAudioPlaying: boolean;
  lens: AcousticLens;
  stemLevels: Record<StemRole, number>;
  mutedStems: Record<StemRole, boolean>;
  soloRole: StemRole | null;
  error: string | null;
  prefersReducedMotion: boolean;
  onBackToStory: () => void;
  onTogglePlayPause: () => void;
  onUnlockAudioIfNeeded: () => Promise<void>;
  onLensChange: (lens: AcousticLens) => void;
  onStemLevelChange: (role: StemRole, levelPct: number) => void;
  onToggleMute: (role: StemRole) => void;
  onSoloStem: (role: StemRole | null) => void;
  onTriggerUpload: () => void;
  onOpenExport: () => void;
  onCaptureBlob: (file: File) => void;
  onNotify: (msg: string) => void;
}

const RULER_INDICES = Array.from({ length: SPATIAL_SLICE_COUNT }, (_, i) => i);

function pctToDbLabel(pct: number): string {
  if (pct <= 0) return '-∞ dB';
  const db = 20 * Math.log10(pct / 80);
  const rounded = Math.round(db * 10) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)} dB`;
}

function isArrowKeyOwnedByTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  ) {
    return true;
  }
  const widget = target.closest('[role="slider"], [role="radiogroup"], [role="radio"]');
  if (widget && !widget.classList.contains('dk-studio-ruler')) {
    return true;
  }
  return false;
}

export function DarkroomStudio({
  photo,
  analysis,
  mirageStatus = 'idle',
  isAnalyzing = false,
  isPublishOpen = false,
  isAudioPlaying,
  lens,
  stemLevels,
  mutedStems,
  soloRole,
  error,
  prefersReducedMotion,
  onBackToStory,
  onTogglePlayPause,
  onUnlockAudioIfNeeded,
  onLensChange,
  onStemLevelChange,
  onToggleMute,
  onSoloStem,
  onTriggerUpload,
  onOpenExport,
  onCaptureBlob,
  onNotify,
}: DarkroomStudioProps): JSX.Element {
  const deckRef = useRef<HTMLDivElement | null>(null);
  const printFrameRef = useRef<HTMLDivElement | null>(null);
  const scanlineRef = useRef<HTMLDivElement | null>(null);
  const playDiscRef = useRef<HTMLButtonElement | null>(null);
  const meterRefs = useRef<Record<StemRole, HTMLSpanElement | null>>({
    sub: null,
    chord: null,
    air: null,
    shimmer: null,
  });
  const sideMeterRefs = useRef<Record<StemRole, HTMLSpanElement | null>>({
    sub: null,
    chord: null,
    air: null,
    shimmer: null,
  });
  const spectrumBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const scanTickRefs = useRef<Array<HTMLSpanElement | null>>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [activeSlice, setActiveSlice] = useState<number>(0);
  const [probeState, setProbeState] = useState<{
    xPct: number;
    yPct: number;
    sample: PixelProbeSample;
  } | null>(null);
  const [draggingStem, setDraggingStem] = useState<StemRole | null>(null);
  const [isScrubbingRuler, setIsScrubbingRuler] = useState<boolean>(false);
  const [cameraOpen, setCameraOpen] = useState<boolean>(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [imgFailed, setImgFailed] = useState<boolean>(false);

  const keySig = formatKeySignature(analysis.recipe.rootMidi, analysis.recipe.mode);
  const lensIndex = lensToIndex(lens);

  const activeSliceRef = useRef<number>(0);

  useEffect(() => {
    activeSliceRef.current = activeSlice;
  }, [activeSlice]);

  useEffect(() => {
    const handleGlobalSliceKeys = (e: KeyboardEvent): void => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (isPublishOpen || cameraOpen || e.defaultPrevented) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (isArrowKeyOwnedByTarget(e.target)) return;

      e.preventDefault();
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const current = soundEngine.getActiveSliceIndex();
      const base = current >= 0 ? current : activeSliceRef.current;
      const next = (base + delta + SPATIAL_SLICE_COUNT) % SPATIAL_SLICE_COUNT;
      soundEngine.setPlayheadPhase(next / SPATIAL_SLICE_COUNT);
      activeSliceRef.current = next;
      setActiveSlice(next);
    };
    window.addEventListener('keydown', handleGlobalSliceKeys);
    return () => window.removeEventListener('keydown', handleGlobalSliceKeys);
  }, [cameraOpen, isPublishOpen]);

  useEffect(() => {
    setProbeState(null);
    setActiveSlice(0);
    setImgFailed(false);
    setCameraOpen(false);
  }, [photo.dataUrl]);

  // Measure mobile deck height via ResizeObserver so StatusToast never overlaps controls
  useEffect(() => {
    const el = deckRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    let lastHeight = -1;
    const ro = new ResizeObserver((entries) => {
      const nextHeight = Math.round(entries[0]?.contentRect.height ?? 248);
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        document.documentElement.style.setProperty('--mobile-deck-h', `${nextHeight}px`);
      });
    });
    ro.observe(el);
    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      ro.disconnect();
    };
  }, []);

  // 60fps GPU-only scanline + play-disc amplitude pulse + vertical meter bars
  useEffect(() => {
    let rafId = 0;
    const waveBuf = new Uint8Array(new ArrayBuffer(256));
    const tick = (): void => {
      const phase = soundEngine.getPlayheadPhase();
      if (scanlineRef.current) {
        scanlineRef.current.style.transform = `translate3d(${(phase * 100).toFixed(2)}%, 0, 0)`;
      }
      const nextSlice = Math.min(
        SPATIAL_SLICE_COUNT - 1,
        Math.floor(phase * SPATIAL_SLICE_COUNT)
      );
      setActiveSlice((prev) => (prev === nextSlice ? prev : nextSlice));

      // Compute lightweight RMS from live analyser waveform
      let rms = 0;
      if (isAudioPlaying && soundEngine.isInitialized()) {
        if (soundEngine.getWaveformData(waveBuf)) {
          let sum = 0;
          for (let i = 0; i < waveBuf.length; i += 4) {
            const v = ((waveBuf[i] ?? 128) - 128) / 128;
            sum += v * v;
          }
          rms = Math.min(1, Math.sqrt(sum / (waveBuf.length / 4)) * 3.2);
        }
      }

      if (playDiscRef.current) {
        playDiscRef.current.style.setProperty(
          '--amp',
          prefersReducedMotion ? '0' : rms.toFixed(3)
        );
      }

      // GPU scaleY() stem meters + side-by-side live level strips (zero layout reflow)
      const now = performance.now() * 0.004;
      DARKROOM_STEMS.forEach((stem, idx) => {
        const level = stemLevels[stem.role] / 100;
        const isMuted = mutedStems[stem.role];
        const liveBounce =
          isAudioPlaying && !isMuted
            ? Math.min(1, level * (0.65 + rms * 0.45 + 0.1 * Math.sin(now + idx * 1.4)))
            : level * 0.22;
        const val = isMuted ? 0.04 : liveBounce;
        const bar = meterRefs.current[stem.role];
        if (bar) {
          bar.style.transform = `scaleY(${level.toFixed(3)})`;
        }
        const side = sideMeterRefs.current[stem.role];
        if (side) {
          side.style.transform = `scaleY(${val.toFixed(3)})`;
        }
      });

      // Live vertical waveform ticks along the amber scanline & bottom spectrum bars
      for (let i = 0; i < 24; i += 1) {
        const sample = Math.abs(((waveBuf[i * 10] ?? 128) - 128) / 128);
        const sVal = isAudioPlaying
          ? Math.min(1, 0.14 + sample * 2.2 + 0.16 * Math.abs(Math.sin(now * 1.2 + i * 0.55)))
          : 0.14 + 0.1 * Math.abs(Math.sin(i * 0.72));
        const spec = spectrumBarRefs.current[i];
        if (spec) {
          spec.style.transform = `scaleY(${sVal.toFixed(3)})`;
        }
        const tick = scanTickRefs.current[i];
        if (tick) {
          const wScale = isAudioPlaying
            ? Math.min(1, 0.22 + sample * 2.4 + 0.2 * Math.abs(Math.cos(now + i * 0.8)))
            : 0.22 + 0.18 * Math.abs(Math.sin(i * 0.9));
          tick.style.transform = `scaleX(${wScale.toFixed(3)})`;
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isAudioPlaying, mutedStems, prefersReducedMotion, stemLevels]);

  // Inline Live Camera lifecycle
  const stopCameraTracks = useCallback((): void => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const openInlineCamera = useCallback(
    async (nextFacing: 'environment' | 'user' = facingMode): Promise<void> => {
      if (!navigator.mediaDevices?.getUserMedia) {
        onNotify('Camera unavailable here — choose a photo instead.');
        onTriggerUpload();
        return;
      }
      stopCameraTracks();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: nextFacing },
          audio: false,
        });
        streamRef.current = stream;
        setFacingMode(nextFacing);
        setCameraOpen(true);
      } catch {
        onNotify('Camera permission denied — choose a photo instead.');
        setCameraOpen(false);
      }
    },
    [facingMode, onNotify, onTriggerUpload, stopCameraTracks]
  );

  useEffect(() => {
    if (cameraOpen && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {
        // Autoplay muted playsInline fallback
      });
    }
  }, [cameraOpen]);

  useEffect(() => {
    return () => {
      stopCameraTracks();
    };
  }, [stopCameraTracks]);

  const handleCaptureFrame = (): void => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return;
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, c.width, c.height);
    c.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `vesper-camera-${Date.now()}.jpg`, {
          type: 'image/jpeg',
        });
        stopCameraTracks();
        setCameraOpen(false);
        onCaptureBlob(file);
      },
      'image/jpeg',
      0.92
    );
  };

  // L3 Touch-to-Hear pixel probing on L1 print
  const triggerOrUpdateProbe = (
    e: ReactPointerEvent<HTMLDivElement>,
    isInitial: boolean
  ): void => {
    const box = printFrameRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(rect.height, 1)));
    const sample = probePixelAt(analysis, nx, ny);
    setProbeState({ xPct: nx * 100, yPct: ny * 100, sample });

    if (isInitial) {
      void onUnlockAudioIfNeeded().then(() => {
        soundEngine.triggerProbe(sample);
      });
    } else {
      soundEngine.updateProbe(sample);
    }
  };

  const handlePrintPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (cameraOpen) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    triggerOrUpdateProbe(e, true);
  };

  const handlePrintPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!probeState || cameraOpen) return;
    triggerOrUpdateProbe(e, false);
  };

  const handlePrintPointerUp = (): void => {
    if (!probeState) return;
    soundEngine.releaseProbe();
    setProbeState(null);
  };

  // L2 Scrubbable 24-tick micro-ruler
  const scrubRulerFromEvent = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.min(0.999, Math.max(0, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    soundEngine.setPlayheadPhase(nx);
    setActiveSlice(Math.floor(nx * SPATIAL_SLICE_COUNT));
  };

  // Vertical fader drag handler (drag anywhere along track)
  const updateFaderFromPointer = (
    role: StemRole,
    e: ReactPointerEvent<HTMLDivElement>
  ): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ny = 1 - Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(rect.height, 1)));
    onStemLevelChange(role, Math.round(ny * 100));
  };

  return (
    <div className="dk-studio" aria-label="Vesper Warm Darkroom Studio">
      {/* LEFT STAGE (64% Desktop / Upper Stage Mobile) */}
      <section className="dk-studio-stage">
        {/* Top Utility Rail */}
        <header className="dk-studio-topbar">
          <button
            type="button"
            className="dk-pill dk-pill--subtle"
            onClick={onBackToStory}
          >
            ← Story
          </button>

          <span className="dk-studio-wordmark">Vesper</span>

          <div className="dk-studio-topbar__meta">
            <span className="dk-studio-topbar__kicker">VESPER // PHOTO-TO-SOUND STUDIO</span>
            <span className="dk-mono-slice">
              <span className="dk-eyebrow-dot" aria-hidden="true" />
              {`48 KHZ · SLICE ${String(activeSlice + 1).padStart(2, '0')} / ${SPATIAL_SLICE_COUNT}`}
            </span>
          </div>

          <div className="dk-studio-topbar__mobile-actions">
            <button
              type="button"
              className="dk-icon-btn"
              onClick={() => void openInlineCamera(facingMode)}
              aria-label="Open live camera"
            >
              <CameraApertureIcon width={16} height={16} />
            </button>
            <button
              type="button"
              className="dk-icon-btn"
              onClick={onTriggerUpload}
              aria-label="Choose another photograph"
            >
              <UploadApertureIcon width={16} height={16} />
            </button>
            <button
              type="button"
              className="dk-icon-btn dk-icon-btn--amber"
              onClick={onOpenExport}
              aria-label="Open Export Studio"
            >
              <ShareHairlineIcon width={16} height={16} />
            </button>
          </div>
        </header>

        {/* L1 Developed Print Inside Smoked Dichroic Glass Bezel */}
        <div className="dk-print-center">
          <div
            ref={printFrameRef}
            className={`dk-print-bezel${probeState ? ' is-probing' : ''}`}
            onPointerDown={handlePrintPointerDown}
            onPointerMove={handlePrintPointerMove}
            onPointerUp={handlePrintPointerUp}
            onPointerCancel={handlePrintPointerUp}
            style={{
              ['--bezel-tint' as string]: analysis.dominantAccentHex,
            }}
          >
            {cameraOpen ? (
              <div className="dk-camera-viewfinder">
                <video
                  ref={videoRef}
                  className="dk-camera-video"
                  playsInline
                  muted
                  autoPlay
                />
                <div className="dk-camera-thirds" aria-hidden="true" />
              </div>
            ) : imgFailed ? (
              <div className="dk-print-fallback" role="alert">
                <p>Could not display that photo.</p>
                <button
                  type="button"
                  className="dk-pill dk-pill--subtle"
                  onClick={onTriggerUpload}
                >
                  Choose another
                </button>
              </div>
            ) : (
              <>
                <img
                  key={`${photo.width}x${photo.height}-${photo.byteSize}-${photo.dataUrl.slice(-24)}`}
                  src={photo.dataUrl}
                  alt={photo.caption.trim() || 'Developed photograph in Vesper darkroom'}
                  className="dk-print-img"
                  draggable={false}
                  onError={() => setImgFailed(true)}
                />

                {/* L2: 1.5px Warm Amber Optical Scan Hairline + Waveform Tick Spine */}
                <div className="dk-scan-layer" aria-hidden="true">
                  <div ref={scanlineRef} className="dk-scan-hairline">
                    <div className="dk-scan-spine">
                      {RULER_INDICES.map((idx) => (
                        <span
                          key={idx}
                          ref={(el) => {
                            scanTickRefs.current[idx] = el;
                          }}
                          className="dk-scan-spine__tick"
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* L3: 44px Leica Optical Reticle + Edge-Clamped Floating Liquid Glass Chip */}
                {probeState ? (
                  <div
                    className="dk-reticle-anchor"
                    style={{
                      left: `${probeState.xPct}%`,
                      top: `${probeState.yPct}%`,
                    }}
                  >
                    <div className="dk-leica-reticle" />
                    <div
                      className={`dk-reticle-chip${probeState.yPct < 20 ? ' is-below' : ''}`}
                      style={
                        probeState.xPct < 18
                          ? { left: 0, transform: probeState.yPct < 20 ? 'translate(0, 14px)' : 'translate(0, calc(-100% - 14px))' }
                          : probeState.xPct > 82
                            ? { left: 'auto', right: 0, transform: probeState.yPct < 20 ? 'translate(0, 14px)' : 'translate(0, calc(-100% - 14px))' }
                            : undefined
                      }
                    >
                      <span
                        className="dk-reticle-dot"
                        style={{ backgroundColor: probeState.sample.hex }}
                      />
                      <span>
                        {probeState.sample.objectName
                          ? `${probeState.sample.noteName} · ${probeState.sample.hex} · ${probeState.sample.objectName.toUpperCase()}`
                          : `${probeState.sample.noteName} · ${probeState.sample.hex}`}
                      </span>
                    </div>
                  </div>
                ) : null}
              </>
            )}
            {isAnalyzing ? (
              <div
                className="dk-developing-scrim"
                role="status"
                aria-live="polite"
                aria-busy="true"
                style={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 12,
                  display: 'grid',
                  placeItems: 'center',
                  background: 'rgba(14, 11, 9, 0.58)',
                  backdropFilter: 'blur(4px)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11px',
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  color: 'var(--accent-amber)',
                }}
              >
                Developing print…
              </div>
            ) : null}
          </div>

          {/* L2: Scrubbable 24-Tick Micro-Ruler (or Camera Shutter Bar) */}
          {cameraOpen ? (
            <div className="dk-camera-bar">
              <button
                type="button"
                className="dk-pill dk-pill--subtle"
                onClick={() => {
                  stopCameraTracks();
                  setCameraOpen(false);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dk-shutter-disc"
                onClick={handleCaptureFrame}
                aria-label="Capture photograph"
              />
              <button
                type="button"
                className="dk-pill dk-pill--subtle"
                onClick={() =>
                  void openInlineCamera(
                    facingMode === 'environment' ? 'user' : 'environment'
                  )
                }
              >
                Flip
              </button>
            </div>
          ) : (
            <div
              className={`dk-studio-ruler${isScrubbingRuler ? ' is-scrubbing' : ''}`}
              role="slider"
              aria-label="24-slice acoustic scanline position"
              aria-valuemin={1}
              aria-valuemax={SPATIAL_SLICE_COUNT}
              aria-valuenow={activeSlice + 1}
              tabIndex={0}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setIsScrubbingRuler(true);
                scrubRulerFromEvent(e);
              }}
              onPointerMove={(e) => {
                if (isScrubbingRuler) scrubRulerFromEvent(e);
              }}
              onPointerUp={() => setIsScrubbingRuler(false)}
              onPointerCancel={() => setIsScrubbingRuler(false)}
            >
              <div className="dk-studio-ruler__ticks">
                {RULER_INDICES.map((i) => (
                  <span
                    key={i}
                    className={`dk-studio-ruler__tick${i === activeSlice ? ' is-active' : ''}${
                      i === 0 || i === 5 || i === 11 || i === 17 || i === 23
                        ? ' is-major'
                        : ''
                    }`}
                  />
                ))}
              </div>
              <div className="dk-studio-ruler__labels" aria-hidden="true">
                <span>01</span>
                <span>06</span>
                <span>12</span>
                <span>18</span>
                <span>24</span>
              </div>
              <div className="dk-studio-ruler__meta" aria-hidden="true">
                <span>OPTICAL SCANNER</span>
                <span>{`${keySig} · ${analysis.bpm} BPM`}</span>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* RIGHT CONSOLE (36% Desktop) / BOTTOM TACTILE DECK (Mobile) — Single Liquid Glass Layer */}
      <aside ref={deckRef} className="dk-console-deck" aria-label="Tactile instrument console">
        {/* Desktop Action Strip */}
        <div className="dk-console-actions">
          <button
            type="button"
            className="dk-console-btn"
            onClick={() => void openInlineCamera(facingMode)}
          >
            <CameraApertureIcon width={14} height={14} />
            <span>Camera</span>
          </button>
          <button
            type="button"
            className="dk-console-btn"
            onClick={onTriggerUpload}
          >
            <UploadApertureIcon width={14} height={14} />
            <span>+ Photo</span>
          </button>
          <button
            type="button"
            className="dk-console-btn dk-console-btn--amber"
            onClick={onOpenExport}
          >
            <ShareHairlineIcon width={14} height={14} />
            <span>Export</span>
          </button>
        </div>

        {/* Desktop Title & Key Signature */}
        <div className="dk-console-meta-block">
          <h1 className="dk-studio-title">
            {photo.caption.trim() || analysis.semantic?.autoTitle || `${keySig} Study`}
          </h1>
          <p className="dk-studio-specs">
            {`${keySig} · ${analysis.bpm} BPM · ${analysis.kelvinEstimate}K`}
          </p>
        </div>

        {/* Transport Disc + 3-Lens Sliding Capsule */}
        <div className="dk-transport-row">
          <button
            ref={playDiscRef}
            type="button"
            className={`dk-play-disc${isAudioPlaying ? ' is-playing' : ''}`}
            onClick={onTogglePlayPause}
            aria-label={isAudioPlaying ? 'Pause soundscape' : 'Play soundscape'}
            aria-pressed={isAudioPlaying}
          >
            {isAudioPlaying ? (
              <PauseBarsIcon width={17} height={17} />
            ) : (
              <PlayTriangleIcon width={17} height={17} />
            )}
          </button>

          <div
            className="dk-lens-capsule"
            role="radiogroup"
            aria-label="Acoustic lens selector"
            style={{ ['--lens-index' as string]: lensIndex }}
          >
            <span className="dk-lens-capsule__thumb" aria-hidden="true" />
            {DARKROOM_LENSES.map((item) => {
              const selected = lens === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`dk-lens-capsule__btn${selected ? ' is-active' : ''}`}
                  onClick={() => onLensChange(item.id)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 4 Vertical Tactile Stem Faders (SUB / CHORD / AIR / SHIMMER) */}
        <div className="dk-fader-bank" aria-label="Four-stem mixer">
          {DARKROOM_STEMS.map((stem) => {
            const level = stemLevels[stem.role];
            const isMuted = mutedStems[stem.role];
            const isSolo = soloRole === stem.role;
            const isDimmed = soloRole !== null && !isSolo;
            const isDragging = draggingStem === stem.role;

            return (
              <div
                key={stem.role}
                className={`dk-fader-strip${isDimmed ? ' is-dimmed' : ''}`}
              >
                <span className="dk-fader-label">{stem.label}</span>

                <div
                  className="dk-fader-track-zone"
                  role="slider"
                  tabIndex={0}
                  aria-label={`${stem.label} stem level`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={level}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDraggingStem(stem.role);
                    updateFaderFromPointer(stem.role, e);
                  }}
                  onPointerMove={(e) => {
                    if (draggingStem === stem.role) {
                      updateFaderFromPointer(stem.role, e);
                    }
                  }}
                  onPointerUp={() => setDraggingStem(null)}
                  onPointerCancel={() => setDraggingStem(null)}
                  onDoubleClick={() => onStemLevelChange(stem.role, 75)}
                  onKeyDown={(e) => {
                    const step = e.shiftKey ? 10 : 5;
                    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
                      e.preventDefault();
                      onStemLevelChange(stem.role, level + step);
                    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
                      e.preventDefault();
                      onStemLevelChange(stem.role, level - step);
                    }
                  }}
                >
                  {/* OP-1 Field drag-only numeric dB pop-up */}
                  <span
                    className="dk-fader-popup"
                    data-active={isDragging ? 'true' : 'false'}
                    style={{ bottom: `calc(${level}% + 12px)` }}
                  >
                    {pctToDbLabel(level)}
                  </span>

                  <div className="dk-fader-well-group">
                    <div className="dk-fader-well">
                      <span
                        ref={(el) => {
                          meterRefs.current[stem.role] = el;
                        }}
                        className="dk-fader-meter"
                      />
                    </div>
                    <div className="dk-fader-side-vu" aria-hidden="true">
                      <span
                        ref={(el) => {
                          sideMeterRefs.current[stem.role] = el;
                        }}
                        className="dk-fader-side-vu__fill"
                      />
                    </div>
                  </div>

                  <span
                    className={`dk-fader-cap${isDragging ? ' is-dragging' : ''}`}
                    style={{ bottom: `calc(${level}% - 7px)` }}
                    aria-hidden="true"
                  />
                </div>

                {/* 26x26px M/S Badges with invisible 44x44px touch targets */}
                <div className="dk-ms-row">
                  <button
                    type="button"
                    className="dk-ms-badge"
                    data-state={isMuted ? 'mute' : 'idle'}
                    aria-pressed={isMuted}
                    aria-label={`Mute ${stem.label}`}
                    onClick={() => onToggleMute(stem.role)}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    className="dk-ms-badge"
                    data-state={isSolo ? 'solo' : 'idle'}
                    aria-pressed={isSolo}
                    aria-label={`Solo ${stem.label}`}
                    onClick={() => onSoloStem(isSolo ? null : stem.role)}
                  >
                    S
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {error ? (
          <p className="dk-error-banner" role="alert">
            {error}
          </p>
        ) : null}

        {/* Desktop Live Optical Harmonics Strip */}
        <div className="dk-console-spectrum" aria-hidden="true">
          <div className="dk-console-spectrum__bars">
            {RULER_INDICES.map((i) => (
              <span
                key={i}
                ref={(el) => {
                  spectrumBarRefs.current[i] = el;
                }}
                className="dk-console-spectrum__bar"
              />
            ))}
          </div>
          <div className="dk-console-spectrum__meta">
            <span>
              {analysis.semantic
                ? 'OPTICAL + MIRAGE'
                : mirageStatus === 'loading' || mirageStatus === 'analyzing'
                  ? 'OPTICAL · MIRAGE SCAN'
                  : 'OPTICAL HARMONICS'}
            </span>
            <span>{`${analysis.kelvinEstimate}K · 48KHZ`}</span>
          </div>
        </div>

        <p className="dk-console-shortcuts">
          Space Play · ←/→ Slice · 1–3 Lens · E Export
        </p>
      </aside>
    </div>
  );
}
