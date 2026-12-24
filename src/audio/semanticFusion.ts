import type {
  AcousticRecipe,
  ImageAnalysisResult,
  MirageObjectDescription,
  MirageObjectDetection,
  MirageSceneSummary,
  MirageSemanticRecord,
  MusicalMode,
  SemanticFusionSummary,
  SpatialSlice,
  StemRole,
  SwatchRecord,
} from '../types/postcard';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeBbox(raw: unknown): readonly [number, number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const x1 = Number(raw[0]);
  const y1 = Number(raw[1]);
  const x2 = Number(raw[2]);
  const y2 = Number(raw[3]);
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null;
  }
  const minX = Math.round(clamp(Math.min(x1, x2), 0, 1000));
  const minY = Math.round(clamp(Math.min(y1, y2), 0, 1000));
  const maxX = Math.round(clamp(Math.max(x1, x2), 0, 1000));
  const maxY = Math.round(clamp(Math.max(y1, y2), 0, 1000));
  if (maxX <= minX || maxY <= minY) return null;
  return [minX, minY, maxX, maxY] as const;
}

function parseDescription(raw: unknown): MirageObjectDescription | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const desc: MirageObjectDescription = {};
  const color = asOptionalString(rec.color);
  const shape = asOptionalString(rec.shape);
  const material = asOptionalString(rec.material);
  const state = asOptionalString(rec.state);
  const texture = asOptionalString(rec.texture);
  if (color) desc.color = color;
  if (shape) desc.shape = shape;
  if (material) desc.material = material;
  if (state) desc.state = state;
  if (texture) desc.texture = texture;
  return Object.keys(desc).length > 0 ? desc : undefined;
}

/**
 * Safely parses and normalizes the raw JSON string returned by Cactus Mirage's
 * `cactus_describe` WASM entry point into a strictly typed `MirageSemanticRecord`.
 */
