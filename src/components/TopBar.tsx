import type { JSX } from 'react';
import { CameraApertureIcon, UploadApertureIcon } from './Icons';

export interface TopBarProps {
  isAudioPlaying: boolean;
  hasPhoto: boolean;
  onResetOrTop: () => void;
  onOpenExport: () => void;
  onTriggerUpload: () => void;
  onTriggerCamera: () => void;
}

export function TopBar({
  isAudioPlaying,
  hasPhoto,
  onResetOrTop,
  onOpenExport,
  onTriggerUpload,
  onTriggerCamera,
}: TopBarProps): JSX.Element {
  return (
    <header className="v-topbar">
      <button
        type="button"
        className="v-topbar__brand"
        onClick={onResetOrTop}
        aria-label="Vesper home"
      >
        <span
          className={`v-topbar__dot${isAudioPlaying ? ' is-playing' : ''}`}
          aria-hidden="true"
        />
        <span>Vesper</span>
      </button>

      <div className="v-topbar__actions">
        {hasPhoto ? (
          <>
            <button
              type="button"
              className="v-btn v-btn--ghost"
              onClick={onTriggerCamera}
              aria-label="Take a new photograph"
            >
              <CameraApertureIcon width={16} height={16} />
              <span>Camera</span>
            </button>
            <button
              type="button"
              className="v-btn v-btn--ghost"
              onClick={onTriggerUpload}
              aria-label="Choose a new photograph"
            >
              <UploadApertureIcon width={16} height={16} />
              <span>Choose</span>
            </button>
            <button
              type="button"
              className="v-btn v-btn--primary"
              onClick={onOpenExport}
            >
              Export
            </button>
          </>
        ) : (
          <button
            type="button"
            className="v-btn v-btn--ghost"
            onClick={onTriggerUpload}
          >
            Choose a Photo
          </button>
        )}
      </div>
    </header>
  );
}
