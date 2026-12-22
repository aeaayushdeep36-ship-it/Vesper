import { formatKeySignature } from '../audio/scales';
import type { AcousticRecipe } from '../types/postcard';

export const STORY_CARD_WIDTH = 1080;
export const STORY_CARD_HEIGHT = 1920;
const CARD_MARGIN = 64;
const PHOTO_ASPECT_RATIO = 4 / 5;
const SWATCH_BAR_HEIGHT = 28;

export interface StoryCardOptions {
  imageSrc: string;
  recipe: AcousticRecipe;
  caption: string;
  shareUrl?: string;
}

export interface CoverCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export function computeCoverCropRect(
  srcWidth: number,
  srcHeight: number,
  targetAspectRatio: number
): CoverCropRect {
  const safeW = Math.max(1, srcWidth);
  const safeH = Math.max(1, srcHeight);
  const srcRatio = safeW / safeH;

  if (srcRatio > targetAspectRatio) {
    const sw = safeH * targetAspectRatio;
    const sx = (safeW - sw) / 2;
    return { sx, sy: 0, sw, sh: safeH };
  }

  const sh = safeW / targetAspectRatio;
  const sy = (safeH - sh) / 2;
  return { sx: 0, sy, sw: safeW, sh };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load photo for story card.'));
    img.src = src;
  });
}

function drawStaticWaveform(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  recipe: AcousticRecipe
): void {
  const midY = y + height / 2;
  const ampBase = height * 0.42;

  ctx.save();
  // Baseline hairline
  ctx.beginPath();
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.18)';
  ctx.lineWidth = 1;
  ctx.moveTo(x, midY);
  ctx.lineTo(x + width, midY);
  ctx.stroke();

  const slices = recipe.slices;
  if (slices && slices.length > 0) {
    // Real 24-column spectral luminance & edge-energy ribbon from actual image pixels
    const step = width / slices.length;
    for (let i = 0; i < slices.length; i++) {
      const s = slices[i];
      if (!s) continue;
      const barAmp = (0.18 + s.luminance * 0.56 + s.edgeEnergy * 0.26) * ampBase;
      const bx = x + i * step + step * 0.25;
      const bw = Math.max(4, step * 0.5);
      ctx.fillStyle = s.hex;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(bx, midY - barAmp, bw, barAmp * 2);
    }

    // Smooth upper spectral contour connecting slice centroids
    ctx.globalAlpha = 0.92;
    ctx.strokeStyle = 'rgba(244, 241, 234, 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < slices.length; i++) {
      const s = slices[i];
      if (!s) continue;
      const px = x + (i + 0.5) * step;
      const py = midY - (s.verticalCentroid - 0.5) * ampBase * 1.4;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Fallback for legacy saved postcards without spatial slices
  const samples = 180;
  const seedPhase = (recipe.rootMidi % 12) * 0.55;
  const freqA = 3 + recipe.texture * 5;
  const freqB = 7 + recipe.contrast * 9;
  const energy = 0.45 + recipe.brightness * 0.45;

  ctx.beginPath();
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.85)';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const envelope = Math.sin(t * Math.PI);
    const wave =
      Math.sin(t * Math.PI * 2 * freqA + seedPhase) * 0.62 +
      Math.sin(t * Math.PI * 2 * freqB - seedPhase * 1.4) * 0.28 +
      Math.sin(t * Math.PI * 2 * (freqA + freqB) * 0.5) * 0.1;
    const px = x + t * width;
    const py = midY + wave * ampBase * energy * envelope;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function wrapCaptionLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const clean = text.trim();
  if (!clean) {
    return ['Untitled light.'];
  }
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
      }
      current = word;
      if (lines.length === maxLines - 1) {
        break;
      }
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

