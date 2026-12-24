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
  /** Optional Mirage semantic annotations projected from 0-1000 object bboxes */
  objectTag?: string;
  materialTag?: string;
  semanticBoost?: number;
}

export interface MirageObjectDescription {
  color?: string;
  shape?: string;
  material?: string;
  state?: string;
  texture?: string;
}

export interface MirageObjectDetection {
  id: number;
  name: string;
  /** Normalized integer bounding box [x1, y1, x2, y2] on Mirage's 0-1000 scale */
  bbox: readonly [number, number, number, number];
  score: number;
  position?: string;
  description?: MirageObjectDescription;
}

export interface MirageSceneSummary {
  background?: string;
  setting?: string;
  lighting?: string;
  weather?: string;
  sky?: string;
  style?: string;
  timeOfDay?: string;
}

export interface MirageSemanticRecord {
  scene: MirageSceneSummary;
  objects: MirageObjectDetection[];
  latencyMs: number;
  engineVersion?: string;
}

export type MirageStatus =
  | 'idle'
  | 'loading'
  | 'analyzing'
  | 'ready'
  | 'degraded'
  | 'unavailable';

export interface SemanticFusionSummary {
  record: MirageSemanticRecord;
  spaceTag: 'vast' | 'balanced' | 'intimate';
  moodBias: number;
  materialWeights: Record<StemRole, number>;
  autoTitle: string;
  objectCount: number;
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
  /** Populated once Cactus Mirage WASM completes semantic fusion alongside optical math */
  semantic?: SemanticFusionSummary;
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
  /** Mirage semantic object and material under the probe reticle, if any */
  objectName?: string;
  material?: string;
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
