export const MAX_UPLOAD_DIMENSION = 960;
export const MAX_COMPRESSED_BYTES = 140 * 1024;
export const ACCEPTED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export interface CompressedImageResult {
  mimeType: 'image/webp' | 'image/jpeg';
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
}

function isAcceptedMimeType(type: string): boolean {
  if (!type) {
    return true; // Some mobile browsers omit file.type; createImageBitmap verifies decoding
  }
  return (ACCEPTED_IMAGE_MIME_TYPES as readonly string[]).includes(type);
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

async function encodeCandidate(
  bitmap: ImageBitmap,
  targetWidth: number,
  targetHeight: number,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob | null> {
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

  const blob = await canvasToBlob(canvas, mimeType, quality);
  if (!blob) {
    return null;
  }
  // Some browsers silently fall back to PNG when image/webp is unsupported
  if (blob.type !== mimeType) {
    return null;
  }
  return blob;
}

export async function compressImageFile(
  file: File
): Promise<CompressedImageResult> {
  if (!isAcceptedMimeType(file.type)) {
    throw new Error('Please choose a JPEG, PNG, or WebP photograph.');
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('This file could not be decoded as a photograph.');
  }

  try {
    const dimensionSteps = [MAX_UPLOAD_DIMENSION, 800, 640];
    const qualitySteps = [0.78, 0.72, 0.65];
    const mimeOrder: readonly ('image/webp' | 'image/jpeg')[] = [
      'image/webp',
      'image/jpeg',
    ];

    let smallest: {
      mimeType: 'image/webp' | 'image/jpeg';
      blob: Blob;
      width: number;
      height: number;
    } | null = null;

    for (const mimeType of mimeOrder) {
      for (const maxDim of dimensionSteps) {
        const { width, height } = computeScaledDimensions(
          bitmap.width,
          bitmap.height,
          maxDim
        );
        const qualities =
          mimeType === 'image/jpeg' ? [0.8, 0.72, 0.65] : qualitySteps;

        for (const quality of qualities) {
          const blob = await encodeCandidate(
            bitmap,
            width,
            height,
            mimeType,
            quality
          );
          if (!blob) {
            break;
          }
          if (!smallest || blob.size < smallest.blob.size) {
            smallest = { mimeType, blob, width, height };
          }
          if (blob.size <= MAX_COMPRESSED_BYTES) {
            const dataUrl = await blobToDataUrl(blob);
            return {
              mimeType,
              blob,
              dataUrl,
              width,
              height,
              byteSize: blob.size,
            };
          }
        }
      }
    }

    if (smallest && smallest.blob.size <= 150 * 1024) {
      const dataUrl = await blobToDataUrl(smallest.blob);
      return {
        mimeType: smallest.mimeType,
        blob: smallest.blob,
        dataUrl,
        width: smallest.width,
        height: smallest.height,
        byteSize: smallest.blob.size,
      };
    }

    throw new Error('Could not compress this image under 140 KB.');
  } finally {
    bitmap.close();
  }
}

export { computeScaledDimensions };
