import type { NextFunction, Request, Response } from 'express';
import type { AcousticRecipe, MusicalMode, StemRole, SwatchRecord } from '../types.js';

export const POSTCARD_ID_REGEX = /^[a-z0-9]{8}$/;
export const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;
export const MAX_CAPTION_LENGTH = 60;
export const MAX_IMAGE_BYTES = 150 * 1024;

const ALLOWED_MODES: readonly MusicalMode[] = ['dorian', 'minor9', 'sus2', 'lydian'];
const REQUIRED_ROLES: readonly StemRole[] = ['sub', 'chord', 'air', 'shimmer'];

const BIDI_OVERRIDE_REGEX = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function stripControlAndBidiChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    if (code <= 0x1f || code === 0x7f) {
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out.replace(BIDI_OVERRIDE_REGEX, '');
}

export function securityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval' blob:",
      "worker-src 'self' blob:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "connect-src 'self' blob:",
      "frame-ancestors 'self' https: http://localhost:*",
      "base-uri 'self'",
      "object-src 'none'",
    ].join('; ')
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(self), microphone=(), geolocation=(), payment=()'
  );
  next();
}

interface RateRule {
  windowMs: number;
  maxRequests: number;
}

interface SlidingBucket {
  timestamps: number[];
}

function normalizeIp(req: Request): string {
  const raw = req.ip || req.socket.remoteAddress || 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

export function createRateLimiter(rules: readonly RateRule[]) {
  const maxWindowMs = Math.max(...rules.map((r) => r.windowMs));
  const buckets = new Map<string, SlidingBucket>();

  // Periodic cleanup to avoid unbounded memory growth on long-running servers
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - maxWindowMs;
    for (const [ip, bucket] of buckets.entries()) {
      const fresh = bucket.timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        buckets.delete(ip);
      } else {
        bucket.timestamps = fresh;
      }
    }
  }, Math.min(maxWindowMs, 5 * 60 * 1000));
  cleanupTimer.unref();

  return function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    const now = Date.now();
    const ip = normalizeIp(req);
    const existing = buckets.get(ip) ?? { timestamps: [] };
    const cutoff = now - maxWindowMs;
    existing.timestamps = existing.timestamps.filter((t) => t > cutoff);

    for (const rule of rules) {
      const ruleCutoff = now - rule.windowMs;
      const count = existing.timestamps.filter((t) => t > ruleCutoff).length;
      if (count >= rule.maxRequests) {
        const oldestInWindow = existing.timestamps.find((t) => t > ruleCutoff) ?? now;
        const retryAfterSec = Math.max(
          1,
          Math.ceil((oldestInWindow + rule.windowMs - now) / 1000)
        );
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error: 'rate_limit_exceeded',
          retryAfterSec,
        });
        return;
      }
    }

    existing.timestamps.push(now);
    buckets.set(ip, existing);
    next();
  };
}

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || !/^\d+$/.test(raw)) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return parsed > 0 ? parsed : fallback;
}

export const publishRateLimiter = createRateLimiter([
  { windowMs: 60 * 1000, maxRequests: parsePositiveIntEnv('RATE_LIMIT_PER_MIN', 20) },
  { windowMs: 60 * 60 * 1000, maxRequests: parsePositiveIntEnv('RATE_LIMIT_PER_HOUR', 100) },
]);

export const readRateLimiter = createRateLimiter([
  { windowMs: 60 * 1000, maxRequests: parsePositiveIntEnv('READ_RATE_LIMIT_PER_MIN', 180) },
]);

export function isValidPostcardId(id: string): boolean {
  return POSTCARD_ID_REGEX.test(id);
}

export function sanitizeCaption(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return stripControlAndBidiChars(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CAPTION_LENGTH);
}

function sanitizeLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const cleaned = stripControlAndBidiChars(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  return cleaned || fallback;
}

export type ImageValidationResult =
  | {
      ok: true;
      mimeType: 'image/webp' | 'image/jpeg';
      imageDataUrl: string;
      byteSize: number;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

export function validateAndDecodeImageDataUrl(raw: unknown): ImageValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, status: 400, error: 'invalid_image_payload' };
  }

  const match = /^data:(image\/(?:webp|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!match) {
    return { ok: false, status: 415, error: 'unsupported_media_type' };
  }

  const mimeType = match[1] as 'image/webp' | 'image/jpeg';
  const base64Data = match[2];
  if (!base64Data) {
    return { ok: false, status: 400, error: 'empty_image_payload' };
  }

  let buf: Buffer;
  try {
    buf = Buffer.from(base64Data, 'base64');
  } catch {
    return { ok: false, status: 400, error: 'invalid_base64' };
  }

  if (buf.length === 0) {
    return { ok: false, status: 400, error: 'empty_image_payload' };
  }

  if (buf.length > MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: 'image_too_large' };
  }

  if (mimeType === 'image/jpeg') {
    const isJpeg =
      buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (!isJpeg) {
      return { ok: false, status: 415, error: 'invalid_jpeg_signature' };
    }
  } else {
    const isWebp =
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP';
    if (!isWebp) {
      return { ok: false, status: 415, error: 'invalid_webp_signature' };
    }
  }

  return {
    ok: true,
    mimeType,
    imageDataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
    byteSize: buf.length,
  };
}

