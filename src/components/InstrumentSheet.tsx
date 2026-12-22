import { useEffect, useRef, useState } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import type { AcousticLens, StemRole } from '../types/postcard';
import { EnamelMixer } from './EnamelMixer';

export interface InstrumentSheetProps {
  open: boolean;
  lens: AcousticLens;
  stemLevels: Record<StemRole, number>;
  mutedStems: Record<StemRole, boolean>;
  soloRole: StemRole | null;
  onClose: () => void;
  onLensChange: (lens: AcousticLens) => void;
  onStemLevelChange: (role: StemRole, levelPct: number) => void;
  onToggleMute: (role: StemRole) => void;
  onSoloStem: (role: StemRole | null) => void;
  onOpenExport: () => void;
  onTriggerUpload: () => void;
  onTriggerCamera: () => void;
}

export function InstrumentSheet({
  open,
  lens,
  stemLevels,
  mutedStems,
  soloRole,
  onClose,
  onLensChange,
  onStemLevelChange,
  onToggleMute,
  onSoloStem,
  onOpenExport,
  onTriggerUpload,
  onTriggerCamera,
}: InstrumentSheetProps): JSX.Element | null {
  const [dragOffsetY, setDragOffsetY] = useState<number>(0);
  const dragStartRef = useRef<{ y: number; timeMs: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setDragOffsetY(0);
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  // Header-only drag-to-dismiss isolation (never fires when sliding horizontal faders)
  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragStartRef.current = { y: e.clientY, timeMs: performance.now() };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors
    }
  };

  const handleHeaderPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const start = dragStartRef.current;
    if (!start) return;
    const dy = Math.max(0, e.clientY - start.y);
    setDragOffsetY(dy);
  };

  const handleHeaderPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const start = dragStartRef.current;
    if (!start) return;
    const dy = Math.max(0, e.clientY - start.y);
    const dt = Math.max(1, performance.now() - start.timeMs);
    dragStartRef.current = null;
    if (dy > 96 || dy / dt > 0.55) {
      onClose();
    } else {
      setDragOffsetY(0);
    }
  };

  return (
    <div
      className="v-sheet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="v-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="v-instrument-sheet-title"
        style={{
          transform: dragOffsetY > 0 ? `translate3d(0, ${dragOffsetY}px, 0)` : undefined,
          transition: dragOffsetY > 0 ? 'none' : undefined,
        }}
      >
        <div
          className="v-sheet__drag-header"
          onPointerDown={handleHeaderPointerDown}
          onPointerMove={handleHeaderPointerMove}
          onPointerUp={handleHeaderPointerUp}
          onPointerCancel={handleHeaderPointerUp}
        >
          <span className="v-sheet__pill" aria-hidden="true" />
          <h2 id="v-instrument-sheet-title" className="v-sheet__title">
            Instrument
          </h2>
          <button
            type="button"
            className="v-btn v-btn--ghost"
            onClick={onClose}
          >
            Done
          </button>
        </div>

        <div className="v-sheet__body">
          <EnamelMixer
            lens={lens}
            stemLevels={stemLevels}
            mutedStems={mutedStems}
            soloRole={soloRole}
            onLensChange={onLensChange}
            onStemLevelChange={onStemLevelChange}
            onToggleMute={onToggleMute}
            onSoloStem={onSoloStem}
          />

          <div className="v-console-section">
            <p className="v-section-label">Export &amp; Source</p>
            <div className="v-export-grid">
              <button
                type="button"
                className="v-export-tile"
                onClick={() => {
                  onClose();
                  onOpenExport();
                }}
              >
                <span className="v-export-tile__title">9:16 Video &amp; WAV</span>
                <span className="v-export-tile__sub">Export &amp; share postcard</span>
              </button>
              <button
                type="button"
                className="v-export-tile"
                onClick={() => {
                  onClose();
                  onTriggerUpload();
                }}
              >
                <span className="v-export-tile__title">Choose a Photo</span>
                <span className="v-export-tile__sub">Replace current print</span>
              </button>
            </div>
            <button
              type="button"
              className="v-btn v-btn--full"
              onClick={() => {
                onClose();
                onTriggerCamera();
              }}
            >
              Take a Photo with Camera
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
