import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, JSX } from 'react';
import { unlockSharedAudioContext } from './audio/audioContext';
import { analyzeImageFileFull } from './audio/imageAnalyzer';
import { previewSynth } from './audio/previewSynth';
import { formatKeySignature } from './audio/scales';
import { fuseOpticalAndMirage } from './audio/semanticFusion';
import { soundEngine } from './audio/soundEngine';
import { themeMusic } from './audio/themeMusic';
import { DarkroomStory } from './components/DarkroomStory';
import { DarkroomStudio } from './components/DarkroomStudio';
import { EntryMusicModal } from './components/EntryMusicModal';
import { IosSilentHint } from './components/IosSilentHint';
import { PostcardView } from './components/PostcardView';
import { PublishSheet } from './components/PublishSheet';
import type { StudioPhotoState } from './components/PublishSheet';
import { Toast } from './components/Toast';
import type {
  AcousticLens,
  ImageAnalysisResult,
  MirageStatus,
  StemRole,
} from './types/postcard';
import {
  compressImageFile,
  IMAGE_FILE_ACCEPT,
  isCandidateImageFile,
} from './utils/imageCompress';
import { deriveMixedRecipe } from './utils/recipeMix';
import { mirageClient } from './vision/mirageClient';
import { DEFAULT_DARKROOM_PALETTE } from './constants/acts';
import type { DarkroomPaletteRgb } from './constants/acts';
import { DarkroomPrismCanvas } from './webgl/DarkroomPrismCanvas';

const INITIAL_STEM_LEVELS: Record<StemRole, number> = {
  sub: 85,
  chord: 75,
  air: 65,
  shimmer: 55,
};

function extractPostcardIdFromPath(pathname: string): string | null {
  const match = /^\/p\/([A-Za-z0-9_-]{8,16})\/?$/.exec(pathname);
  return match?.[1] ?? null;
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function hexToRgb01(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [0.949, 0.706, 0.388];
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0.949,
    Number.isFinite(g) ? g : 0.706,
    Number.isFinite(b) ? b : 0.388,
  ];
}

function paletteFromAnalysis(analysis: ImageAnalysisResult): DarkroomPaletteRgb {
  const sw = analysis.recipe.swatches;
  const deep = hexToRgb01(sw[0]?.hex ?? '#231710');
  const mid = hexToRgb01(sw[1]?.hex ?? '#C97A2B');
  const warm = hexToRgb01(analysis.dominantAccentHex || sw[3]?.hex || '#F2B463');
  return {
    warm,
    mid,
    deep: [deep[0] * 0.65, deep[1] * 0.65, deep[2] * 0.65],
  };
}

export function App(): JSX.Element {
  const postcardId = extractPostcardIdFromPath(window.location.pathname);
  if (postcardId) {
    return <PostcardView postcardId={postcardId} />;
  }
  return <VesperDarkroomApp />;
}

function loadImageElementFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode photograph for Mirage'));
    img.src = dataUrl;
  });
}

