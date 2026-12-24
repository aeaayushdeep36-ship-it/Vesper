import type {
  AcousticLens,
  AcousticRecipe,
  SemanticFusionSummary,
  StemRole,
  SwatchRecord,
} from '../types/postcard';

export interface StudioMixState {
  stemLevels: Record<StemRole, number>;
  mutedStems: Record<StemRole, boolean>;
  soloRole: StemRole | null;
  lens: AcousticLens;
  semantic?: SemanticFusionSummary;
}

/**
 * Pure, immutable helper returning a copy of `baseRecipe` with user Studio mix
 * levels, mute/solo state, lens, and compact Mirage semantic metadata baked in.
 * Ensures Publish, WAV export, and 9:16 video export match what the user hears.
 */
export function deriveMixedRecipe(
  baseRecipe: AcousticRecipe,
  mix: StudioMixState
): AcousticRecipe {
  const swatches = baseRecipe.swatches.map((sw): SwatchRecord => {
    const levelPct = mix.stemLevels[sw.role];
    const clampedGain =
      typeof levelPct === 'number' && Number.isFinite(levelPct)
        ? Math.min(1, Math.max(0, Math.round(levelPct) / 100))
        : sw.gain;
    const isMuted =
      mix.soloRole !== null
        ? sw.role !== mix.soloRole
        : Boolean(mix.mutedStems[sw.role]);
    return {
      ...sw,
      gain: clampedGain,
      muted: isMuted,
    };
  }) as [SwatchRecord, SwatchRecord, SwatchRecord, SwatchRecord];

  const derived: AcousticRecipe = {
    ...baseRecipe,
    lens: mix.lens,
    swatches,
  };

  if (mix.semantic) {
    const objects = mix.semantic.record.objects
      .map((obj) => obj.name.trim().slice(0, 32))
      .filter(Boolean)
      .slice(0, 12);
    derived.semantic = {
      ...(mix.semantic.autoTitle
        ? { autoTitle: mix.semantic.autoTitle.trim().slice(0, 80) }
        : {}),
      ...(mix.semantic.record.scene.lighting || mix.semantic.record.scene.setting
        ? {
            sceneMood: (
              mix.semantic.record.scene.lighting ||
              mix.semantic.record.scene.setting ||
              ''
            )
              .trim()
              .slice(0, 40),
          }
        : {}),
      ...(objects.length > 0 ? { objects } : {}),
    };
  }

  return derived;
}
