import { useEffect, useRef } from 'react';
import type { JSX, KeyboardEvent, PointerEvent } from 'react';
import type { StemRole, SwatchRecord } from '../types/postcard';
import { PauseBarsIcon, PlayTriangleIcon } from './Icons';

const WAVEFORM_HEIGHT_CSS = 22;
const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

const ROLE_LABELS: Record<StemRole, string> = {
  sub: 'SUB',
  chord: 'CHORD',
  air: 'AIR',
  shimmer: 'SHIMMER',
};

function drawCalmCenterLine(
  ctx: CanvasRenderingContext2D,
  width: number
): void {
  if (width <= 0) {
    return;
  }
  ctx.clearRect(0, 0, width, WAVEFORM_HEIGHT_CSS);
  ctx.beginPath();
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.32)';
  ctx.lineWidth = 1.3;
  ctx.moveTo(0, WAVEFORM_HEIGHT_CSS / 2);
  ctx.lineTo(width, WAVEFORM_HEIGHT_CSS / 2);
  ctx.stroke();
}

interface StemSwatchButtonProps {
  swatch: SwatchRecord;
  isMuted: boolean;
  isSoloed: boolean;
  onToggleMute: (role: StemRole) => void;
  onSoloStem: (role: StemRole | null) => void;
}

