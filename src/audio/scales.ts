import type { MusicalMode } from '../types/postcard';

export const SCALES_BY_MODE: Record<MusicalMode, readonly number[]> = {
  dorian: [0, 2, 3, 5, 7, 9, 10],
  minor9: [0, 2, 3, 5, 7, 8, 10],
  sus2: [0, 2, 5, 7, 9],
  lydian: [0, 2, 4, 6, 7, 9, 11],
};

export const CHORD_VOICINGS_BY_MODE: Record<
  MusicalMode,
  readonly [number, number, number, number]
> = {
  dorian: [0, 3, 7, 10],
  minor9: [0, 3, 7, 14],
  sus2: [0, 2, 7, 14],
  lydian: [0, 4, 11, 14],
};

export const MODE_DISPLAY_LABELS: Record<MusicalMode, string> = {
  dorian: 'Dorian',
  minor9: 'Minor 9th',
  sus2: 'Sus2',
  lydian: 'Lydian',
};

export const SCENE_DISPLAY_LABEL_TO_MODE: Record<string, MusicalMode> = {
  'D Dorian': 'dorian',
  'F Lydian': 'lydian',
  'A Minor 9th': 'minor9',
  'E Minor 11th': 'minor9',
  'C Major 9th': 'lydian',
  'G Sus2 / Open 5th': 'sus2',
};

const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

const NORMALIZED_SCENE_LABEL_TO_MODE: ReadonlyMap<string, MusicalMode> = new Map(
  Object.entries(SCENE_DISPLAY_LABEL_TO_MODE).map(([label, mode]) => [
    label.trim().toLowerCase(),
    mode,
  ])
);

const MIN_ROOT_MIDI = 45;
const MAX_ROOT_MIDI = 60;
const ROOT_MIDI_SPAN = MAX_ROOT_MIDI - MIN_ROOT_MIDI + 1;

function assertFiniteNumber(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  return value;
}

function getScaleForMode(mode: MusicalMode): readonly number[] {
  const scale = SCALES_BY_MODE[mode];
  if (!scale) {
    throw new Error(`Unsupported musical mode: "${String(mode)}"`);
  }
  return scale;
}

function getChordVoicingForMode(
  mode: MusicalMode
): readonly [number, number, number, number] {
  const voicing = CHORD_VOICINGS_BY_MODE[mode];
  if (!voicing) {
    throw new Error(`Unsupported musical mode: "${String(mode)}"`);
  }
  return voicing;
}

export function resolveSceneDisplayMode(label: string): MusicalMode {
  if (typeof label !== 'string') {
    throw new Error('Scene display mode label must be a string');
  }
  const normalized = label.trim().replace(/\s+/g, ' ').toLowerCase();
  const mode = NORMALIZED_SCENE_LABEL_TO_MODE.get(normalized);
  if (!mode) {
    throw new Error(`Unrecognized scene display mode label: "${label}"`);
  }
  return mode;
}

export function midiToFreq(midi: number): number {
  assertFiniteNumber(midi, 'midi');
  const freq = 440 * Math.pow(2, (midi - 69) / 12);
  if (!Number.isFinite(freq) || freq <= 0) {
    throw new RangeError(`MIDI value ${midi} produces non-finite or non-positive frequency`);
  }
  return freq;
}

export function midiToNoteName(midi: number): string {
  assertFiniteNumber(midi, 'midi');
  const rounded = Math.round(midi);
  const pitchIndex = ((rounded % 12) + 12) % 12;
  const noteName = NOTE_NAMES[pitchIndex];
  if (noteName === undefined) {
    throw new RangeError(`Unable to resolve note name for MIDI ${midi}`);
  }
  const octave = Math.floor(rounded / 12) - 1;
  return `${noteName}${octave}`;
}

export function getSubFrequency(rootMidi: number): number {
  assertFiniteNumber(rootMidi, 'rootMidi');
  return midiToFreq(rootMidi - 12);
}

export function getChordFrequencies(
  rootMidi: number,
  mode: MusicalMode
): [number, number, number, number] {
  assertFiniteNumber(rootMidi, 'rootMidi');
  const [i0, i1, i2, i3] = getChordVoicingForMode(mode);
  return [
    midiToFreq(rootMidi + i0),
    midiToFreq(rootMidi + i1),
    midiToFreq(rootMidi + i2),
    midiToFreq(rootMidi + i3),
  ];
}

export function getScaleFrequencies(
  rootMidi: number,
  mode: MusicalMode,
  octaves = 2
): number[] {
  assertFiniteNumber(rootMidi, 'rootMidi');
  assertFiniteNumber(octaves, 'octaves');

  const scale = getScaleForMode(mode);
  const octaveCount = Math.max(1, Math.floor(octaves));
  const frequencies: number[] = [];

  for (let oct = 0; oct < octaveCount; oct++) {
    const octaveOffset = oct * 12;
    for (let i = 0; i < scale.length; i++) {
      const interval = scale[i];
      if (interval === undefined) continue;
      frequencies.push(midiToFreq(rootMidi + octaveOffset + interval));
    }
  }

  return frequencies;
}

export function hueToRootMidi(hueDeg: number): number {
  assertFiniteNumber(hueDeg, 'hueDeg');
  const wrapped = ((hueDeg % 360) + 360) % 360;
  const normalized = wrapped >= 360 ? 0 : wrapped;
  const offset = Math.floor((normalized / 360) * ROOT_MIDI_SPAN);
  return Math.min(MAX_ROOT_MIDI, Math.max(MIN_ROOT_MIDI, MIN_ROOT_MIDI + offset));
}

export function formatKeySignature(rootMidi: number, mode: MusicalMode): string {
  assertFiniteNumber(rootMidi, 'rootMidi');
  const modeLabel = MODE_DISPLAY_LABELS[mode];
  if (!modeLabel) {
    throw new Error(`Unsupported musical mode: "${String(mode)}"`);
  }
  const rounded = Math.round(rootMidi);
  const pitchIndex = ((rounded % 12) + 12) % 12;
  const pitchName = NOTE_NAMES[pitchIndex];
  if (pitchName === undefined) {
    throw new RangeError(`Unable to resolve pitch name for MIDI ${rootMidi}`);
  }
  return `${pitchName} ${modeLabel.toUpperCase()}`;
}
