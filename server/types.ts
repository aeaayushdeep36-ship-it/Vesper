export type StemRole = 'sub' | 'chord' | 'air' | 'shimmer';

export type MusicalMode = 'dorian' | 'minor9' | 'sus2' | 'lydian';

export type AcousticLens = 'natural' | 'nocturne' | 'prism';

export interface SwatchRecord {
  role: StemRole;
  hex: string;
  label: string;
  gain: number;
  muted: boolean;
}

export interface SpatialSlice {
  index: number;
  luminance: number;
  warmth: number;
  edgeEnergy: number;
  hue: number;
  saturation: number;
  verticalCentroid: number;
  hex: string;
  objectTag?: string;
  materialTag?: string;
  semanticBoost?: number;
}

export interface CompactSemanticMetadata {
  autoTitle?: string;
  sceneMood?: string;
  objects?: string[];
}

export interface AcousticRecipe {
  mode: MusicalMode;
  rootMidi: number;
  warmth: number;
  brightness: number;
  contrast: number;
  texture: number;
  filterCutoffHz: number;
  reverbWet: number;
  swatches: [SwatchRecord, SwatchRecord, SwatchRecord, SwatchRecord];
  bpm?: number;
  lens?: AcousticLens;
  slices?: SpatialSlice[];
  semantic?: CompactSemanticMetadata;
}

export interface PostcardRecord {
  version: 1;
  id: string;
  createdAt: string;
  caption: string;
  mimeType: 'image/webp' | 'image/jpeg';
  imageDataUrl: string;
  recipe: AcousticRecipe;
  pinned?: boolean;
}

export interface IndexEntry {
  id: string;
  createdAt: number;
  lastAccessedAt: number;
  bytes: number;
  pinned?: boolean;
}

export interface IndexManifest {
  version: 1;
  totalBytes: number;
  entries: IndexEntry[];
}
