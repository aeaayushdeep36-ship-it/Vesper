import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, JSX } from 'react';
import { analyzeImageFileFull } from './audio/imageAnalyzer';
import { previewSynth } from './audio/previewSynth';
import { formatKeySignature } from './audio/scales';
import { soundEngine } from './audio/soundEngine';
import { DarkroomStory } from './components/DarkroomStory';
import { DarkroomStudio } from './components/DarkroomStudio';
import { IosSilentHint } from './components/IosSilentHint';
import { PostcardView } from './components/PostcardView';
import { PublishSheet } from './components/PublishSheet';
import type { StudioPhotoState } from './components/PublishSheet';
import { Toast } from './components/Toast';
import type {
  AcousticLens,
  ImageAnalysisResult,
  StemRole,
} from './types/postcard';
import { compressImageFile } from './utils/imageCompress';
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

function VesperDarkroomApp(): JSX.Element {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef<number>(0);

  const scrollProgressRef = useRef<number>(0);
  const waveformBufRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(256)));
  const pointerRef = useRef<{ x: number; y: number; down: number }>({
    x: 0.5,
    y: 0.5,
    down: 0,
  });

  const [view, setView] = useState<'story' | 'studio'>('story');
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
  const [prefersReducedMotion] = useState<boolean>(readReducedMotion);

  const showToast = useCallback((message: string): void => {
    setToastMessage(message);
    window.setTimeout(() => {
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
      setIsAnalyzing(true);
      setError(null);
      try {
        const [compressed, fullAnalysis] = await Promise.all([
          compressImageFile(file),
          analyzeImageFileFull(file),
        ]);

        const recipeWithLens = { ...fullAnalysis.recipe, lens };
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
        });
        setView('studio');

        await startOrUpdateAudio(nextAnalysis, lens);
        showToast(
          `${formatKeySignature(recipeWithLens.rootMidi, recipeWithLens.mode)} · ${nextAnalysis.bpm} BPM`
        );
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
    [lens, showToast, startOrUpdateAudio]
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
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) {
      void developFile(file, 'Photograph');
    }
  };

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
        palette={palette}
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
        accept="image/jpeg,image/png,image/webp"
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
          photo={photo}
          analysis={analysis}
          isAudioPlaying={isAudioPlaying}
          lens={lens}
          stemLevels={stemLevels}
          mutedStems={mutedStems}
          soloRole={soloRole}
          error={error}
          prefersReducedMotion={prefersReducedMotion}
          onBackToStory={() => setView('story')}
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
          onReturnToStudio={() => setView('studio')}
        />
      )}

      {photo ? (
        <PublishSheet
          open={isPublishOpen}
          photo={photo}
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

      <IosSilentHint visible={isAudioUnlocked} />
      <Toast message={toastMessage} />
    </div>
  );
}
