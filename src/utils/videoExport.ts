import { formatKeySignature } from '../audio/scales';
import { soundEngine, SPATIAL_LOOP_DURATION_SEC } from '../audio/soundEngine';
import type { AcousticRecipe } from '../types/postcard';
import { computeCoverCropRect } from './storyCardExport';
import { ensureCanvasFonts } from './canvasFonts';

export const VIDEO_EXPORT_WIDTH = 1080;
export const VIDEO_EXPORT_HEIGHT = 1920;
export const VIDEO_EXPORT_FPS = 30;
export const VIDEO_EXPORT_DURATION_SEC = SPATIAL_LOOP_DURATION_SEC;

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
] as const;

export interface VideoExportOptions {
  imageSrc: string;
  recipe: AcousticRecipe;
  caption: string;
  shareUrl?: string;
  durationSec?: number;
  onProgress?: (progress01: number) => void;
  signal?: AbortSignal;
}

export interface VideoExportResult {
  blob: Blob;
  mimeType: string;
  extension: 'mp4' | 'webm';
}

export function selectSupportedVideoMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  for (const candidate of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore probe errors
    }
  }
  return null;
}

export function isVideoExportSupported(): boolean {
  if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') {
    return false;
  }
  const testCanvas = document.createElement('canvas');
  const hasCapture = typeof testCanvas.captureStream === 'function';
  return hasCapture && selectSupportedVideoMimeType() !== null;
}

function loadImageForExport(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image for video export.'));
    img.src = src;
  });
}

function drawExportFrame(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  recipe: AcousticRecipe,
  caption: string,
  shareUrl: string,
  phase: number,
  waveform: Uint8Array<ArrayBuffer>
): void {
  const w = VIDEO_EXPORT_WIDTH;
  const h = VIDEO_EXPORT_HEIGHT;
  const margin = 68;
  const innerW = w - margin * 2;

  ctx.fillStyle = '#08080A';
  ctx.fillRect(0, 0, w, h);

  // Subtle ambient wash from active slice color
  const slices = recipe.slices;
  const activeIdx =
    slices && slices.length > 0
      ? Math.min(slices.length - 1, Math.floor(phase * slices.length))
      : -1;
  const activeSlice = activeIdx >= 0 ? slices?.[activeIdx] : undefined;
  const accentHex = activeSlice?.hex ?? recipe.swatches[3].hex;

  const wash = ctx.createRadialGradient(w * 0.5, h * 0.35, 80, w * 0.5, h * 0.45, w * 0.85);
  wash.addColorStop(0, `${accentHex}2A`);
  wash.addColorStop(1, 'rgba(8, 8, 10, 0)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, w, h);

  // Top darkroom header
  const keySig = formatKeySignature(recipe.rootMidi, recipe.mode);
  const bpmLabel = `${recipe.bpm ?? 68} BPM`;
  ctx.fillStyle = 'rgba(244, 241, 234, 0.72)';
  ctx.font = '400 22px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText('VESPER · OPTICAL SOUND', margin, 108);
  ctx.textAlign = 'right';
  ctx.fillText(`${keySig} · ${bpmLabel}`, w - margin, 108);

  // 4:5 photo frame
  const photoY = 168;
  const photoH = Math.round(innerW / 0.8);
  const crop = computeCoverCropRect(
    img.naturalWidth || img.width,
    img.naturalHeight || img.height,
    0.8
  );

  ctx.save();
  ctx.beginPath();
  ctx.rect(margin, photoY, innerW, photoH);
  ctx.clip();
  ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, margin, photoY, innerW, photoH);

  // Animated spatial scanline across the photograph
  const scanX = margin + phase * innerW;
  const glowGrad = ctx.createLinearGradient(scanX - 54, 0, scanX + 54, 0);
  glowGrad.addColorStop(0, 'rgba(244, 241, 234, 0)');
  glowGrad.addColorStop(0.5, `${accentHex}55`);
  glowGrad.addColorStop(1, 'rgba(244, 241, 234, 0)');
  ctx.fillStyle = glowGrad;
  ctx.fillRect(scanX - 54, photoY, 108, photoH);

  ctx.strokeStyle = '#F4F1EA';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(scanX, photoY);
  ctx.lineTo(scanX, photoY + photoH);
  ctx.stroke();

  // Bottom slice tick strip inside photo frame
  if (slices && slices.length > 0) {
    const tickY = photoY + photoH - 26;
    const step = innerW / slices.length;
    for (let i = 0; i < slices.length; i++) {
      const s = slices[i];
      if (!s) continue;
      const barH = 4 + s.luminance * 14;
      ctx.fillStyle = i === activeIdx ? '#F4F1EA' : 'rgba(244, 241, 234, 0.36)';
      ctx.fillRect(margin + i * step + 4, tickY - barH, Math.max(3, step - 8), barH);
    }
  }
  ctx.restore();

  // Hairline frame around photo
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.22)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(margin + 0.75, photoY + 0.75, innerW - 1.5, photoH - 1.5);

  // 4-color acoustic bar
  const barY = photoY + photoH + 34;
  const barH = 24;
  const swW = innerW / 4;
  for (let i = 0; i < 4; i++) {
    const sw = recipe.swatches[i];
    if (!sw) continue;
    ctx.fillStyle = sw.hex;
    ctx.fillRect(margin + i * swW, barY, Math.ceil(swW), barH);
  }

  // Live audio-reactive waveform
  const waveY = barY + barH + 40;
  const waveH = 120;
  const midY = waveY + waveH / 2;

  ctx.beginPath();
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.16)';
  ctx.lineWidth = 1;
  ctx.moveTo(margin, midY);
  ctx.lineTo(margin + innerW, midY);
  ctx.stroke();

  ctx.beginPath();
  ctx.strokeStyle = '#F4F1EA';
  ctx.lineWidth = 2.5;
  for (let i = 0; i < waveform.length; i++) {
    const t = i / Math.max(1, waveform.length - 1);
    const v = ((waveform[i] ?? 128) - 128) / 128;
    const px = margin + t * innerW;
    const py = midY + v * (waveH * 0.44);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  // Footer caption & URL
  const footerY = waveY + waveH + 46;
  ctx.beginPath();
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.14)';
  ctx.lineWidth = 1;
  ctx.moveTo(margin, footerY);
  ctx.lineTo(w - margin, footerY);
  ctx.stroke();

  ctx.fillStyle = '#F4F1EA';
  ctx.font = '400 50px "Instrument Serif", Georgia, serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const cleanCaption = caption.trim() || 'Untitled light.';
  ctx.fillText(cleanCaption.slice(0, 36), margin, footerY + 34);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(244, 241, 234, 0.64)';
  ctx.font = '400 22px "IBM Plex Mono", ui-monospace, monospace';
  ctx.fillText(`${Math.round(recipe.filterCutoffHz)} HZ`, w - margin, footerY + 42);
  ctx.fillStyle = '#F4F1EA';
  ctx.fillText(
    (shareUrl || 'vesper.embarko.app').replace(/^https?:\/\//i, ''),
    w - margin,
    footerY + 80
  );
}

