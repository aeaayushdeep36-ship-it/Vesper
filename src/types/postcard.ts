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
}

export interface ImageAnalysisResult {
  recipe: AcousticRecipe;
  slices: SpatialSlice[];
  bpm: number;
  width: number;
  height: number;
  /** Packed 96*96*4 Float32Array: [luminance, warmth, edgeEnergy, saturation] */
  grid: Float32Array;
  /** Packed 96*96*3 Uint8Array: [r, g, b] for instant color readout on touch */
  rgbGrid: Uint8Array;
  dominantAccentHex: string;
  kelvinEstimate: number;
}

export interface PixelProbeSample {
  xNorm: number;
  yNorm: number;
  luminance: number;
  warmth: number;
  edgeEnergy: number;
  saturation: number;
  hex: string;
  midiNote: number;
  noteName: string;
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

export interface PublishPostcardResponse {
  id: string;
  url: string;
  postcard: PostcardRecord;
}