export function parseMirageRawJson(
  rawJson: string,
  latencyMs: number,
  engineVersion?: string
): MirageSemanticRecord | null {
  const trimmed = rawJson.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const root = parsed as Record<string, unknown>;

  const scene: MirageSceneSummary = {};
  if (root.scene && typeof root.scene === 'object' && !Array.isArray(root.scene)) {
    const s = root.scene as Record<string, unknown>;
    const background = asOptionalString(s.background);
    const setting = asOptionalString(s.setting);
    const lighting = asOptionalString(s.lighting);
    const weather = asOptionalString(s.weather);
    const sky = asOptionalString(s.sky);
    const style = asOptionalString(s.style);
    const timeOfDay = asOptionalString(s.time_of_day ?? s.timeOfDay);
    if (background) scene.background = background;
    if (setting) scene.setting = setting;
    if (lighting) scene.lighting = lighting;
    if (weather) scene.weather = weather;
    if (sky) scene.sky = sky;
    if (style) scene.style = style;
    if (timeOfDay) scene.timeOfDay = timeOfDay;
  }

  const objects: MirageObjectDetection[] = [];
  if (Array.isArray(root.objects)) {
    for (let i = 0; i < root.objects.length; i++) {
      const item = root.objects[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      const name = asOptionalString(o.name);
      const bbox = normalizeBbox(o.bbox);
      if (!name || !bbox) continue;
      const scoreRaw = typeof o.score === 'number' && Number.isFinite(o.score) ? o.score : 0.5;
      const score = Math.round(clamp(scoreRaw, 0, 1) * 1000) / 1000;
      if (score < 0.25) continue;

      const id =
        typeof o.id === 'number' && Number.isFinite(o.id) ? Math.round(o.id) : i + 1;
      const position = asOptionalString(o.position);
      const description = parseDescription(o.description);

      const det: MirageObjectDetection = {
        id,
        name,
        bbox,
        score,
      };
      if (position) det.position = position;
      if (description) det.description = description;
      objects.push(det);
    }
  }

  // Sort highest confidence first, capped at 16 distinct objects
  objects.sort((a, b) => b.score - a.score);

  return {
    scene,
    objects: objects.slice(0, 16),
    latencyMs: Math.max(0, Math.round(latencyMs)),
    engineVersion,
  };
}

// Curated acoustic-space and material lexicons for optical + semantic fusion
const VAST_SPACE_TOKENS = [
  'ocean', 'sea', 'coast', 'beach', 'mountain', 'valley', 'desert', 'horizon',
  'sky', 'clouds', 'cathedral', 'church', 'hall', 'stadium', 'bridge', 'canyon',
  'lake', 'river', 'field', 'meadow', 'forest', 'outdoor', 'open', 'landscape',
  'cityscape', 'skyline', 'street', 'road', 'highway', 'cliff', 'waterfall',
];

const INTIMATE_SPACE_TOKENS = [
  'indoor', 'room', 'desk', 'table', 'kitchen', 'bedroom', 'cafe', 'coffee',
  'studio', 'interior', 'close-up', 'closeup', 'portrait', 'wall', 'shelf',
  'book', 'cup', 'mug', 'plate', 'chair', 'couch', 'sofa', 'lamp', 'office',
];

const WARM_LIGHT_TOKENS = [
  'golden', 'sunset', 'sunrise', 'sunlight', 'sunny', 'warm', 'candle', 'fire',
  'amber', 'tungsten', 'glow', 'dawn', 'dusk', 'autumn', 'desert', 'lantern',
];

const COOL_MOOD_TOKENS = [
  'night', 'dark', 'neon', 'rain', 'rainy', 'storm', 'fog', 'foggy', 'mist',
  'overcast', 'shadow', 'moon', 'moonlight', 'winter', 'snow', 'ice', 'blue hour',
  'dim', 'cloudy', 'monsoon', 'wet', 'submerged',
];

const SUB_GROUNDED_TOKENS = [
  'building', 'architecture', 'tower', 'bridge', 'rock', 'stone', 'mountain',
  'concrete', 'brick', 'wall', 'car', 'train', 'tram', 'bus', 'truck', 'ship',
  'boat', 'statue', 'monument', 'road', 'asphalt', 'wood', 'wooden', 'floor',
  'pillar', 'column', 'arch', 'engine', 'door', 'roof',
];

const CHORD_ORGANIC_TOKENS = [
  'person', 'man', 'woman', 'child', 'face', 'hand', 'people', 'crowd',
  'tree', 'foliage', 'leaf', 'leaves', 'plant', 'flower', 'grass', 'garden',
  'bird', 'dog', 'cat', 'animal', 'horse', 'fabric', 'cloth', 'guitar',
  'piano', 'violin', 'paper', 'book', 'painting', 'portrait', 'fruit', 'food',
];

const AIR_ATMOSPHERIC_TOKENS = [
  'water', 'ocean', 'sea', 'river', 'lake', 'wave', 'rain', 'cloud', 'sky',
  'mist', 'fog', 'smoke', 'steam', 'wind', 'snow', 'window', 'curtain',
  'horizon', 'waterfall', 'fountain', 'puddle', 'reflection', 'atmosphere',
];

const SHIMMER_SPECULAR_TOKENS = [
  'glass', 'metal', 'metallic', 'steel', 'chrome', 'gold', 'silver', 'brass',
  'neon', 'light', 'lamp', 'lantern', 'streetlight', 'sign', 'candle', 'fire',
  'spark', 'star', 'crystal', 'mirror', 'jewelry', 'screen', 'display', 'bottle',
  'window', 'droplet', 'sparkle', 'glint', 'ceramic', 'plastic', 'shiny',
];

function countLexiconHits(text: string, tokens: readonly string[]): number {
  let hits = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token && text.includes(token)) {
      hits += 1;
    }
  }
  return hits;
}

