export const MAX_UPLOAD_DIMENSION = 960;
export const MAX_COMPRESSED_BYTES = 140 * 1024;
export const MAX_SERVER_IMAGE_BYTES = 150 * 1024;

export const ACCEPTED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const HEIC_MIME_TYPES = [
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
] as const;

export const IMAGE_FILE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif';

const HEIC_EXT_REGEX = /\.(heic|heif|heics|heifs)$/i;
const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|heic|heif|heics|heifs)$/i;

export function isHeicFile(file: Pick<File, 'type' | 'name'>): boolean {
  const mime = (file.type || '').toLowerCase();
  if ((HEIC_MIME_TYPES as readonly string[]).includes(mime)) {
    return true;
  }
  return HEIC_EXT_REGEX.test(file.name || '');
}

export function isCandidateImageFile(file: Pick<File, 'type' | 'name'>): boolean {
  const mime = (file.type || '').toLowerCase();
  if (
    (ACCEPTED_IMAGE_MIME_TYPES as readonly string[]).includes(mime) ||
    (HEIC_MIME_TYPES as readonly string[]).includes(mime)
  ) {
    return true;
  }
  if (!mime) {
    // Allow empty MIME when extension matches or delegate unknown extensionless mobile files to decode
    return file.name ? IMAGE_EXT_REGEX.test(file.name) : true;
  }
  return false;
}

export interface CompressedImageResult {
  mimeType: 'image/webp' | 'image/jpeg';
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
  exceedsCloudLimit: boolean;
}

function isAcceptedMimeType(file: Pick<File, 'type' | 'name'>): boolean {
  if (!file.type) {
    return true; // Some mobile browsers omit file.type; createImageBitmap verifies decoding
  }
  const mime = file.type.toLowerCase();
  return (
    (ACCEPTED_IMAGE_MIME_TYPES as readonly string[]).includes(mime) ||
    (HEIC_MIME_TYPES as readonly string[]).includes(mime)
  );
}

function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new Error('Image has invalid dimensions.');
  }
  const largest = Math.max(srcWidth, srcHeight);
  if (largest <= maxDimension) {
    return {
      width: Math.max(1, Math.round(srcWidth)),
      height: Math.max(1, Math.round(srcHeight)),
    };
  }
  const scale = maxDimension / largest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode compressed image.'));
      }
    };
    reader.onerror = () => {
      reject(new Error('Failed to read compressed image.'));
    };
    reader.readAsDataURL(blob);
  });
}

let cachedWebpSupport: boolean | null = null;

async function supportsWebpEncode(): Promise<boolean> {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  try {
    const probe = document.createElement('canvas');
    probe.width = 4;
    probe.height = 4;
    const blob = await canvasToBlob(probe, 'image/webp', 0.8);
    cachedWebpSupport = Boolean(blob && blob.type === 'image/webp');
  } catch {
    cachedWebpSupport = false;
  }
  return cachedWebpSupport;
}

function renderBitmapToCanvas(
  bitmap: ImageBitmap,
  targetWidth: number,
  targetHeight: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Paint darkroom void behind transparent PNGs before re-encoding (strips alpha/EXIF)
  ctx.fillStyle = '#09090B';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
  return canvas;
}

async function encodeWithQuality(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob | null> {
  const blob = await canvasToBlob(canvas, mimeType, quality);
  if (!blob || blob.type !== mimeType) {
    return null;
  }
  return blob;
}

export async function compressImageFile(
  file: File
): Promise<CompressedImageResult> {
  if (file.size === 0) {
    throw new Error('That file is empty (0 bytes). Please choose another photograph.');
  }
  if (!isAcceptedMimeType(file)) {
    throw new Error('Please choose a JPEG, PNG, WebP, or HEIC photograph.');
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    if (isHeicFile(file)) {
      throw new Error(
        "This browser can't open HEIC/HEIF photos directly. Open Vesper in Safari or convert the photo to JPEG/PNG (iPhone: Settings → Camera → Formats → Most Compatible)."
      );
    }
    throw new Error('This file could not be decoded as a photograph.');
  }

  try {
    const webpOk = await supportsWebpEncode();
    const mimeType: 'image/webp' | 'image/jpeg' = webpOk ? 'image/webp' : 'image/jpeg';
    const minQuality = mimeType === 'image/webp' ? 0.34 : 0.36;
    const maxQuality = mimeType === 'image/webp' ? 0.8 : 0.82;
    const dimensionSteps = [MAX_UPLOAD_DIMENSION, 720, 512, 320];

    let smallest: {
      mimeType: 'image/webp' | 'image/jpeg';
      blob: Blob;
      width: number;
      height: number;
    } | null = null;

    for (const maxDim of dimensionSteps) {
      const { width, height } = computeScaledDimensions(
        bitmap.width,
        bitmap.height,
        maxDim
      );
      const canvas = renderBitmapToCanvas(bitmap, width, height);

      // Fast path: check top quality first
      const topBlob = await encodeWithQuality(canvas, mimeType, maxQuality);
      if (topBlob) {
        if (!smallest || topBlob.size < smallest.blob.size) {
          smallest = { mimeType, blob: topBlob, width, height };
        }
        if (topBlob.size <= MAX_COMPRESSED_BYTES) {
          const dataUrl = await blobToDataUrl(topBlob);
          return {
            mimeType,
            blob: topBlob,
            dataUrl,
            width,
            height,
            byteSize: topBlob.size,
            exceedsCloudLimit: topBlob.size > MAX_SERVER_IMAGE_BYTES,
          };
        }
      }

      // Check floor quality; skip binary search if even the floor exceeds target
      const floorBlob = await encodeWithQuality(canvas, mimeType, minQuality);
      if (!floorBlob) continue;
      if (!smallest || floorBlob.size < smallest.blob.size) {
        smallest = { mimeType, blob: floorBlob, width, height };
      }
      if (floorBlob.size > MAX_COMPRESSED_BYTES) {
        continue;
      }

      // Binary search quality between minQuality and maxQuality (3 iterations max)
      let lo = minQuality;
      let hi = maxQuality;
      let bestUnder: Blob = floorBlob;
      for (let iter = 0; iter < 3; iter += 1) {
        const mid = Number(((lo + hi) / 2).toFixed(2));
        const candidate = await encodeWithQuality(canvas, mimeType, mid);
        if (!candidate) break;
        if (candidate.size <= MAX_COMPRESSED_BYTES) {
          bestUnder = candidate;
          lo = mid;
        } else {
          hi = mid;
        }
      }

      const dataUrl = await blobToDataUrl(bestUnder);
      return {
        mimeType,
        blob: bestUnder,
        dataUrl,
        width,
        height,
        byteSize: bestUnder.size,
        exceedsCloudLimit: bestUnder.size > MAX_SERVER_IMAGE_BYTES,
      };
    }

    if (smallest) {
      const dataUrl = await blobToDataUrl(smallest.blob);
      return {
        mimeType: smallest.mimeType,
        blob: smallest.blob,
        dataUrl,
        width: smallest.width,
        height: smallest.height,
        byteSize: smallest.blob.size,
        exceedsCloudLimit: smallest.blob.size > MAX_SERVER_IMAGE_BYTES,
      };
    }

    throw new Error('Could not encode this image for display.');
  } finally {
    bitmap.close();
  }
}

export { computeScaledDimensions };