export async function renderStoryCardPng(
  options: StoryCardOptions
): Promise<Blob> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed cleanly with system fallback fonts if font loading fails
    }
  }

  const img = await loadImage(options.imageSrc);
  const canvas = document.createElement('canvas');
  canvas.width = STORY_CARD_WIDTH;
  canvas.height = STORY_CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable.');
  }

  // Archival darkroom background
  ctx.fillStyle = '#09090B';
  ctx.fillRect(0, 0, STORY_CARD_WIDTH, STORY_CARD_HEIGHT);

  const innerWidth = STORY_CARD_WIDTH - CARD_MARGIN * 2;
  const photoHeight = Math.round(innerWidth / PHOTO_ASPECT_RATIO);
  const photoX = CARD_MARGIN;
  const photoY = 176;

  // Top darkroom micro-header
  ctx.fillStyle = 'rgba(244, 241, 234, 0.62)';
  ctx.font = '400 22px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText('VESPER · SONIC POSTCARD', CARD_MARGIN, 112);

  const keySig = formatKeySignature(options.recipe.rootMidi, options.recipe.mode);
  ctx.textAlign = 'right';
  ctx.fillText(
    `${keySig} · ${Math.round(options.recipe.filterCutoffHz)} HZ`,
    STORY_CARD_WIDTH - CARD_MARGIN,
    112
  );

  // Centered 4:5 photograph crop
  const crop = computeCoverCropRect(
    img.naturalWidth || img.width,
    img.naturalHeight || img.height,
    PHOTO_ASPECT_RATIO
  );
  ctx.drawImage(
    img,
    crop.sx,
    crop.sy,
    crop.sw,
    crop.sh,
    photoX,
    photoY,
    innerWidth,
    photoHeight
  );

  // Hairline frame around photograph
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.18)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(photoX + 0.75, photoY + 0.75, innerWidth - 1.5, photoHeight - 1.5);

  // 28px 4-color acoustic bar directly beneath photo
  const barY = photoY + photoHeight + 36;
  const swatchW = innerWidth / 4;
  for (let i = 0; i < 4; i++) {
    const swatch = options.recipe.swatches[i];
    if (!swatch) continue;
    ctx.fillStyle = swatch.hex;
    ctx.fillRect(photoX + i * swatchW, barY, Math.ceil(swatchW), SWATCH_BAR_HEIGHT);
  }
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(photoX + 0.5, barY + 0.5, innerWidth - 1, SWATCH_BAR_HEIGHT - 1);

  // Static waveform snapshot
  const waveY = barY + SWATCH_BAR_HEIGHT + 44;
  drawStaticWaveform(ctx, photoX, waveY, innerWidth, 128, options.recipe);

  // Divider rule above footer
  const footerTop = waveY + 178;
  ctx.beginPath();
  ctx.strokeStyle = 'rgba(244, 241, 234, 0.14)';
  ctx.lineWidth = 1;
  ctx.moveTo(CARD_MARGIN, footerTop);
  ctx.lineTo(STORY_CARD_WIDTH - CARD_MARGIN, footerTop);
  ctx.stroke();

  // Footer: Caption (left) + Acoustic signature & URL (right)
  ctx.fillStyle = '#F4F1EA';
  ctx.font = '300 54px "Cormorant Garamond", Georgia, serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const captionLines = wrapCaptionLines(
    ctx,
    options.caption,
    Math.round(innerWidth * 0.56),
    2
  );
  captionLines.forEach((line, idx) => {
    ctx.fillText(line, CARD_MARGIN, footerTop + 34 + idx * 62);
  });

  const displayUrl = (options.shareUrl || 'vesper.embarko.app')
    .replace(/^https?:\/\//i, '');

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(244, 241, 234, 0.62)';
  ctx.font = '400 22px "IBM Plex Mono", ui-monospace, monospace';
  ctx.fillText(keySig, STORY_CARD_WIDTH - CARD_MARGIN, footerTop + 42);
  ctx.fillText(
    `${Math.round(options.recipe.filterCutoffHz)} HZ`,
    STORY_CARD_WIDTH - CARD_MARGIN,
    footerTop + 76
  );
  ctx.fillStyle = '#F4F1EA';
  ctx.font = '400 22px "IBM Plex Mono", ui-monospace, monospace';
  ctx.fillText(displayUrl, STORY_CARD_WIDTH - CARD_MARGIN, footerTop + 124);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to export story card PNG.'));
        }
      },
      'image/png'
    );
  });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}