function toTitleCase(input: string): string {
  return input
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

function buildEditorialAutoTitle(
  scene: MirageSceneSummary,
  objects: readonly MirageObjectDetection[]
): string {
  const lightingOrWeather =
    scene.lighting ?? scene.weather ?? scene.timeOfDay ?? '';
  const settingOrBg = scene.setting ?? scene.background ?? '';

  // Pick a concise 1-2 word atmospheric prefix
  let prefix = '';
  const combinedScene = `${lightingOrWeather} ${settingOrBg}`.toLowerCase();
  if (combinedScene.includes('golden') || combinedScene.includes('sunset')) {
    prefix = 'Golden Hour';
  } else if (combinedScene.includes('neon') || combinedScene.includes('night')) {
    prefix = 'Nocturne';
  } else if (combinedScene.includes('rain') || combinedScene.includes('monsoon')) {
    prefix = 'Rainlight';
  } else if (combinedScene.includes('fog') || combinedScene.includes('mist')) {
    prefix = 'Mist Study';
  } else if (combinedScene.includes('overcast') || combinedScene.includes('cloudy')) {
    prefix = 'Overcast';
  } else if (combinedScene.includes('daylight') || combinedScene.includes('sunny')) {
    prefix = 'Daylight';
  } else if (scene.setting) {
    prefix = toTitleCase(scene.setting.split(/[;,]/)[0]?.trim().split(/\s+/).slice(0, 2).join(' ') ?? '');
  } else if (scene.background) {
    prefix = toTitleCase(scene.background.split(/[;,]/)[0]?.trim().split(/\s+/).slice(0, 2).join(' ') ?? '');
  }

  // Pick the most salient non-generic foreground object
  const genericNames = new Set([
    'background', 'orange background', 'blue background', 'sky', 'wall', 'ground', 'floor',
  ]);
  const featured =
    objects.find((o) => !genericNames.has(o.name.toLowerCase())) ?? objects[0];
  const subject = featured
    ? toTitleCase(featured.name.split(/\s+/).slice(0, 2).join(' '))
    : '';

  if (prefix && subject && prefix.toLowerCase() !== subject.toLowerCase()) {
    return `${prefix} · ${subject}`;
  }
  if (subject) return `${subject} Study`;
  if (prefix) return prefix;
  return '';
}

function inferMaterialTag(obj: MirageObjectDetection): string | undefined {
  if (obj.description?.material) return obj.description.material.toLowerCase();
  const name = obj.name.toLowerCase();
  if (countLexiconHits(name, SHIMMER_SPECULAR_TOKENS) > 0) return 'glass/metal';
  if (countLexiconHits(name, AIR_ATMOSPHERIC_TOKENS) > 0) return 'water/air';
  if (countLexiconHits(name, SUB_GROUNDED_TOKENS) > 0) return 'stone/wood';
  if (countLexiconHits(name, CHORD_ORGANIC_TOKENS) > 0) return 'organic';
  return undefined;
}

/**
 * Hit-tests a normalized `(xNorm, yNorm)` touch coordinate (0..1) against Mirage's
 * 0-1000 bounding boxes, preferring the smallest-area containing object (foreground)
 * weighted by detection confidence.
 */
export function findObjectAtNormalizedPoint(
  objects: readonly MirageObjectDetection[],
  xNorm: number,
  yNorm: number
): { objectName: string; material?: string } | null {
  if (objects.length === 0) return null;
  const x = clamp(xNorm, 0, 1) * 1000;
  const y = clamp(yNorm, 0, 1) * 1000;

  let best: MirageObjectDetection | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];
    if (!obj) continue;
    const [x1, y1, x2, y2] = obj.bbox;
    if (x < x1 || x > x2 || y < y1 || y > y2) continue;

    const area = Math.max(1, (x2 - x1) * (y2 - y1)) / 1_000_000;
    // Favor tighter foreground boxes with high confidence over giant background boxes
    const rank = obj.score * (1.25 - Math.min(1, area));
    if (rank > bestScore) {
      bestScore = rank;
      best = obj;
    }
  }

  if (!best) return null;
  return {
    objectName: best.name,
    material: inferMaterialTag(best),
  };
}

