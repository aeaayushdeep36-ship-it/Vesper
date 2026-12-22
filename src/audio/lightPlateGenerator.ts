/**
 * Procedural Light Plate Generator (Zero Hardcoded Photos)
 *
 * Synthesizes real mathematical optical fields onto an offscreen canvas so
 * visitors without a photo handy can test the exact same pixel-to-audio
 * analyzer pipeline in one tap — zero hardcoded JPEGs, zero hardcoded recipes.
 */

export type LightPlateKind = 'caustic' | 'prism' | 'aurora' | 'eclipse';

export interface GeneratedLightPlate {
  kind: LightPlateKind;
  title: string;
  seedLabel: string;
  dataUrl: string;
  file: File;
  width: number;
  height: number;
}

const PLATE_ORDER: readonly LightPlateKind[] = [
  'caustic',
  'prism',
  'aurora',
  'eclipse',
];

const PLATE_TITLES: Record<LightPlateKind, string> = {
  caustic: 'Caustic Horizon',
  prism: 'Prism Refraction',
  aurora: 'Nocturne Aurora',
  eclipse: 'Solar Corona',
};

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function renderLightPlatePixels(
  kind: LightPlateKind,
  seed: number,
  width: number,
  height: number
): Uint8ClampedArray {
  const rand = mulberry32(seed);
  const phaseA = rand() * Math.PI * 2;
  const phaseB = rand() * Math.PI * 2;
  const hueShift = rand() * 360;
  const out = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      const dx = nx - 0.5;
      const dy = (ny - 0.46) * (height / Math.max(1, width));
      const dist = Math.hypot(dx, dy);

      let r = 12;
      let g = 14;
      let b = 20;

      if (kind === 'caustic') {
        const wave =
          Math.sin(nx * 9.5 + phaseA + Math.cos(ny * 6.2 + phaseB) * 1.4) * 0.5 + 0.5;
        const horizon = Math.exp(-Math.pow((ny - 0.58) * 3.8, 2));
        const glow = Math.pow(wave, 2.2) * 0.55 + horizon * 0.72;
        r = 18 + glow * 218 + (1 - ny) * 14;
        g = 22 + glow * 138 + horizon * 45;
        b = 42 + (1 - glow) * 68 + (1 - ny) * 78;
      } else if (kind === 'prism') {
        const angle = (nx - 0.5) * 2.4 + (ny - 0.5) * 1.1;
        const beam = Math.exp(-Math.pow(angle * 2.2, 2));
        const band = (nx * 4.2 + ny * 1.8 + hueShift / 90) % 1;
        const specR = Math.max(0, Math.sin(band * Math.PI * 2) * 0.5 + 0.5);
        const specG = Math.max(0, Math.sin((band + 0.33) * Math.PI * 2) * 0.5 + 0.5);
        const specB = Math.max(0, Math.sin((band + 0.66) * Math.PI * 2) * 0.5 + 0.5);
        const rib = 0.72 + 0.28 * Math.sin(nx * 28 + phaseA);
        r = 14 + beam * specR * 230 * rib;
        g = 16 + beam * specG * 215 * rib;
        b = 24 + beam * specB * 235 * rib;
      } else if (kind === 'aurora') {
        const ridge =
          Math.sin(nx * 6.0 + phaseA) * 0.16 +
          Math.cos(nx * 13.0 - phaseB) * 0.06;
        const curtain = Math.exp(-Math.pow((ny - (0.38 + ridge)) * 5.2, 2));
        const striations = 0.68 + 0.32 * Math.sin(nx * 42 + ny * 8 + phaseB);
        const energy = curtain * striations;
        r = 10 + energy * 48 + Math.max(0, 0.3 - ny) * 22;
        g = 18 + energy * 212 + (1 - ny) * 26;
        b = 30 + energy * 168 + (1 - ny) * 58;
      } else {
        // eclipse: radial corona with crisp high-contrast solar ring
        const ring = Math.exp(-Math.pow((dist - 0.23) * 20, 2));
        const rays = 0.72 + 0.28 * Math.sin(Math.atan2(dy, dx) * 12 + phaseA);
        const corona = Math.exp(-Math.pow(Math.max(0, dist - 0.21) * 4.2, 2)) * rays;
        const umbra = dist < 0.215 ? 0.04 : 1;
        const l = (ring * 1.15 + corona * 0.58) * umbra;
        r = 8 + l * 238;
        g = 9 + l * 164;
        b = 14 + l * 96 + corona * 24;
      }

      // Subtle darkroom vignette
      const vig = Math.max(0.45, 1 - dist * 0.62);
      const idx = (y * width + x) * 4;
      out[idx] = Math.min(255, Math.max(0, Math.round(r * vig)));
      out[idx + 1] = Math.min(255, Math.max(0, Math.round(g * vig)));
      out[idx + 2] = Math.min(255, Math.max(0, Math.round(b * vig)));
      out[idx + 3] = 255;
    }
  }

  return out;
}

export async function generateLightPlate(
  stepIndex: number
): Promise<GeneratedLightPlate> {
  const kind = PLATE_ORDER[Math.abs(stepIndex) % PLATE_ORDER.length] ?? 'caustic';
  const seed = ((Date.now() ^ (stepIndex * 2654435761)) >>> 0) % 0xffff;
  const seedHex = seed.toString(16).toUpperCase().padStart(4, '0');

  const width = 720;
  const height = 900;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable.');
  }

  // Render at 240x300 and upscale smoothly for fast, silky optical gradients
  const rw = 240;
  const rh = 300;
  const pixels = renderLightPlatePixels(kind, seed, rw, rh);
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = rw;
  smallCanvas.height = rh;
  const sCtx = smallCanvas.getContext('2d');
  if (!sCtx) {
    throw new Error('Offscreen 2D context is unavailable.');
  }
  const imgData = new ImageData(new Uint8ClampedArray(pixels), rw, rh);
  sCtx.putImageData(imgData, 0, 0);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(smallCanvas, 0, 0, width, height);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Failed to encode light plate.'));
      },
      'image/jpeg',
      0.88
    );
  });

  const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
  const file = new File([blob], `vesper-plate-${kind}-${seedHex}.jpg`, {
    type: 'image/jpeg',
  });

  return {
    kind,
    title: PLATE_TITLES[kind],
    seedLabel: `PLATE · #${seedHex}`,
    dataUrl,
    file,
    width,
    height,
  };
}