export async function recordAudiovisualClip(
  options: VideoExportOptions
): Promise<VideoExportResult> {
  const mimeType = selectSupportedVideoMimeType();
  if (!mimeType) {
    throw new Error('Video recording is not supported in this browser.');
  }

  await ensureCanvasFonts();

  const durationSec = options.durationSec ?? VIDEO_EXPORT_DURATION_SEC;
  const img = await loadImageForExport(options.imageSrc);

  // Ensure live audio engine is running and synced to start of scan
  if (!soundEngine.isInitialized()) {
    await soundEngine.init(options.recipe);
  } else if (!soundEngine.isPlaying()) {
    await soundEngine.resume();
  }
  soundEngine.setPlayheadPhase(0);

  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_EXPORT_WIDTH;
  canvas.height = VIDEO_EXPORT_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable.');
  }

  const canvasStream = canvas.captureStream(VIDEO_EXPORT_FPS);
  const audioStream = soundEngine.getAudioStream();
  const combinedTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  if (audioStream) {
    combinedTracks.push(...audioStream.getAudioTracks());
  }
  const combinedStream = new MediaStream(combinedTracks);

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: 4_000_000,
    audioBitsPerSecond: 128_000,
  });

  const waveform = new Uint8Array(new ArrayBuffer(128));
  let rafId: number | null = null;
  let stopped = false;

  const stopAll = (): void => {
    if (stopped) return;
    stopped = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore
      }
    }
    canvasStream.getTracks().forEach((t) => t.stop());
  };

  let wakeLock: { release?: () => Promise<void> } | null = null;
  try {
    const wl = (navigator as unknown as {
      wakeLock?: { request?: (t: 'screen') => Promise<{ release?: () => Promise<void> }> };
    }).wakeLock;
    if (wl?.request) {
      wakeLock = await wl.request('screen');
    }
  } catch {
    // Wake Lock unsupported or denied
  }

  const releaseWakeLock = (): void => {
    if (wakeLock?.release) {
      void wakeLock.release().catch(() => undefined);
      wakeLock = null;
    }
  };

  return new Promise<VideoExportResult>((resolve, reject) => {
    let settled = false;
    const cleanupListeners = (): void => {
      options.signal?.removeEventListener('abort', handleAbort);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handleVisibility);
      releaseWakeLock();
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      stopAll();
      reject(err);
    };

    const handleAbort = (): void => {
      fail(new Error('Video export cancelled.'));
    };

    const handleVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        fail(
          new Error(
            'Export paused because the tab was hidden. Keep this tab open and try again.'
          )
        );
      }
    };

    if (options.signal?.aborted) {
      handleAbort();
      return;
    }
    options.signal?.addEventListener('abort', handleAbort, { once: true });
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handleVisibility);

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      fail(new Error('Video encoder failed during recording.'));
    };

    recorder.onstop = () => {
      cleanupListeners();
      canvasStream.getTracks().forEach((t) => t.stop());
      if (settled || options.signal?.aborted) {
        return;
      }
      settled = true;
      const actualMime = recorder.mimeType || mimeType;
      const blob = new Blob(chunks, { type: actualMime });
      if (blob.size < 10_000) {
        reject(new Error('Recorded video was empty; use PNG + WAV fallback.'));
        return;
      }
      const extension: 'mp4' | 'webm' = actualMime.includes('mp4') ? 'mp4' : 'webm';
      resolve({ blob, mimeType: actualMime, extension });
    };

    const startMs = performance.now();
    const durationMs = durationSec * 1000;

    const renderLoop = (): void => {
      if (stopped) return;
      const elapsedMs = performance.now() - startMs;
      const progress = Math.min(1, elapsedMs / durationMs);
      soundEngine.getWaveformData(waveform);
      drawExportFrame(
        ctx,
        img,
        options.recipe,
        options.caption,
        options.shareUrl ?? '',
        progress,
        waveform
      );
      options.onProgress?.(progress);

      if (elapsedMs >= durationMs) {
        stopAll();
        return;
      }
      rafId = window.requestAnimationFrame(renderLoop);
    };

    recorder.start(1000);
    renderLoop();
  });
}