function resolveFusedMode(
  opticalMode: MusicalMode,
  opticalWarmth: number,
  moodBias: number
): MusicalMode {
  // Strong optical warmth/coolness always wins; Mirage disambiguates ambiguous
  // boundary zones (e.g., warm tungsten night vs. sunlit golden hour)
  const fusedWarmth = clamp(opticalWarmth + moodBias * 0.22, -1, 1);
  if (Math.abs(opticalWarmth) >= 0.38) {
    return opticalMode;
  }
  if (fusedWarmth <= -0.22) return 'dorian';
  if (fusedWarmth <= 0.04) return 'minor9';
  if (fusedWarmth <= 0.30) return 'sus2';
  return 'lydian';
}

/**
 * Dual-Plane Fusion Engine: combines Vesper's deterministic optical math with
 * Cactus Mirage's structured scene, lighting, object, and bounding-box semantics.
 *
 * Returns a new `ImageAnalysisResult` preserving all optical grids and swatches
 * while enriching acoustic space, mode disambiguation, 4-stem weighting,
 * 24-slice spatial object accents, and editorial auto-title.
 */
export function fuseOpticalAndMirage(
  analysis: ImageAnalysisResult,
  record: MirageSemanticRecord
): ImageAnalysisResult {
  const sceneText = [
    record.scene.background,
    record.scene.setting,
    record.scene.lighting,
    record.scene.weather,
    record.scene.sky,
    record.scene.timeOfDay,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // 1. Scene & Lighting -> Acoustic Space & Mood Bias
  const vastHits = countLexiconHits(sceneText, VAST_SPACE_TOKENS);
  const intimateHits = countLexiconHits(sceneText, INTIMATE_SPACE_TOKENS);
  const warmHits = countLexiconHits(sceneText, WARM_LIGHT_TOKENS);
  const coolHits = countLexiconHits(sceneText, COOL_MOOD_TOKENS);

  let spaceTag: 'vast' | 'balanced' | 'intimate' = 'balanced';
  let reverbDelta = 0;
  let cutoffMul = 1;

  if (vastHits > intimateHits) {
    spaceTag = 'vast';
    reverbDelta = clamp(0.06 + (vastHits - intimateHits) * 0.03, 0.06, 0.16);
    cutoffMul = 1.06;
  } else if (intimateHits > vastHits) {
    spaceTag = 'intimate';
    reverbDelta = -clamp(0.06 + (intimateHits - vastHits) * 0.025, 0.06, 0.14);
    cutoffMul = 0.92;
  }

  const moodBias = clamp((warmHits - coolHits) * 0.25, -0.75, 0.75);
  if (coolHits > warmHits) {
    cutoffMul *= 0.93;
  } else if (warmHits > coolHits) {
    cutoffMul *= 1.04;
  }

  // 2. Objects & Materials -> 4-Stem Weight Deltas
  const rawWeights: Record<StemRole, number> = {
    sub: 0,
    chord: 0,
    air: 0,
    shimmer: 0,
  };

  for (let i = 0; i < record.objects.length; i++) {
    const obj = record.objects[i];
    if (!obj) continue;
    const [x1, y1, x2, y2] = obj.bbox;
    const area = clamp(((x2 - x1) * (y2 - y1)) / 1_000_000, 0.01, 1);
    const weight = obj.score * (0.45 + Math.sqrt(area) * 0.55);

    const objText = [
      obj.name,
      obj.description?.material,
      obj.description?.texture,
      obj.description?.state,
      obj.description?.shape,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    if (countLexiconHits(objText, SUB_GROUNDED_TOKENS) > 0) {
      rawWeights.sub += weight;
    }
    if (countLexiconHits(objText, CHORD_ORGANIC_TOKENS) > 0) {
      rawWeights.chord += weight;
    }
    if (countLexiconHits(objText, AIR_ATMOSPHERIC_TOKENS) > 0) {
      rawWeights.air += weight;
    }
    if (countLexiconHits(objText, SHIMMER_SPECULAR_TOKENS) > 0) {
      rawWeights.shimmer += weight;
    }
  }

  // Also let vast/weather scene cues contribute to air stem
  if (sceneText.includes('rain') || sceneText.includes('wind') || sceneText.includes('ocean')) {
    rawWeights.air += 0.55;
  }

  const stemDeltas: Record<StemRole, number> = {
    sub: Math.round(clamp(rawWeights.sub * 0.055, 0, 0.11) * 1000) / 1000,
    chord: Math.round(clamp(rawWeights.chord * 0.05, 0, 0.10) * 1000) / 1000,
    air: Math.round(clamp(rawWeights.air * 0.06, 0, 0.12) * 1000) / 1000,
    shimmer: Math.round(clamp(rawWeights.shimmer * 0.06, 0, 0.12) * 1000) / 1000,
  };

  // Blend deltas into optical swatch gains while keeping optical hex/labels untouched
  const fusedSwatches = analysis.recipe.swatches.map((swatch): SwatchRecord => {
    const delta = stemDeltas[swatch.role];
    const nextGain = Math.round(clamp(swatch.gain + delta, 0.42, 0.94) * 1000) / 1000;
    return {
      ...swatch,
      gain: nextGain,
    };
  }) as [SwatchRecord, SwatchRecord, SwatchRecord, SwatchRecord];

  // 3. Project 0-1000 Object Bounding Boxes onto the 24 Vertical Spatial Slices
  const sliceCount = analysis.slices.length;
  const fusedSlices: SpatialSlice[] = analysis.slices.map((slice, idx) => {
    const sliceStart = (idx / Math.max(1, sliceCount)) * 1000;
    const sliceEnd = ((idx + 1) / Math.max(1, sliceCount)) * 1000;

    let bestObj: MirageObjectDetection | null = null;
    let bestOverlapScore = 0;

    for (let j = 0; j < record.objects.length; j++) {
      const obj = record.objects[j];
      if (!obj) continue;
      const [x1, y1, x2, y2] = obj.bbox;
      const overlap = Math.max(0, Math.min(sliceEnd, x2) - Math.max(sliceStart, x1));
      if (overlap <= 0) continue;

      const sliceCoverage = overlap / Math.max(1, sliceEnd - sliceStart);
      const boxArea = Math.max(1, (x2 - x1) * (y2 - y1)) / 1_000_000;
      // Prefer focused foreground subjects over full-frame background boxes
      const salience = obj.score * sliceCoverage * (1.2 - Math.min(0.85, boxArea));
      if (salience > bestOverlapScore) {
        bestOverlapScore = salience;
        bestObj = obj;
      }
    }

    if (!bestObj) {
      return { ...slice };
    }

    const materialTag = inferMaterialTag(bestObj);
    const semanticBoost = Math.round(clamp(bestOverlapScore * 0.35, 0.04, 0.32) * 1000) / 1000;
    const enriched: SpatialSlice = {
      ...slice,
      objectTag: bestObj.name,
      semanticBoost,
    };
    if (materialTag) {
      enriched.materialTag = materialTag;
    }
    return enriched;
  });

  const fusedReverbWet =
    Math.round(clamp(analysis.recipe.reverbWet + reverbDelta, 0.24, 0.88) * 1000) / 1000;
  const fusedCutoffHz = Math.round(clamp(analysis.recipe.filterCutoffHz * cutoffMul, 320, 3400));
  const fusedMode = resolveFusedMode(
    analysis.recipe.mode,
    analysis.recipe.warmth,
    moodBias
  );

  const fusedRecipe: AcousticRecipe = {
    ...analysis.recipe,
    mode: fusedMode,
    filterCutoffHz: fusedCutoffHz,
    reverbWet: fusedReverbWet,
    swatches: fusedSwatches,
    slices: fusedSlices,
  };

  const semantic: SemanticFusionSummary = {
    record,
    spaceTag,
    moodBias: Math.round(moodBias * 1000) / 1000,
    materialWeights: stemDeltas,
    autoTitle: buildEditorialAutoTitle(record.scene, record.objects),
    objectCount: record.objects.length,
  };

  return {
    ...analysis,
    recipe: fusedRecipe,
    slices: fusedSlices,
    semantic,
  };
}
