import type { AcousticLens, StemRole } from '../types/postcard';

export interface StoryActDefinition {
  id: string;
  index: number;
  code: string;
  label: string;
  railLabel?: string;
  heightSvh: number;
  start: number;
  end: number;
}

/**
 * Locked cumulative boundaries matching 150 + 200 + 220 + 160 + 120 = 850svh.
 * Shared single source of truth for DOM track heights, Stripe Press 5-tick rail,
 * and the single-canvas WebGL2/1 shader uniforms.
 */
export const ACT_BOUNDARIES = [0.18, 0.41, 0.67, 0.86] as const;

export const TOTAL_STORY_SVH = 850;

export const STORY_ACTS: readonly StoryActDefinition[] = [
  {
    id: 'act-aperture',
    index: 0,
    code: '01',
    label: 'The Aperture',
    railLabel: 'RESONANCE',
    heightSvh: 150,
    start: 0.0,
    end: ACT_BOUNDARIES[0],
  },
  {
    id: 'act-refraction',
    index: 1,
    code: '02',
    label: 'Refraction',
    heightSvh: 200,
    start: ACT_BOUNDARIES[0],
    end: ACT_BOUNDARIES[1],
  },
  {
    id: 'act-stems',
    index: 2,
    code: '03',
    label: 'The Four Stems',
    heightSvh: 220,
    start: ACT_BOUNDARIES[1],
    end: ACT_BOUNDARIES[2],
  },
  {
    id: 'act-lenses',
    index: 3,
    code: '04',
    label: 'Lenses & Touch',
    heightSvh: 160,
    start: ACT_BOUNDARIES[2],
    end: ACT_BOUNDARIES[3],
  },
  {
    id: 'act-chamber',
    index: 4,
    code: '05',
    label: 'The Open Chamber',
    heightSvh: 120,
    start: ACT_BOUNDARIES[3],
    end: 1.0,
  },
] as const;

export interface ActScrollState {
  actIndex: number;
  localProgress: number;
  globalProgress: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function computeActState(globalProgress: number): ActScrollState {
  const p = clamp01(globalProgress);
  for (let i = 0; i < STORY_ACTS.length; i += 1) {
    const act = STORY_ACTS[i];
    if (!act) continue;
    if (p < act.end || i === STORY_ACTS.length - 1) {
      const span = Math.max(0.0001, act.end - act.start);
      return {
        actIndex: i,
        localProgress: clamp01((p - act.start) / span),
        globalProgress: p,
      };
    }
  }
  return { actIndex: 0, localProgress: 0, globalProgress: 0 };
}

export interface StemDescriptor {
  role: StemRole;
  indexCode: string;
  label: string;
  poeticRole: string;
  freqTag: string;
  hex: string;
  rgb: readonly [number, number, number];
}

/**
 * Warm dichroic palette (molten amber, tungsten-copper, smoked-slate indigo, warm bone pearl)
 * — zero neon cyan, unified across Acts 2–3 and Post-Upload Studio meters.
 */
export const DARKROOM_STEMS: readonly StemDescriptor[] = [
  {
    role: 'sub',
    indexCode: '01',
    label: 'SUB',
    poeticRole: 'shadow weight',
    freqTag: '73–165 Hz',
    hex: '#C97A2B',
    rgb: [0.788, 0.478, 0.169],
  },
  {
    role: 'chord',
    indexCode: '02',
    label: 'CHORD',
    poeticRole: 'hue harmony',
    freqTag: 'F#4',
    hex: '#F2B463',
    rgb: [0.949, 0.706, 0.388],
  },
  {
    role: 'air',
    indexCode: '03',
    label: 'AIR',
    poeticRole: 'highlight drift',
    freqTag: '1–4 kHz',
    hex: '#7C8FA6',
    rgb: [0.486, 0.561, 0.651],
  },
  {
    role: 'shimmer',
    indexCode: '04',
    label: 'SHIMMER',
    poeticRole: 'grain sparkle',
    freqTag: '0.4–4.7 kHz',
    hex: '#F4EFE8',
    rgb: [0.957, 0.937, 0.91],
  },
] as const;

export interface LensDescriptor {
  id: AcousticLens;
  index: number;
  label: string;
  note: string;
}

export const DARKROOM_LENSES: readonly LensDescriptor[] = [
  {
    id: 'natural',
    index: 0,
    label: 'Natural',
    note: 'Balanced tungsten refraction',
  },
  {
    id: 'nocturne',
    index: 1,
    label: 'Nocturne',
    note: 'Deep shadow floor & velvet sub',
  },
  {
    id: 'prism',
    index: 2,
    label: 'Prism',
    note: 'Expanded chromatic dispersion',
  },
] as const;

export function lensToIndex(lens: AcousticLens): number {
  if (lens === 'nocturne') return 1;
  if (lens === 'prism') return 2;
  return 0;
}

export const REVEAL_DURATION_MS = 680;

export interface DarkroomPaletteRgb {
  warm: readonly [number, number, number];
  mid: readonly [number, number, number];
  deep: readonly [number, number, number];
}

export const DEFAULT_DARKROOM_PALETTE: DarkroomPaletteRgb = {
  warm: [0.949, 0.706, 0.388], // #F2B463
  mid: [0.788, 0.478, 0.169], // #C97A2B
  deep: [0.137, 0.09, 0.063], // #231710
};
