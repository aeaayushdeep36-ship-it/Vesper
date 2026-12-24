import { useRef } from 'react';
import type { JSX } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';

export interface EntryMusicModalProps {
  open: boolean;
  onEnterWithMusic: () => void;
  onEnterQuietly: () => void;
}

export function EntryMusicModal({
  open,
  onEnterWithMusic,
  onEnterQuietly,
}: EntryMusicModalProps): JSX.Element | null {
  const cardRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(cardRef, open, onEnterQuietly);

  if (!open) {
    return null;
  }

  return (
    <div
      className="dk-entry-backdrop"
      role="presentation"
    >
      <div
        ref={cardRef}
        className="dk-entry-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dk-entry-title"
        aria-describedby="dk-entry-desc"
        tabIndex={-1}
      >
        <p className="dk-entry-eyebrow">
          <span className="dk-entry-dot" aria-hidden="true" />
          <span>VESPER · AMBIENT INSTRUMENT</span>
        </p>

        <h2 id="dk-entry-title" className="dk-entry-title">
          Enter with <em>music?</em>
        </h2>

        <p id="dk-entry-desc" className="dk-entry-desc">
          A soft darkroom score plays while you explore and pauses automatically when you open a photograph in the Studio.
        </p>

        <div className="dk-entry-actions">
          <button
            type="button"
            className="dk-entry-btn dk-entry-btn--primary"
            onClick={onEnterWithMusic}
          >
            Enter with music
          </button>
          <button
            type="button"
            className="dk-entry-btn dk-entry-btn--ghost"
            onClick={onEnterQuietly}
          >
            Enter quietly
          </button>
        </div>
      </div>
    </div>
  );
}