function VesperDarkroomApp(): JSX.Element {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef<number>(0);
  const photoTokenRef = useRef<number>(0);
  const manualStemsRef = useRef<Set<StemRole>>(new Set());
  const lensRef = useRef<AcousticLens>('natural');

  const scrollProgressRef = useRef<number>(0);
  const waveformBufRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(256)));
  const pointerRef = useRef<{ x: number; y: number; down: number }>({
    x: 0.5,
    y: 0.5,
    down: 0,
  });

  const [view, setView] = useState<'story' | 'studio'>('story');
  const [entryPromptOpen, setEntryPromptOpen] = useState<boolean>(true);
  const [photo, setPhoto] = useState<StudioPhotoState | null>(null);
  const [analysis, setAnalysis] = useState<ImageAnalysisResult | null>(null);
  const [palette, setPalette] = useState<DarkroomPaletteRgb>(DEFAULT_DARKROOM_PALETTE);
  const [revealStartMs, setRevealStartMs] = useState<number | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [isDragActive, setIsDragActive] = useState<boolean>(false);
  const [isPublishOpen, setIsPublishOpen] = useState<boolean>(false);
  const [lens, setLens] = useState<AcousticLens>('natural');
  const [isAudioUnlocked, setIsAudioUnlocked] = useState<boolean>(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState<boolean>(false);
  const [stemLevels, setStemLevels] =
    useState<Record<StemRole, number>>(INITIAL_STEM_LEVELS);
  const [mutedStems, setMutedStems] = useState<Record<StemRole, boolean>>(() =>
    soundEngine.getMutedStems()
  );
  const [soloRole, setSoloRole] = useState<StemRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [mirageStatus, setMirageStatus] = useState<MirageStatus>(() =>
    mirageClient.getStatus()
  );
  const [prefersReducedMotion] = useState<boolean>(readReducedMotion);

  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => mirageClient.subscribeStatus(setMirageStatus), []);
  useEffect(() => {
    lensRef.current = lens;
  }, [lens]);

  // FCP-safe idle warm-up for Cactus Mirage WASM
  useEffect(() => {
    let idleId: number | null = null;
    const timer = window.setTimeout(() => {
      const ric = (
        window as unknown as {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        }
      ).requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(() => mirageClient.warmUp(), { timeout: 2500 });
      } else {
        mirageClient.warmUp();
      }
    }, 1400);
    return () => {
      window.clearTimeout(timer);
      const cic = (
        window as unknown as { cancelIdleCallback?: (id: number) => void }
      ).cancelIdleCallback;
      if (idleId !== null && typeof cic === 'function') {
        cic(idleId);
      }
    };
  }, []);

  const showToast = useCallback((message: string): void => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(message);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMessage((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  // Lock document scroll strictly when inside the 100dvh Studio Shell
  useEffect(() => {
    const isStudio = view === 'studio' && photo !== null && analysis !== null;
    document.documentElement.setAttribute('data-view', isStudio ? 'studio' : 'story');
    if (isStudio) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [analysis, photo, view]);

  const getStemRmsForShader = useCallback((): readonly [number, number, number, number] => {
    if (view === 'story' || !soundEngine.isInitialized()) {
      return previewSynth.getRmsLevels();
    }
    if (!isAudioPlaying) {
      return [0.05, 0.05, 0.04, 0.04];
    }
    const wave = waveformBufRef.current;
    let energy = 0.25;
    if (soundEngine.getWaveformData(wave)) {
      let sum = 0;
      for (let i = 0; i < wave.length; i += 4) {
        const v = ((wave[i] ?? 128) - 128) / 128;
        sum += v * v;
      }
      energy = Math.min(1, Math.sqrt(sum / (wave.length / 4)) * 3.0);
    }
    return [
      mutedStems.sub ? 0 : (stemLevels.sub / 100) * energy,
      mutedStems.chord ? 0 : (stemLevels.chord / 100) * energy,
      mutedStems.air ? 0 : (stemLevels.air / 100) * energy,
      mutedStems.shimmer ? 0 : (stemLevels.shimmer / 100) * energy,
    ];
  }, [isAudioPlaying, mutedStems, stemLevels, view]);

  const startOrUpdateAudio = useCallback(
    async (nextAnalysis: ImageAnalysisResult, activeLens: AcousticLens): Promise<void> => {
      themeMusic.suspendForStudio();
      previewSynth.stopAll();
      const recipeWithLens = { ...nextAnalysis.recipe, lens: activeLens };
      try {
        if (!soundEngine.isInitialized()) {
          await soundEngine.init(recipeWithLens);
        } else {
          soundEngine.applyRecipe(recipeWithLens);
          if (!soundEngine.isPlaying()) {
            await soundEngine.resume();
          }
        }
        soundEngine.setLens(activeLens);
        soundEngine.setPlayheadPhase(0);
        setIsAudioUnlocked(soundEngine.isInitialized());
        setIsAudioPlaying(soundEngine.isPlaying());
        setMutedStems(soundEngine.getMutedStems());
      } catch (err) {
        setError(
          err instanceof Error && err.message
            ? err.message
            : 'Audio engine could not start. Tap Play to listen.'
        );
      }
    },
    []
  );

  const developFile = useCallback(
    async (file: File, sourceBadge = 'Photograph'): Promise<void> => {
      // Unlock shared AudioContext synchronously inside user gesture BEFORE any await
      unlockSharedAudioContext();
      setEntryPromptOpen(false);
      themeMusic.suspendForStudio();
      previewSynth.stopAll();
      setIsAnalyzing(true);
      setError(null);
      const token = ++photoTokenRef.current;
      manualStemsRef.current.clear();
      try {
        // Compress/decode once first so HEIC never double-decodes
        const compressed = await compressImageFile(file);
        if (photoTokenRef.current !== token) return;
        const fullAnalysis = await analyzeImageFileFull(compressed.blob);
        if (photoTokenRef.current !== token) return;

        const activeLens = lensRef.current;
        const recipeWithLens = { ...fullAnalysis.recipe, lens: activeLens };
        const nextAnalysis: ImageAnalysisResult = {
          ...fullAnalysis,
          recipe: recipeWithLens,
        };

        const derivedLevels: Record<StemRole, number> = {
          sub: Math.round((recipeWithLens.swatches[0]?.gain ?? 0.85) * 100),
          chord: Math.round((recipeWithLens.swatches[1]?.gain ?? 0.75) * 100),
          air: Math.round((recipeWithLens.swatches[2]?.gain ?? 0.65) * 100),
          shimmer: Math.round((recipeWithLens.swatches[3]?.gain ?? 0.55) * 100),
        };

        setStemLevels(derivedLevels);
        setAnalysis(nextAnalysis);
        setPalette(paletteFromAnalysis(nextAnalysis));
        setRevealStartMs(performance.now());
        setPhoto({
          dataUrl: compressed.dataUrl,
          recipe: recipeWithLens,
          caption: '',
          publishedId: null,
          sourceBadge,
          byteSize: compressed.byteSize,
          width: compressed.width,
          height: compressed.height,
          exceedsCloudLimit: compressed.exceedsCloudLimit,
        });
        setView('studio');

        await startOrUpdateAudio(nextAnalysis, activeLens);
        showToast(
          `${formatKeySignature(recipeWithLens.rootMidi, recipeWithLens.mode)} · ${nextAnalysis.bpm} BPM`
        );

        // Dual-Plane Fusion: run Cactus Mirage WASM in parallel alongside optical math
        void (async () => {
          try {
            const imgEl = await loadImageElementFromDataUrl(compressed.dataUrl);
            const record = await mirageClient.analyzeImageSource(imgEl);
            if (!record || photoTokenRef.current !== token) return;

            const currentLens = lensRef.current;
            const fusedBase = fuseOpticalAndMirage(nextAnalysis, record);
            const fusedRecipe = { ...fusedBase.recipe, lens: currentLens };
            const fusedAnalysis: ImageAnalysisResult = {
              ...fusedBase,
              recipe: fusedRecipe,
            };

            soundEngine.applyFusedRecipe(fusedRecipe, manualStemsRef.current);
            setAnalysis(fusedAnalysis);
            setPhoto((prev) =>
              prev ? { ...prev, recipe: fusedRecipe } : prev
            );
            setStemLevels((prev) => ({
              sub: manualStemsRef.current.has('sub')
                ? prev.sub
                : Math.round((fusedRecipe.swatches[0]?.gain ?? 0.85) * 100),
              chord: manualStemsRef.current.has('chord')
                ? prev.chord
                : Math.round((fusedRecipe.swatches[1]?.gain ?? 0.75) * 100),
              air: manualStemsRef.current.has('air')
                ? prev.air
                : Math.round((fusedRecipe.swatches[2]?.gain ?? 0.65) * 100),
              shimmer: manualStemsRef.current.has('shimmer')
                ? prev.shimmer
                : Math.round((fusedRecipe.swatches[3]?.gain ?? 0.55) * 100),
            }));

            const label = fusedAnalysis.semantic?.autoTitle
              ? `Mirage fused · ${fusedAnalysis.semantic.autoTitle}`
              : `Mirage fused · ${record.objects.length} subjects`;
            showToast(label);
          } catch {
            // Optical math remains active if Mirage WASM is unavailable
          }
        })();
      } catch (err) {
        setError(
          err instanceof Error && err.message
            ? err.message
            : 'Could not read that photograph. Please try a JPEG, PNG, or WebP.'
        );
      } finally {
        setIsAnalyzing(false);
      }
    },
    [showToast, startOrUpdateAudio]
  );

  // Global clipboard paste support (⌘V / Ctrl+V) across all 5 acts & studio
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      const items = Array.from(e.clipboardData?.items ?? []);
      const imgItem = items.find((item) => item.type.startsWith('image/'));
      const file = imgItem?.getAsFile();
      if (file) {
        void developFile(file, 'Pasted Photograph');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [developFile]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void developFile(file, 'Photograph');
  };

  const handleCameraChange = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void developFile(file, 'Camera Frame');
  };

  const handleTogglePlayPause = useCallback(async (): Promise<void> => {
    if (!analysis) {
      fileInputRef.current?.click();
      return;
    }
    if (!soundEngine.isInitialized()) {
      await startOrUpdateAudio(analysis, lens);
      return;
    }
    if (soundEngine.isPlaying()) {
      await soundEngine.pause();
    } else {
      await soundEngine.resume();
    }
    setIsAudioUnlocked(soundEngine.isInitialized());
    setIsAudioPlaying(soundEngine.isPlaying());
  }, [analysis, lens, startOrUpdateAudio]);

  const handleUnlockIfNeeded = useCallback(async (): Promise<void> => {
    if (!analysis) return;
    if (!soundEngine.isInitialized()) {
      await startOrUpdateAudio(analysis, lens);
    } else if (!soundEngine.isPlaying()) {
      await soundEngine.resume();
      setIsAudioPlaying(soundEngine.isPlaying());
    }
  }, [analysis, lens, startOrUpdateAudio]);

  const handleLensChange = useCallback((nextLens: AcousticLens): void => {
    setLens(nextLens);
    soundEngine.setLens(nextLens);
    setPhoto((prev) =>
      prev ? { ...prev, recipe: { ...prev.recipe, lens: nextLens } } : prev
    );
    setAnalysis((prev) =>
      prev ? { ...prev, recipe: { ...prev.recipe, lens: nextLens } } : prev
    );
  }, []);

  const handleStemLevelChange = useCallback(
    (role: StemRole, levelPct: number): void => {
      const clamped = Math.min(100, Math.max(0, Math.round(levelPct)));
      manualStemsRef.current.add(role);
      setStemLevels((prev) => ({ ...prev, [role]: clamped }));
      soundEngine.setStemGain(role, clamped / 100);
      if (soundEngine.getMutedStems()[role] && clamped > 0) {
        soundEngine.setStemMuted(role, false);
        setMutedStems(soundEngine.getMutedStems());
      }
      if (!soundEngine.isInitialized() && analysis) {
        void handleUnlockIfNeeded();
      }
    },
    [analysis, handleUnlockIfNeeded]
  );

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
      if (!soundEngine.isInitialized() && analysis) {
        void handleUnlockIfNeeded();
      }
    },
    [analysis, handleUnlockIfNeeded]
  );

  const handleSoloStem = useCallback(
    (role: StemRole | null): void => {
      soundEngine.soloStem(role);
      setSoloRole(role);
      setMutedStems(soundEngine.getMutedStems());
      if (!soundEngine.isInitialized() && analysis) {
        void handleUnlockIfNeeded();
      }
    },
    [analysis, handleUnlockIfNeeded]
  );

  // Studio keyboard shortcuts (Space = Play/Pause, 1/2/3 = Lenses, E = Export)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (isPublishOpen || !analysis || view !== 'studio') return;

      if (e.code === 'Space') {
        e.preventDefault();
        void handleTogglePlayPause();
      } else if (e.key === '1') {
        handleLensChange('natural');
      } else if (e.key === '2') {
        handleLensChange('nocturne');
      } else if (e.key === '3') {
        handleLensChange('prism');
      } else if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        setIsPublishOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [analysis, handleLensChange, handleTogglePlayPause, isPublishOpen, view]);

  // Global drag-and-drop veil across all 5 acts & studio
  const handleDragEnter = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    dragDepthRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDragActive(true);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragActive(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragActive(false);

    const items = Array.from(e.dataTransfer.items ?? []);
    const hasFolder = items.some((item) => {
      try {
        return item.webkitGetAsEntry?.()?.isDirectory === true;
      } catch {
        return false;
      }
    });
    if (hasFolder) {
      showToast('Folders cannot be opened. Please drop a single photo file.');
      return;
    }

    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) {
      showToast('Could not read that dropped item. Please drop a photo file.');
      return;
    }

    const firstImage = files.find((f) => isCandidateImageFile(f));
    if (!firstImage) {
      showToast('Please drop a JPEG, PNG, WebP, or HEIC photograph.');
      return;
    }
    if (firstImage.size === 0) {
      showToast('That file is empty (0 bytes). Please choose another photograph.');
      return;
    }
    if (files.length > 1) {
      showToast('Opening the first photograph only.');
    }
    void developFile(firstImage, 'Photograph');
  };

  const handleBackToStory = useCallback((): void => {
    if (soundEngine.isPlaying()) {
      void soundEngine.pause();
      setIsAudioPlaying(false);
    }
    setView('story');
    themeMusic.resumeFromStudio();
  }, []);

  const handleEnterWithMusic = useCallback((): void => {
    themeMusic.enableAndPlay();
    setEntryPromptOpen(false);
  }, []);

  const handleEnterQuietly = useCallback((): void => {
    themeMusic.disable();
    setEntryPromptOpen(false);
  }, []);

  const derivedPhoto = useMemo<StudioPhotoState | null>(() => {
    if (!photo) return null;
    return {
      ...photo,
      recipe: deriveMixedRecipe(photo.recipe, {
        stemLevels,
        mutedStems,
        soloRole,
        lens,
        semantic: analysis?.semantic,
      }),
    };
  }, [analysis?.semantic, lens, mutedStems, photo, soloRole, stemLevels]);

  const isStudioVisible = view === 'studio' && photo !== null && analysis !== null;

  return (
    <div
      className={`dk-app${isDragActive ? ' is-drag-active' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Single Fixed Full-Viewport WebGL2/1/2D Warm Darkroom Optical Canvas */}
      <DarkroomPrismCanvas
        mode={isStudioVisible ? 'studio' : 'story'}
        scrollProgressRef={scrollProgressRef}
        pointerRef={pointerRef}
        getStemRms={getStemRmsForShader}
        lens={lens}
        palette={isStudioVisible ? palette : DEFAULT_DARKROOM_PALETTE}
        revealStartMs={revealStartMs}
        hasPhoto={photo !== null}
        prefersReducedMotion={prefersReducedMotion}
      />

      {/* Global Drag-and-Drop Veil */}
      {isDragActive ? (
        <div className="dk-drop-veil" aria-live="assertive">
          <div className="dk-drop-veil__ring">
            <span className="dk-drop-veil__label">Release to compose</span>
          </div>
        </div>
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        accept={IMAGE_FILE_ACCEPT}
        className="vesper-sr-only"
        onChange={handleFileChange}
        aria-label="Choose a photograph to convert to audio"
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="vesper-sr-only"
        onChange={handleCameraChange}
        aria-label="Take a photograph with your camera"
      />

      {isStudioVisible ? (
        <DarkroomStudio
          photo={derivedPhoto ?? photo}
          analysis={analysis}
          mirageStatus={mirageStatus}
          isAnalyzing={isAnalyzing}
          isPublishOpen={isPublishOpen}
          isAudioPlaying={isAudioPlaying}
          lens={lens}
          stemLevels={stemLevels}
          mutedStems={mutedStems}
          soloRole={soloRole}
          error={error}
          prefersReducedMotion={prefersReducedMotion}
          onBackToStory={handleBackToStory}
          onTogglePlayPause={() => void handleTogglePlayPause()}
          onUnlockAudioIfNeeded={handleUnlockIfNeeded}
          onLensChange={handleLensChange}
          onStemLevelChange={handleStemLevelChange}
          onToggleMute={handleToggleMute}
          onSoloStem={handleSoloStem}
          onTriggerUpload={() => fileInputRef.current?.click()}
          onOpenExport={() => setIsPublishOpen(true)}
          onCaptureBlob={(file) => void developFile(file, 'Camera Frame')}
          onNotify={showToast}
        />
      ) : (
        <DarkroomStory
          scrollProgressRef={scrollProgressRef}
          pointerRef={pointerRef}
          lens={lens}
          hasLoadedPhoto={photo !== null && analysis !== null}
          photoDataUrl={photo?.dataUrl ?? null}
          isAnalyzing={isAnalyzing}
          isDragActive={isDragActive}
          error={error}
          onLensChange={handleLensChange}
          onTriggerUpload={() => fileInputRef.current?.click()}
          onTriggerCamera={() => cameraInputRef.current?.click()}
          onReturnToStudio={() => {
            themeMusic.suspendForStudio();
            setView('studio');
          }}
        />
      )}

      {derivedPhoto ? (
        <PublishSheet
          open={isPublishOpen}
          photo={derivedPhoto}
          onClose={() => setIsPublishOpen(false)}
          onCaptionChange={(caption) =>
            setPhoto((prev) => (prev ? { ...prev, caption } : prev))
          }
          onPublished={(publishedId, caption) =>
            setPhoto((prev) =>
              prev ? { ...prev, publishedId, caption } : prev
            )
          }
          onNotify={showToast}
        />
      ) : null}

      <EntryMusicModal
        open={entryPromptOpen && !isStudioVisible}
        onEnterWithMusic={handleEnterWithMusic}
        onEnterQuietly={handleEnterQuietly}
      />

      <IosSilentHint visible={isAudioUnlocked} />
      <Toast message={toastMessage} />
    </div>
  );
}