function clampFinite(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.min(max, Math.max(min, value));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ALLOWED_LENSES = ['natural', 'nocturne', 'prism'] as const;

function validateSlices(raw: unknown): AcousticRecipe['slices'] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) {
    return undefined;
  }
  const out: NonNullable<AcousticRecipe['slices']> = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return undefined;
    }
    const luminance = clampFinite(item.luminance, 0, 1);
    const warmth = clampFinite(item.warmth, -1, 1);
    const edgeEnergy = clampFinite(item.edgeEnergy, 0, 1);
    const hue = clampFinite(item.hue, 0, 360);
    const saturation = clampFinite(item.saturation, 0, 1);
    const verticalCentroid = clampFinite(item.verticalCentroid, 0, 1);
    if (
      luminance === null ||
      warmth === null ||
      edgeEnergy === null ||
      hue === null ||
      saturation === null ||
      verticalCentroid === null ||
      typeof item.hex !== 'string' ||
      !HEX_COLOR_REGEX.test(item.hex)
    ) {
      return undefined;
    }
    const sliceOut: NonNullable<AcousticRecipe['slices']>[number] = {
      index: i,
      luminance,
      warmth,
      edgeEnergy,
      hue,
      saturation,
      verticalCentroid,
      hex: item.hex.toUpperCase(),
    };
    if (typeof item.objectTag === 'string') {
      const tag = sanitizePlainText(item.objectTag, 32);
      if (tag) sliceOut.objectTag = tag;
    }
    if (typeof item.materialTag === 'string') {
      const mat = sanitizePlainText(item.materialTag, 32);
      if (mat) sliceOut.materialTag = mat;
    }
    const boost = clampFinite(item.semanticBoost, 0, 0.35);
    if (boost !== null) {
      sliceOut.semanticBoost = boost;
    }
    out.push(sliceOut);
  }
  return out;
}

function sanitizePlainText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return stripControlAndBidiChars(raw).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function hasUnsafeKey(obj: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, '__proto__') ||
    Object.prototype.hasOwnProperty.call(obj, 'constructor') ||
    Object.prototype.hasOwnProperty.call(obj, 'prototype')
  );
}

function validateSemanticMetadata(
  raw: unknown
): AcousticRecipe['semantic'] | undefined {
  if (!isPlainObject(raw) || hasUnsafeKey(raw)) return undefined;
  const out: NonNullable<AcousticRecipe['semantic']> = {};
  const autoTitle = sanitizePlainText(raw.autoTitle, 80);
  if (autoTitle) out.autoTitle = autoTitle;
  const sceneMood = sanitizePlainText(raw.sceneMood, 40);
  if (sceneMood) out.sceneMood = sceneMood;
  if (Array.isArray(raw.objects)) {
    const objects: string[] = [];
    for (const entry of raw.objects) {
      if (objects.length >= 12) break;
      const cleaned = sanitizePlainText(entry, 32);
      if (cleaned) objects.push(cleaned);
    }
    if (objects.length > 0) out.objects = objects;
  }
  return out.autoTitle || out.sceneMood || out.objects ? out : undefined;
}

export function validateRecipe(raw: unknown): AcousticRecipe | null {
  if (!isPlainObject(raw) || hasUnsafeKey(raw)) {
    return null;
  }

  const mode = raw.mode;
  if (typeof mode !== 'string' || !ALLOWED_MODES.includes(mode as MusicalMode)) {
    return null;
  }

  const rootMidiRaw = clampFinite(raw.rootMidi, 45, 60);
  const warmth = clampFinite(raw.warmth, -1, 1);
  const brightness = clampFinite(raw.brightness, 0, 1);
  const contrast = clampFinite(raw.contrast, 0, 1);
  const texture = clampFinite(raw.texture, 0, 1);
  const filterCutoffHz = clampFinite(raw.filterCutoffHz, 200, 8000);
  const reverbWet = clampFinite(raw.reverbWet, 0, 1);

  if (
    rootMidiRaw === null ||
    warmth === null ||
    brightness === null ||
    contrast === null ||
    texture === null ||
    filterCutoffHz === null ||
    reverbWet === null
  ) {
    return null;
  }

  const rawSwatches = raw.swatches;
  if (!Array.isArray(rawSwatches) || rawSwatches.length !== 4) {
    return null;
  }

  const validatedSwatches: SwatchRecord[] = [];
  for (let i = 0; i < 4; i++) {
    const item = rawSwatches[i];
    const expectedRole = REQUIRED_ROLES[i];
    if (!isPlainObject(item) || !expectedRole) {
      return null;
    }
    if (item.role !== expectedRole) {
      return null;
    }
    if (typeof item.hex !== 'string' || !HEX_COLOR_REGEX.test(item.hex)) {
      return null;
    }
    const gain = clampFinite(item.gain, 0, 1);
    if (gain === null || typeof item.muted !== 'boolean') {
      return null;
    }
    validatedSwatches.push({
      role: expectedRole,
      hex: item.hex.toUpperCase(),
      label: sanitizeLabel(item.label, expectedRole.toUpperCase()),
      gain,
      muted: item.muted,
    });
  }

  const [s0, s1, s2, s3] = validatedSwatches;
  if (!s0 || !s1 || !s2 || !s3) {
    return null;
  }

  const result: AcousticRecipe = {
    mode: mode as MusicalMode,
    rootMidi: Math.round(rootMidiRaw),
    warmth,
    brightness,
    contrast,
    texture,
    filterCutoffHz: Math.round(filterCutoffHz),
    reverbWet,
    swatches: [s0, s1, s2, s3],
  };

  if (raw.bpm !== undefined) {
    const bpm = clampFinite(raw.bpm, 40, 140);
    if (bpm !== null) {
      result.bpm = Math.round(bpm);
    }
  }

  if (
    typeof raw.lens === 'string' &&
    (ALLOWED_LENSES as readonly string[]).includes(raw.lens)
  ) {
    result.lens = raw.lens as (typeof ALLOWED_LENSES)[number];
  }

  const slices = validateSlices(raw.slices);
  if (slices) {
    result.slices = slices;
  }

  const semantic = validateSemanticMetadata(raw.semantic);
  if (semantic) {
    result.semantic = semantic;
  }

  return result;
}
