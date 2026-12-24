import { useCallback, useEffect, useState } from 'react';
import type { JSX } from 'react';
import { analyzeImageUrlFull } from '../audio/imageAnalyzer';
import { formatKeySignature } from '../audio/scales';
import { soundEngine } from '../audio/soundEngine';
import { renderRecipeToWav } from '../audio/wavExport';
import type { ImageAnalysisResult, PostcardRecord, StemRole } from '../types/postcard';
import { renderStoryCardPng, triggerBlobDownload } from '../utils/storyCardExport';
import {
  isVideoExportSupported,
  recordAudiovisualClip,
  VIDEO_EXPORT_DURATION_SEC,
} from '../utils/videoExport';
import {
  DownloadHairlineIcon,
  FilmClipIcon,
  PauseBarsIcon,
  PlayTriangleIcon,
} from './Icons';
import { IosSilentHint } from './IosSilentHint';
import { OpticalStage } from './OpticalStage';
import { StemDock } from './StemDock';

export interface PostcardViewProps {
  postcardId: string;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'not_found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; record: PostcardRecord };

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function PostcardView({ postcardId }: PostcardViewProps): JSX.Element {
  const [loadState, setLoadState] = useState<LoadState>({ status: 'loading' });
  const [analysis, setAnalysis] = useState<ImageAnalysisResult | null>(null);
  const [isAudioUnlocked, setIsAudioUnlocked] = useState<boolean>(false);
  const [isAudioUnlocking, setIsAudioUnlocking] = useState<boolean>(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState<boolean>(false);
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const [isExportingWav, setIsExportingWav] = useState<boolean>(false);
  const [isExportingVideo, setIsExportingVideo] = useState<boolean>(false);
  const [videoProgress, setVideoProgress] = useState<number>(0);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [mutedStems, setMutedStems] = useState<Record<StemRole, boolean>>(() =>
    soundEngine.getMutedStems()
  );
  const [soloRole, setSoloRole] = useState<StemRole | null>(null);
  const [prefersReducedMotion] = useState<boolean>(readReducedMotion);

  useEffect(() => {
    const prev = document.documentElement.getAttribute('data-view');
    document.documentElement.setAttribute('data-view', 'postcard');
    return () => {
      if (prev) {
        document.documentElement.setAttribute('data-view', prev);
      } else {
        document.documentElement.removeAttribute('data-view');
      }
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoadState({ status: 'loading' });
    setAnalysis(null);

    fetch(`/api/postcards/${encodeURIComponent(postcardId)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 404) {
          setLoadState({ status: 'not_found' });
          return;
        }
        if (!response.ok) {
          setLoadState({
            status: 'error',
            message: 'Could not load this sonic postcard right now.',
          });
          return;
        }
        const record = (await response.json()) as PostcardRecord;
        setLoadState({ status: 'ready', record });
        const accentHex = record.recipe.swatches[3].hex;
        document.documentElement.style.setProperty('--accent-photo', accentHex);

        // Reconstruct live 96x96 touch grid & 24 slices from the postcard's own image
        try {
          const full = await analyzeImageUrlFull(record.imageDataUrl);
          if (!controller.signal.aborted) {
            setAnalysis({
              ...full,
              recipe: {
                ...record.recipe,
                slices: record.recipe.slices ?? full.slices,
                bpm: record.recipe.bpm ?? full.bpm,
              },
            });
          }
        } catch {
          // Graceful fallback if local analysis fails
        }
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setLoadState({
          status: 'error',
          message: 'Network error while retrieving postcard.',
        });
      });

    return () => {
      controller.abort();
    };
  }, [postcardId]);

  const handleListen = useCallback(async (): Promise<void> => {
    if (loadState.status !== 'ready' || isAudioUnlocking) {
      return;
    }

    const activeRecipe = analysis?.recipe ?? loadState.record.recipe;

    if (soundEngine.isInitialized()) {
      soundEngine.applyRecipe(activeRecipe);
      if (soundEngine.isPlaying()) {
        await soundEngine.pause();
      } else {
        await soundEngine.resume();
      }
      setIsAudioUnlocked(true);
      setIsAudioPlaying(soundEngine.isPlaying());
      return;
    }

    setIsAudioUnlocking(true);
    setAudioError(null);
    try {
      await soundEngine.init(activeRecipe);
      setIsAudioUnlocked(soundEngine.isInitialized());
      setIsAudioPlaying(soundEngine.isPlaying());
      setMutedStems(soundEngine.getMutedStems());
    } catch (err) {
      setAudioError(
        err instanceof Error && err.message
          ? err.message
          : 'Audio could not be started on this device.'
      );
    } finally {
      setIsAudioUnlocking(false);
    }
  }, [analysis, isAudioUnlocking, loadState]);

  const ensureUnlocked = useCallback(async (): Promise<void> => {
    if (loadState.status === 'ready' && !soundEngine.isInitialized()) {
      await handleListen();
    } else if (loadState.status === 'ready' && !soundEngine.isPlaying()) {
      await soundEngine.resume();
      setIsAudioPlaying(soundEngine.isPlaying());
    }
  }, [handleListen, loadState.status]);

  const handleToggleMute = useCallback(
    (role: StemRole): void => {
      const nextMuted = !soundEngine.getMutedStems()[role];
      soundEngine.setStemMuted(role, nextMuted);
      setSoloRole((prevSolo) => {
        if (
          prevSolo !== null &&
          ((role === prevSolo && nextMuted) || (role !== prevSolo && !nextMuted))
        ) {
          return null;
        }
        return prevSolo;
      });
      setMutedStems(soundEngine.getMutedStems());
      if (!soundEngine.isInitialized()) {
        void ensureUnlocked();
      }
    },
    [ensureUnlocked]
  );

  const handleSoloStem = useCallback(
    (role: StemRole | null): void => {
      soundEngine.soloStem(role);
      setSoloRole(role);
      setMutedStems(soundEngine.getMutedStems());
      if (!soundEngine.isInitialized()) {
        void ensureUnlocked();
      }
    },
    [ensureUnlocked]
  );

  const getWaveformData = useCallback(
    (target: Uint8Array<ArrayBuffer>): boolean => soundEngine.getWaveformData(target),
    []
  );

  const handleSaveCard = useCallback(async (): Promise<void> => {
    if (loadState.status !== 'ready' || isExportingPng) return;
    setIsExportingPng(true);
    try {
      const pngBlob = await renderStoryCardPng({
        imageSrc: loadState.record.imageDataUrl,
        recipe: analysis?.recipe ?? loadState.record.recipe,
        caption: loadState.record.caption,
        shareUrl: `${window.location.origin}/p/${loadState.record.id}`,
      });
      triggerBlobDownload(pngBlob, `vesper-${loadState.record.id}.png`);
    } finally {
      setIsExportingPng(false);
    }
  }, [analysis, isExportingPng, loadState]);

  const handleExportWav = useCallback(async (): Promise<void> => {
    if (loadState.status !== 'ready' || isExportingWav) return;
    setIsExportingWav(true);
    try {
      const wavBlob = await renderRecipeToWav(
        analysis?.recipe ?? loadState.record.recipe,
        10
      );
      triggerBlobDownload(wavBlob, `vesper-${loadState.record.id}.wav`);
    } finally {
      setIsExportingWav(false);
    }
  }, [analysis, isExportingWav, loadState]);

  const handleExportVideo = useCallback(async (): Promise<void> => {
    if (loadState.status !== 'ready' || isExportingVideo || !isVideoExportSupported()) return;
    setIsExportingVideo(true);
    setVideoProgress(0);
    setAudioError(null);
    try {
      const result = await recordAudiovisualClip({
        imageSrc: loadState.record.imageDataUrl,
        recipe: analysis?.recipe ?? loadState.record.recipe,
        caption: loadState.record.caption,
        shareUrl: `${window.location.origin}/p/${loadState.record.id}`,
        durationSec: VIDEO_EXPORT_DURATION_SEC,
        onProgress: (p) => setVideoProgress(p),
      });
      triggerBlobDownload(result.blob, `vesper-${loadState.record.id}.${result.extension}`);
    } catch (err) {
      setAudioError(
        err instanceof Error ? err.message : 'Could not export video on this device.'
      );
    } finally {
      setIsExportingVideo(false);
      setVideoProgress(0);
    }
  }, [analysis, isExportingVideo, loadState]);

  if (loadState.status === 'loading') {
    return (
      <main className="vesper-shell">
        <section className="vesper-shell__content" aria-label="Loading postcard">
          <p className="vesper-shell__mono">{`POSTCARD · ${postcardId}`}</p>
          <h1 className="vesper-shell__title">Vesper</h1>
          <p className="vesper-shell__whisper">Developing sonic postcard…</p>
        </section>
      </main>
    );
  }

  if (loadState.status === 'not_found' || loadState.status === 'error') {
    return (
      <main className="vesper-shell">
        <div className="vesper-shell__glow" aria-hidden="true" />
        <section className="vesper-shell__content" aria-label="Postcard unavailable">
          <p className="vesper-shell__mono">
            {loadState.status === 'not_found' ? '404 · NOT FOUND' : 'UNAVAILABLE'}
          </p>
          <h1 className="vesper-shell__title">Quiet here.</h1>
          <p className="vesper-shell__whisper">
            {loadState.status === 'not_found'
              ? 'This sonic postcard may have expired or drifted away.'
              : loadState.message}
          </p>
          <a href="/" className="vesper-pill-btn vesper-pill-btn--primary">
            Develop Your Own Photo →
          </a>
        </section>
      </main>
    );
  }

  const { record } = loadState;
  const activeRecipe = analysis?.recipe ?? record.recipe;
  const keySig = formatKeySignature(activeRecipe.rootMidi, activeRecipe.mode);
  const accentHex = activeRecipe.swatches[3].hex;
  const listenLabel = isAudioUnlocking
    ? 'Opening…'
    : isAudioUnlocked
      ? isAudioPlaying
        ? 'Pause Sound'
        : 'Resume Sound'
      : 'Tap to Hear Postcard';

  return (
    <div className="vesper-app vesper-app--postcard">
      <div className="vesper-film-grain" aria-hidden="true" />

      <header className="vesper-topbar">
        <a href="/" className="vesper-topbar__brand" aria-label="Vesper home">
          <span
            className={`vesper-topbar__dot${isAudioPlaying ? ' is-playing' : ''}`}
            aria-hidden="true"
          />
          <span>VESPER</span>
        </a>

        <div className="vesper-topbar__status">{`POSTCARD · ${keySig}`}</div>

        <div className="vesper-topbar__actions">
          <a href="/" className="vesper-pill-btn vesper-pill-btn--primary">
            Develop Yours →
          </a>
        </div>
      </header>

      <main className="vesper-darkroom">
        <div className="vesper-darkroom__stage-col">
          <OpticalStage
            imageSrc={record.imageDataUrl}
            analysis={analysis}
            isPlaying={isAudioPlaying}
            isAnalyzing={false}
            accentHex={accentHex}
            caption={record.caption}
            sourceBadge="SONIC POSTCARD"
            prefersReducedMotion={prefersReducedMotion}
            onUnlockAudioIfNeeded={ensureUnlocked}
          />
        </div>

        <div className="vesper-darkroom__panel-col">
          <p className="vesper-panel__kicker">
            {`${keySig} · ${Math.round(activeRecipe.filterCutoffHz)} HZ · ${activeRecipe.bpm ?? 68} BPM`}
          </p>
          <h1 className="vesper-panel__title">
            {record.caption || 'Untitled light.'}
          </h1>
          <p className="vesper-panel__lead">
            Synthesized live from this photograph&apos;s pixels. Touch or drag across the frame to probe its color and light.
          </p>

          <div className="vesper-panel__actions">
            <button
              type="button"
              className="vesper-pill-btn vesper-pill-btn--primary vesper-btn-lg"
              onClick={() => void handleListen()}
              disabled={isAudioUnlocking}
              aria-pressed={isAudioPlaying}
            >
              {isAudioPlaying ? (
                <PauseBarsIcon width={14} height={14} />
              ) : (
                <PlayTriangleIcon width={14} height={14} />
              )}
              <span>{listenLabel}</span>
            </button>

            {isVideoExportSupported() ? (
              <button
                type="button"
                className="vesper-pill-btn"
                onClick={() => void handleExportVideo()}
                disabled={isExportingVideo}
              >
                <FilmClipIcon />
                <span>
                  {isExportingVideo
                    ? `Recording ${Math.round(videoProgress * 100)}%…`
                    : 'Save 9:16 Video'}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              className="vesper-pill-btn"
              onClick={() => void handleExportWav()}
              disabled={isExportingWav}
            >
              <DownloadHairlineIcon />
              <span>{isExportingWav ? 'Rendering WAV…' : 'WAV Audio'}</span>
            </button>

            <button
              type="button"
              className="vesper-pill-btn"
              onClick={() => void handleSaveCard()}
              disabled={isExportingPng}
            >
              <DownloadHairlineIcon />
              <span>{isExportingPng ? 'Rendering PNG…' : 'Story Card'}</span>
            </button>
          </div>

          {audioError ? (
            <p className="vesper-panel__error" role="status">
              {audioError}
            </p>
          ) : null}
        </div>
      </main>

      <IosSilentHint visible={isAudioUnlocked && isAudioPlaying} />

      <StemDock
        isPlaying={isAudioPlaying}
        scaleLabel={keySig}
        accentHex={accentHex}
        prefersReducedMotion={prefersReducedMotion}
        swatches={activeRecipe.swatches}
        mutedStems={mutedStems}
        soloRole={soloRole}
        onTogglePlayPause={() => void handleListen()}
        onToggleMute={handleToggleMute}
        onSoloStem={handleSoloStem}
        getWaveformData={getWaveformData}
      />
    </div>
  );
}
