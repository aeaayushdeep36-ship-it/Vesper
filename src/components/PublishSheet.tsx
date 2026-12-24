import { useEffect, useRef, useState } from 'react';
import type { FormEvent, JSX } from 'react';
import { formatKeySignature } from '../audio/scales';
import { renderRecipeToWav } from '../audio/wavExport';
import type { AcousticRecipe, PublishPostcardResponse } from '../types/postcard';
import { renderStoryCardPng, triggerBlobDownload } from '../utils/storyCardExport';
import {
  isVideoExportSupported,
  recordAudiovisualClip,
  VIDEO_EXPORT_DURATION_SEC,
} from '../utils/videoExport';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  CheckHairlineIcon,
  CloseHairlineIcon,
  CopyHairlineIcon,
  DownloadHairlineIcon,
  FilmClipIcon,
  ShareHairlineIcon,
} from './Icons';

const MAX_CAPTION_LENGTH = 60;
const MAX_CLOUD_IMAGE_BYTES = 150 * 1024;

export interface StudioPhotoState {
  dataUrl: string;
  recipe: AcousticRecipe;
  caption: string;
  publishedId: string | null;
  sourceBadge: string;
  byteSize: number;
  width: number;
  height: number;
  exceedsCloudLimit?: boolean;
}

export interface PublishSheetProps {
  open: boolean;
  photo: StudioPhotoState;
  onClose: () => void;
  onCaptionChange: (caption: string) => void;
  onPublished: (postcardId: string, caption: string) => void;
  onNotify?: (message: string) => void;
}

