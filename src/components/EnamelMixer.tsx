import type { JSX, KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { AcousticLens, StemRole } from '../types/postcard';
import { ENAMEL_PIGMENTS } from '../utils/monographVisuals';

const LENS_ITEMS: readonly { id: AcousticLens; label: string }[] = [
  { id: 'natural', label: 'Natural' },
  { id: 'nocturne', label: 'Nocturne' },
  { id: 'prism', label: 'Prism' },
];

const STEM_ORDER: readonly StemRole[] = ['sub', 'chord', 'air', 'shimmer'];

export interface EnamelMixerProps {
  lens: AcousticLens;
  stemLevels: Record<StemRole, number>;
  mutedStems: Record<StemRole, boolean>;
  soloRole: StemRole | null;
  onLensChange: (lens: AcousticLens) => void;
  onStemLevelChange: (role: StemRole, levelPct: number) => void;
  onToggleMute: (role: StemRole) => void;
  onSoloStem: (role: StemRole | null) => void;
}

function HorizontalEnamelFader({
  role,
  levelPct,
  isMuted,
  isSoloed,
  onChange,
  onToggleMute,
  onSoloStem,
}: {
  role: StemRole;
  levelPct: number;
  isMuted: boolean;
  isSoloed: boolean;
  onChange: (pct: number) => void;
  onToggleMute: () => void;
  onSoloStem: () => void;
}): JSX.Element {
  const pigment = ENAMEL_PIGMENTS[role];

  const updateFromClientX = (el: HTMLDivElement, clientX: number): void => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const raw = ((clientX - rect.left) / rect.width) * 100;
    const clamped = Math.round(Math.min(100, Math.max(0, raw)));
    onChange(clamped);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors
    }
    updateFromClientX(e.currentTarget, e.clientX);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    e.stopPropagation();
    updateFromClientX(e.currentTarget, e.clientX);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      onChange(Math.min(100, levelPct + step));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      onChange(Math.max(0, levelPct - step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(100);
    }
  };

  const displayPct = isMuted ? 0 : levelPct;

  return (
    <div className={`v-stem-row${isMuted ? ' is-muted' : ''}`}>
      <div className="v-stem-row__head">
        <span className="v-stem-row__id">
          <span
            className="v-stem-row__dot"
            style={{ backgroundColor: pigment.hex }}
            aria-hidden="true"
          />
          <span className="v-stem-row__name">{pigment.label}</span>
        </span>
        <span className="v-stem-row__pct">{`${displayPct}%`}</span>
      </div>

      <div className="v-stem-row__controls">
        <div
          className="v-enamel-hit"
          role="slider"
          tabIndex={0}
          aria-label={`${pigment.label} stem level`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={displayPct}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onKeyDown={handleKeyDown}
        >
          <div className="v-enamel-track">
            <div
              className="v-enamel-fill"
              style={{
                width: `${levelPct}%`,
                backgroundColor: pigment.hex,
              }}
            />
          </div>
          <span
            className="v-enamel-needle"
            style={{ left: `${levelPct}%` }}
            aria-hidden="true"
          />
        </div>

        <div className="v-stem-ms">
          <button
            type="button"
            className={`v-ms-btn${isMuted ? ' is-active' : ''}`}
            onClick={onToggleMute}
            aria-pressed={isMuted}
            aria-label={isMuted ? `Unmute ${pigment.label}` : `Mute ${pigment.label}`}
          >
            <span className="v-ms-btn__cap">M</span>
          </button>
          <button
            type="button"
            className={`v-ms-btn${isSoloed ? ' is-active' : ''}`}
            onClick={onSoloStem}
            aria-pressed={isSoloed}
            aria-label={isSoloed ? `Unsolo ${pigment.label}` : `Solo ${pigment.label}`}
          >
            <span className="v-ms-btn__cap">S</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function EnamelMixer({
  lens,
  stemLevels,
  mutedStems,
  soloRole,
  onLensChange,
  onStemLevelChange,
  onToggleMute,
  onSoloStem,
}: EnamelMixerProps): JSX.Element {
  return (
    <>
      <div className="v-console-section">
        <p className="v-section-label">Acoustic Lens</p>
        <div className="v-lens-switch" role="radiogroup" aria-label="Acoustic lens">
          {LENS_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={lens === item.id}
              className={`v-lens-seg${lens === item.id ? ' is-active' : ''}`}
              onClick={() => onLensChange(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="v-console-section">
        <p className="v-section-label">Four-Stem Enamel Mixer</p>
        <div className="v-stem-list">
          {STEM_ORDER.map((role) => (
            <HorizontalEnamelFader
              key={role}
              role={role}
              levelPct={stemLevels[role]}
              isMuted={mutedStems[role]}
              isSoloed={soloRole === role}
              onChange={(pct) => onStemLevelChange(role, pct)}
              onToggleMute={() => onToggleMute(role)}
              onSoloStem={() => onSoloStem(soloRole === role ? null : role)}
            />
          ))}
        </div>
      </div>
    </>
  );
}
