import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { formatKeySignature } from '../audio/scales';
import type { ImageAnalysisResult, StemRole } from '../types/postcard';
import { ENAMEL_PIGMENTS } from '../utils/monographVisuals';

export interface ListeningNotesProps {
  analysis: ImageAnalysisResult;
  onActiveStemChange: (stem: StemRole | null) => void;
  onOpenExport: () => void;
}

interface ChapterItem {
  code: string;
  role: StemRole;
  title: string;
  body: string;
}

const CHAPTERS: readonly ChapterItem[] = [
  {
    code: '01 / 04',
    role: 'sub',
    title: 'Where the shadows hold weight.',
    body: 'Deep luminance pockets across the lower frame anchor the sub-bass foundation, setting the warmth and gravity of the room.',
  },
  {
    code: '02 / 04',
    role: 'chord',
    title: 'Warmth gathers in the middle.',
    body: 'Saturation-weighted midtones choose the root key and mode—cool dusk leans toward Dorian while sunlit amber opens into Lydian.',
  },
  {
    code: '03 / 04',
    role: 'air',
    title: 'Cool light opens the room.',
    body: 'Fine surface texture and upper-frame openness shape the stereo breath and acoustic decay around the harmony.',
  },
  {
    code: '04 / 04',
    role: 'shimmer',
    title: 'The edges catch what remains.',
    body: 'Peak highlights spark crystalline upper partials as the listening playhead sweeps quietly across all twenty-four vertical slices.',
  },
];

export function ListeningNotes({
  analysis,
  onActiveStemChange,
  onOpenExport,
}: ListeningNotesProps): JSX.Element {
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const stepRefs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        let bestIdx = -1;
        let bestRatio = 0;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= bestRatio) {
            bestRatio = entry.intersectionRatio;
            bestIdx = Number(entry.target.getAttribute('data-note-idx'));
          }
        }
        if (bestIdx >= 0) {
          setActiveIdx(bestIdx);
          onActiveStemChange(CHAPTERS[bestIdx]?.role ?? null);
        }
      },
      { rootMargin: '-30% 0px -30% 0px', threshold: [0.15, 0.45] }
    );

    for (const el of stepRefs.current) {
      if (el) observer.observe(el);
    }
    return () => {
      observer.disconnect();
      onActiveStemChange(null);
    };
  }, [onActiveStemChange]);

  const readingFor = (role: StemRole): string => {
    if (role === 'sub') {
      return `${Math.round(analysis.recipe.brightness * 100)}% luminance · ${analysis.recipe.filterCutoffHz} Hz`;
    }
    if (role === 'chord') {
      return `${formatKeySignature(analysis.recipe.rootMidi, analysis.recipe.mode)} · ${analysis.kelvinEstimate}K`;
    }
    if (role === 'air') {
      return `${Math.round(analysis.recipe.texture * 100)}% texture · ${Math.round(analysis.recipe.reverbWet * 100)}% space`;
    }
    return `24 slices · ${analysis.bpm} BPM`;
  };

  return (
    <section className="v-notes" aria-label="Listening notes monograph">
      <div className="v-notes__header">
        <p className="v-notes__eyebrow">Listening Notes</p>
        <p className="v-notes__hint">Scroll to isolate each stem wash</p>
      </div>

      <div className="v-notes__layout">
        <nav className="v-notes__rail" aria-label="Listening note chapters">
          {CHAPTERS.map((ch, idx) => (
            <button
              key={ch.role}
              type="button"
              className={`v-notes__pip${activeIdx === idx ? ' is-active' : ''}`}
              style={{ ['--pip-color' as string]: ENAMEL_PIGMENTS[ch.role].hex }}
              onClick={() => {
                stepRefs.current[idx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }}
              aria-label={`Jump to ${ENAMEL_PIGMENTS[ch.role].label} chapter`}
            />
          ))}
        </nav>

        <div className="v-notes__chapters">
          {CHAPTERS.map((ch, idx) => {
            const pigment = ENAMEL_PIGMENTS[ch.role];
            return (
              <article
                key={ch.role}
                ref={(el) => {
                  stepRefs.current[idx] = el;
                }}
                data-note-idx={idx}
                className={`v-notes__step${activeIdx === idx ? ' is-active' : ''}`}
                style={{ ['--step-color' as string]: pigment.hex }}
              >
                <div className="v-notes__meta">
                  <span className="v-notes__dot" aria-hidden="true" />
                  <span>{`${ch.code} · ${pigment.label}`}</span>
                  <span className="v-notes__reading">{readingFor(ch.role)}</span>
                </div>
                <h2 className="v-notes__title">{ch.title}</h2>
                <p className="v-notes__body">{ch.body}</p>
              </article>
            );
          })}
        </div>
      </div>

      <div className="v-notes__footer">
        <button
          type="button"
          className="v-btn v-btn--ghost"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          Return to Instrument
        </button>
        <button
          type="button"
          className="v-btn v-btn--primary"
          onClick={onOpenExport}
        >
          Export 9:16 Video &amp; WAV
        </button>
      </div>
    </section>
  );
}