function StemSwatchButton({
  swatch,
  isMuted,
  isSoloed,
  onToggleMute,
  onSoloStem,
}: StemSwatchButtonProps): JSX.Element {
  const timerRef = useRef<number | null>(null);
  const longPressResetTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef<boolean>(false);
  const keyboardSoloFiredRef = useRef<boolean>(false);
  const keyboardSoloResetTimerRef = useRef<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const startPointRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isSoloedRef = useRef<boolean>(isSoloed);
  isSoloedRef.current = isSoloed;

  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const clearLongPressResetTimer = (): void => {
    if (longPressResetTimerRef.current !== null) {
      window.clearTimeout(longPressResetTimerRef.current);
      longPressResetTimerRef.current = null;
    }
  };

  const clearKeyboardSoloResetTimer = (): void => {
    if (keyboardSoloResetTimerRef.current !== null) {
      window.clearTimeout(keyboardSoloResetTimerRef.current);
      keyboardSoloResetTimerRef.current = null;
    }
  };

  const scheduleLongPressReset = (): void => {
    clearLongPressResetTimer();
    longPressResetTimerRef.current = window.setTimeout(() => {
      longPressFiredRef.current = false;
      longPressResetTimerRef.current = null;
    }, 350);
  };

  const scheduleKeyboardSoloReset = (): void => {
    clearKeyboardSoloResetTimer();
    keyboardSoloResetTimerRef.current = window.setTimeout(() => {
      keyboardSoloFiredRef.current = false;
      keyboardSoloResetTimerRef.current = null;
    }, 350);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (longPressResetTimerRef.current !== null) {
        window.clearTimeout(longPressResetTimerRef.current);
        longPressResetTimerRef.current = null;
      }
      if (keyboardSoloResetTimerRef.current !== null) {
        window.clearTimeout(keyboardSoloResetTimerRef.current);
        keyboardSoloResetTimerRef.current = null;
      }
    };
  }, []);

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) {
      return;
    }
    clearTimer();
    clearLongPressResetTimer();
    longPressFiredRef.current = false;
    activePointerIdRef.current = e.pointerId;
    startPointRef.current = { x: e.clientX, y: e.clientY };

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      longPressFiredRef.current = true;
      onSoloStem(isSoloedRef.current ? null : swatch.role);
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>): void => {
    if (e.pointerId !== activePointerIdRef.current) {
      return;
    }
    const dx = e.clientX - startPointRef.current.x;
    const dy = e.clientY - startPointRef.current.y;
    if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) {
      clearTimer();
      activePointerIdRef.current = null;
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLButtonElement>): void => {
    if (e.pointerId !== activePointerIdRef.current) {
      return;
    }
    clearTimer();
    activePointerIdRef.current = null;
    if (longPressFiredRef.current) {
      scheduleLongPressReset();
    }
  };

  const handlePointerCancelOrLeave = (): void => {
    clearTimer();
    activePointerIdRef.current = null;
    if (longPressFiredRef.current) {
      scheduleLongPressReset();
    }
  };

  const handleClick = (): void => {
    if (longPressFiredRef.current) {
      clearLongPressResetTimer();
      longPressFiredRef.current = false;
      return;
    }
    if (keyboardSoloFiredRef.current) {
      clearKeyboardSoloResetTimer();
      keyboardSoloFiredRef.current = false;
      return;
    }
    onToggleMute(swatch.role);
  };

  const handleDoubleClick = (): void => {
    if (longPressFiredRef.current || keyboardSoloFiredRef.current) {
      return;
    }
    onSoloStem(isSoloedRef.current ? null : swatch.role);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.shiftKey && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) {
        return;
      }
      keyboardSoloFiredRef.current = true;
      scheduleKeyboardSoloReset();
      onSoloStem(isSoloedRef.current ? null : swatch.role);
    }
  };

  const roleText = ROLE_LABELS[swatch.role];
  const clampedGain = Math.max(0.08, Math.min(1, swatch.gain));
  const statusText = isSoloed ? 'soloed' : isMuted ? 'muted' : 'active';

  return (
    <button
      type="button"
      className={`vesper-stem-btn${isMuted ? ' is-muted' : ''}${isSoloed ? ' is-solo' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancelOrLeave}
      onPointerLeave={handlePointerCancelOrLeave}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      aria-pressed={!isMuted}
      title={`Tap to mute/unmute ${roleText} · Double-tap, hold, or Shift+Enter to solo`}
      aria-label={`${roleText} stem (${swatch.label}), ${statusText}. Tap to ${isMuted ? 'unmute' : 'mute'}, double-tap, hold, or Shift+Enter to ${isSoloed ? 'unsolo' : 'solo'}.`}
    >
      <span
        className="vesper-stem-swatch"
        style={{ backgroundColor: swatch.hex }}
        aria-hidden="true"
      />
      <span className="vesper-stem-name">{roleText}</span>
      <span
        className="vesper-stem-meter"
        style={{
          backgroundColor: swatch.hex,
          transform: `scaleX(${isMuted ? 0.08 : clampedGain})`,
        }}
        aria-hidden="true"
      />
    </button>
  );
}

export interface StemDockProps {
  isPlaying: boolean;
  scaleLabel: string;
  accentHex: string;
  prefersReducedMotion: boolean;
  swatches: readonly [SwatchRecord, SwatchRecord, SwatchRecord, SwatchRecord];
  mutedStems: Record<StemRole, boolean>;
  soloRole: StemRole | null;
  onTogglePlayPause: () => void;
  onToggleMute: (role: StemRole) => void;
  onSoloStem: (role: StemRole | null) => void;
  getWaveformData: (target: Uint8Array<ArrayBuffer>) => boolean;
}

export function StemDock({
  isPlaying,
  scaleLabel,
  accentHex,
  prefersReducedMotion,
  swatches,
  mutedStems,
  soloRole,
  onTogglePlayPause,
  onToggleMute,
  onSoloStem,
  getWaveformData,
}: StemDockProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveformRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(128));
  const canvasWidthRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const accentHexRef = useRef<string>(accentHex);

  isPlayingRef.current = isPlaying;
  accentHexRef.current = accentHex;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const syncCanvasSize = (): void => {
      const clientWidth = canvas.clientWidth;
      if (clientWidth <= 0) {
        return;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetWidth = Math.max(1, Math.round(clientWidth * dpr));
      const targetHeight = Math.round(WAVEFORM_HEIGHT_CSS * dpr);

      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }

      canvasWidthRef.current = clientWidth;

      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (prefersReducedMotion && !isPlayingRef.current) {
          drawCalmCenterLine(ctx, clientWidth);
        }
      }
    };

    syncCanvasSize();

    let observer: ResizeObserver | null = null;
    let resizeRafId = 0;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        if (resizeRafId) return;
        resizeRafId = window.requestAnimationFrame(() => {
          resizeRafId = 0;
          syncCanvasSize();
        });
      });
      observer.observe(canvas);
    }

    window.addEventListener('resize', syncCanvasSize);

    return () => {
      if (resizeRafId) {
        window.cancelAnimationFrame(resizeRafId);
      }
      observer?.disconnect();
      window.removeEventListener('resize', syncCanvasSize);
    };
  }, [prefersReducedMotion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    let rafId: number | null = null;
    let animT = 0;

    const cancelLoop = (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const drawFrame = (): void => {
      const width = canvasWidthRef.current || canvas.clientWidth;
      if (document.visibilityState === 'hidden') {
        rafId = null;
        return;
      }

      if (width > 0) {
        const playing = isPlayingRef.current;
        const accent = accentHexRef.current || '#e3a65b';
        animT += 0.018;

        ctx.clearRect(0, 0, width, WAVEFORM_HEIGHT_CSS);
        ctx.beginPath();
        ctx.strokeStyle = playing ? accent : 'rgba(244, 241, 234, 0.32)';
        ctx.lineWidth = 1.3;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const midY = WAVEFORM_HEIGHT_CSS / 2;
        const samples = 64;

        if (playing) {
          const hasData = getWaveformData(waveformRef.current);
          if (hasData) {
            const buf = waveformRef.current;
            const bufLen = buf.length;
            for (let i = 0; i < samples; i++) {
              const x = (i / (samples - 1)) * width;
              const idx = Math.floor((i / samples) * bufLen);
              const v = ((buf[idx] ?? 128) - 128) / 128;
              const y = midY + v * WAVEFORM_HEIGHT_CSS * 1.35;
              if (i === 0) {
                ctx.moveTo(x, y);
              } else {
                ctx.lineTo(x, y);
              }
            }
          } else {
            ctx.moveTo(0, midY);
            ctx.lineTo(width, midY);
          }
        } else {
          for (let i = 0; i < samples; i++) {
            const x = (i / (samples - 1)) * width;
            const y = midY + Math.sin(i * 0.32 + animT * 1.6) * 2.2;
            if (i === 0) {
              ctx.moveTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
          }
        }

        ctx.stroke();
      }

      rafId = window.requestAnimationFrame(drawFrame);
    };

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        cancelLoop();
        drawCalmCenterLine(ctx, canvasWidthRef.current || canvas.clientWidth);
      } else if (!prefersReducedMotion && rafId === null) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    if (prefersReducedMotion && !isPlaying) {
      drawCalmCenterLine(ctx, canvasWidthRef.current || canvas.clientWidth);
      return;
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (document.visibilityState !== 'hidden') {
      rafId = window.requestAnimationFrame(drawFrame);
    }

    return () => {
      cancelLoop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isPlaying, prefersReducedMotion, getWaveformData]);

  return (
    <div className="vesper-console-wrap">
      <aside className="vesper-console" aria-label="4-stem acoustic mixer">
        <div className="vesper-console__top">
          <button
            type="button"
            className="vesper-play-toggle"
            onClick={onTogglePlayPause}
            aria-label={isPlaying ? 'Pause soundscape' : 'Play soundscape'}
            aria-pressed={isPlaying}
          >
            {isPlaying ? (
              <PauseBarsIcon width={13} height={13} />
            ) : (
              <PlayTriangleIcon width={13} height={13} />
            )}
          </button>

          <div className="vesper-wave-wrap">
            <canvas
              ref={canvasRef}
              className="vesper-wave-canvas"
              aria-hidden="true"
            />
          </div>

          <span className="vesper-console__key">{scaleLabel}</span>
        </div>

        <div className="vesper-stem-grid" role="group" aria-label="Acoustic stems">
          {swatches.map((swatch) => (
            <StemSwatchButton
              key={swatch.role}
              swatch={swatch}
              isMuted={mutedStems[swatch.role]}
              isSoloed={soloRole === swatch.role}
              onToggleMute={onToggleMute}
              onSoloStem={onSoloStem}
            />
          ))}
        </div>
      </aside>
    </div>
  );
}