export function PublishSheet({
  open,
  photo,
  onClose,
  onCaptionChange,
  onPublished,
  onNotify,
}: PublishSheetProps): JSX.Element | null {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoAbortRef = useRef<AbortController | null>(null);

  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const [isExportingWav, setIsExportingWav] = useState<boolean>(false);
  const [isExportingVideo, setIsExportingVideo] = useState<boolean>(false);
  const [videoProgress, setVideoProgress] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const shareUrl = photo.publishedId
    ? `${window.location.origin}/p/${photo.publishedId}`
    : null;
  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const canExportVideo = isVideoExportSupported();

  const handleRequestClose = (): void => {
    videoAbortRef.current?.abort();
    onClose();
  };

  useFocusTrap(sheetRef, open, handleRequestClose);

  useEffect(() => {
    if (!open) {
      return;
    }
    setError(null);
    setCopied(false);
    const focusTimer = window.setTimeout(() => {
      if (!photo.publishedId) {
        inputRef.current?.focus();
      }
    }, 60);

    return () => {
      window.clearTimeout(focusTimer);
      videoAbortRef.current?.abort();
    };
  }, [open, photo.publishedId]);

  if (!open) {
    return null;
  }

  const keySig = formatKeySignature(photo.recipe.rootMidi, photo.recipe.mode);
  const fileBase = photo.publishedId ? `vesper-${photo.publishedId}` : 'vesper-sonic-postcard';

  const handlePublish = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isPublishing) return;
    if (photo.exceedsCloudLimit || photo.byteSize > MAX_CLOUD_IMAGE_BYTES) {
      const kb = Math.round(photo.byteSize / 1024);
      setError(
        `Compressed to ${kb} KB (cloud link limit is 150 KB). Local WAV, PNG, and video exports still work.`
      );
      return;
    }
    setIsPublishing(true);
    setError(null);

    try {
      const response = await fetch('/api/postcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caption: photo.caption.trim().slice(0, MAX_CAPTION_LENGTH),
          imageDataUrl: photo.dataUrl,
          recipe: photo.recipe,
        }),
      });

      if (!response.ok) {
        let errCode = '';
        let retryAfterSec = 0;
        try {
          const parsed = (await response.json()) as {
            error?: unknown;
            retryAfterSec?: unknown;
          };
          if (typeof parsed.error === 'string') {
            errCode = parsed.error;
          }
          if (
            typeof parsed.retryAfterSec === 'number' &&
            Number.isFinite(parsed.retryAfterSec)
          ) {
            retryAfterSec = Math.max(1, Math.ceil(parsed.retryAfterSec));
          }
        } catch {
          // Ignore JSON parse errors
        }
        if (response.status === 429) {
          const waitMsg =
            retryAfterSec > 0
              ? ` Please wait ${retryAfterSec}s.`
              : ' Please wait a moment.';
          throw new Error(`Too many postcards published right now.${waitMsg}`);
        }
        if (response.status === 413) {
          if (errCode === 'image_too_large') {
            throw new Error(
              'Compressed image exceeded the 150 KB storage limit. Local exports still work.'
            );
          }
          throw new Error(
            'Postcard payload exceeded the 320 KB server limit (image + metadata).'
          );
        }
        throw new Error(
          errCode
            ? `Could not publish (${errCode}).`
            : 'Could not publish this postcard.'
        );
      }

      const data = (await response.json()) as PublishPostcardResponse;
      onPublished(data.id, data.postcard.caption);
      onNotify?.('Sonic postcard link published.');
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Network error while publishing.'
      );
    } finally {
      setIsPublishing(false);
    }
  };

  const handleCopyLink = async (): Promise<void> => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onNotify?.('Postcard link copied.');
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setError('Could not copy automatically. Select and copy the URL below.');
    }
  };

  const handleNativeShare = async (): Promise<void> => {
    if (!shareUrl || !canNativeShare) return;
    try {
      await navigator.share({
        title: 'Vesper Sonic Postcard',
        text: photo.caption || 'Listen to this photograph on Vesper.',
        url: shareUrl,
      });
    } catch {
      // User cancelled share sheet
    }
  };

  const handleExportVideo = async (): Promise<void> => {
    if (isExportingVideo) {
      videoAbortRef.current?.abort();
      return;
    }
    const controller = new AbortController();
    videoAbortRef.current = controller;
    setIsExportingVideo(true);
    setVideoProgress(0);
    setError(null);

    try {
      const result = await recordAudiovisualClip({
        imageSrc: photo.dataUrl,
        recipe: photo.recipe,
        caption: photo.caption,
        shareUrl: shareUrl ?? window.location.origin,
        durationSec: VIDEO_EXPORT_DURATION_SEC,
        signal: controller.signal,
        onProgress: (p) => setVideoProgress(p),
      });
      triggerBlobDownload(result.blob, `${fileBase}.${result.extension}`);
      onNotify?.(`Saved ${VIDEO_EXPORT_DURATION_SEC}s audiovisual clip (.${result.extension}).`);
    } catch (err) {
      if (!(err instanceof Error && err.message.includes('cancelled'))) {
        setError(
          err instanceof Error && err.message
            ? err.message
            : 'Could not record video clip. Try WAV + Story Card PNG below.'
        );
      }
    } finally {
      videoAbortRef.current = null;
      setIsExportingVideo(false);
      setVideoProgress(0);
    }
  };

  const handleExportWav = async (): Promise<void> => {
    if (isExportingWav) return;
    setIsExportingWav(true);
    setError(null);
    try {
      const wavBlob = await renderRecipeToWav(photo.recipe, 10);
      triggerBlobDownload(wavBlob, `${fileBase}.wav`);
      onNotify?.('Saved 10s stereo WAV audio.');
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not render WAV audio.'
      );
    } finally {
      setIsExportingWav(false);
    }
  };

  const handleDownloadCard = async (): Promise<void> => {
    if (isExportingPng) return;
    setIsExportingPng(true);
    setError(null);
    try {
      const pngBlob = await renderStoryCardPng({
        imageSrc: photo.dataUrl,
        recipe: photo.recipe,
        caption: photo.caption,
        shareUrl: shareUrl ?? window.location.origin,
      });
      triggerBlobDownload(pngBlob, `${fileBase}.png`);
      onNotify?.('Saved 9:16 spectral story card.');
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not render story card PNG.'
      );
    } finally {
      setIsExportingPng(false);
    }
  };

  const videoPct = Math.round(videoProgress * 100);

  return (
    <div
      className="vesper-sheet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isExportingVideo) {
          onClose();
        }
      }}
    >
      <div
        ref={sheetRef}
        className="vesper-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vesper-sheet-title"
        tabIndex={-1}
      >
        <div className="vesper-sheet__handle" aria-hidden="true" />

        <div className="vesper-sheet__header">
          <div>
            <p className="vesper-sheet__eyebrow">
              {`${keySig} · ${Math.round(photo.recipe.filterCutoffHz)} HZ · ${photo.recipe.bpm ?? 68} BPM`}
            </p>
            <h2 id="vesper-sheet-title" className="vesper-sheet__title">
              {shareUrl ? 'Export & share.' : 'Export or publish.'}
            </h2>
          </div>
          <button
            type="button"
            className="vesper-sheet__close"
            onClick={() => {
              videoAbortRef.current?.abort();
              onClose();
            }}
            aria-label="Close export sheet"
          >
            <CloseHairlineIcon />
          </button>
        </div>

        <div className="vesper-sheet__swatches" aria-hidden="true">
          {photo.recipe.swatches.map((swatch) => (
            <span
              key={swatch.role}
              className="vesper-sheet__swatch"
              style={{ backgroundColor: swatch.hex }}
            />
          ))}
        </div>

        <div className="vesper-sheet__exports">
          <button
            type="button"
            className="vesper-pill-btn vesper-pill-btn--primary vesper-btn-full"
            onClick={() => void handleExportVideo()}
            disabled={!canExportVideo}
          >
            <FilmClipIcon />
            <span>
              {!canExportVideo
                ? 'Video Export Unavailable in Browser'
                : isExportingVideo
                  ? `Recording 9:16 Video… ${videoPct}% (Tap to Cancel)`
                  : `Export 9:16 Video (${VIDEO_EXPORT_DURATION_SEC}s with Audio)`}
            </span>
          </button>

          {isExportingVideo ? (
            <div className="vesper-progress" role="progressbar" aria-valuenow={videoPct} aria-valuemin={0} aria-valuemax={100}>
              <div className="vesper-progress__fill" style={{ width: `${videoPct}%` }} />
            </div>
          ) : null}

          <div className="vesper-sheet__action-row">
            <button
              type="button"
              className="vesper-pill-btn"
              onClick={() => void handleExportWav()}
              disabled={isExportingWav}
            >
              <DownloadHairlineIcon />
              <span>{isExportingWav ? 'Rendering WAV…' : 'Stereo WAV (10s)'}</span>
            </button>

            <button
              type="button"
              className="vesper-pill-btn"
              onClick={() => void handleDownloadCard()}
              disabled={isExportingPng}
            >
              <DownloadHairlineIcon />
              <span>{isExportingPng ? 'Rendering PNG…' : 'Story Card PNG'}</span>
            </button>
          </div>
        </div>

        <div className="vesper-sheet__divider" aria-hidden="true" />

        {shareUrl ? (
          <div className="vesper-sheet__published">
            <div className="vesper-sheet__url-box">
              <a
                className="vesper-sheet__url"
                href={shareUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {shareUrl.replace(/^https?:\/\//i, '')}
              </a>
            </div>

            <div className="vesper-sheet__action-row">
              <button
                type="button"
                className="vesper-pill-btn vesper-pill-btn--primary"
                onClick={() => void handleCopyLink()}
              >
                {copied ? <CheckHairlineIcon /> : <CopyHairlineIcon />}
                <span>{copied ? 'Copied' : 'Copy Postcard Link'}</span>
              </button>

              {canNativeShare ? (
                <button
                  type="button"
                  className="vesper-pill-btn"
                  onClick={() => void handleNativeShare()}
                >
                  <ShareHairlineIcon />
                  <span>Share</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <form className="vesper-sheet__form" onSubmit={(e) => void handlePublish(e)}>
            <label className="vesper-sheet__label" htmlFor="vesper-caption-input">
              <span>Postcard Caption (optional)</span>
              <span className="vesper-sheet__counter">
                {`${photo.caption.length} / ${MAX_CAPTION_LENGTH}`}
              </span>
            </label>
            <input
              ref={inputRef}
              id="vesper-caption-input"
              className="vesper-sheet__input"
              type="text"
              maxLength={MAX_CAPTION_LENGTH}
              value={photo.caption}
              onChange={(e) => onCaptionChange(e.target.value.slice(0, MAX_CAPTION_LENGTH))}
              placeholder="Marine Drive, 7:14 PM"
              autoComplete="off"
            />

            <p className="vesper-sheet__privacy">
              EXIF location data is stripped in your browser before publishing. Reachable only via this link.
            </p>

            <button
              type="submit"
              className="vesper-pill-btn vesper-btn-full"
              disabled={isPublishing}
            >
              {isPublishing ? 'Publishing Postcard Link…' : 'Publish Shareable Postcard Link'}
            </button>
          </form>
        )}

        {error ? (
          <p className="vesper-sheet__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
