import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { formatKeySignature } from '../audio/scales';
import type { ImageAnalysisResult } from '../types/postcard';

export interface ScrollytellingChaptersProps {
  analysis: ImageAnalysisResult | null;
  accentHex: string;
  isSpatial3D?: boolean;
  onDevelopClick: () => void;
  onGeneratePlateClick: () => void;
}

interface ChapterDef {
  code: string;
  stemTag: string;
  kicker: string;
  title: string;
  summary: string;
}

const CHAPTERS: readonly ChapterDef[] = [
  {
    code: '01',
    stemTag: 'LAYER 01 · SUB',
    kicker: 'LUMINANCE → FILTER CUTOFF',
    title: 'Shadow opens into air.',
    summary:
      'Every pixel is weighted by CIE relative luminance. Dark shadows anchor the sub-bass contour plate behind the frame while sunlit highlights open the filter up to 2,400 Hz.',
  },
  {
    code: '02',
    stemTag: 'LAYER 02 · CHORD',
    kicker: 'COLOR TEMPERATURE → HARMONY',
    title: 'Warmth chooses the chord.',
    summary:
      'Saturation-weighted color balance and circular mean hue select the root pitch and mode—cool indigo resolves to Dorian, warm amber opens into Lydian.',
  },
  {
    code: '03',
    stemTag: 'LAYER 03 · AIR',
    kicker: 'SOBEL EDGES → ATMOSPHERE',
    title: 'Grain becomes weather.',
    summary:
      'A 3×3 Sobel edge detector lifts crisp architectural contours onto a floating glass filament plane in 3D space—smooth mist yields deep 3.5-second reverb.',
  },
  {
    code: '04',
    stemTag: 'LAYER 04 · SHIMMER',
    kicker: '24-SLICE SCAN → LIVING SOUND',
    title: 'Light plays left to right.',
    summary:
      'Your photograph splits into 24 vertical acoustic columns. As the optical playhead sweeps across the 3D relief, real pixel columns modulate filter, stereo space, and highlight shimmer.',
  },
];

export function ScrollytellingChapters({
  analysis,
  isSpatial3D = true,
  onDevelopClick,
  onGeneratePlateClick,
}: ScrollytellingChaptersProps): JSX.Element {
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const chapterRefs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const idx = Number(entry.target.getAttribute('data-chapter-index'));
            if (Number.isFinite(idx)) {
              setActiveIndex(idx);
            }
          }
        }
      },
      { rootMargin: '-36% 0px -36% 0px', threshold: 0.1 }
    );

    for (const el of chapterRefs.current) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  const liveReadout = (idx: number): string => {
    if (!analysis) {
      return [
        '[ 620 HZ — 2,400 HZ · CIE LUMINANCE ]',
        '[ DORIAN · MINOR 9 · SUS2 · LYDIAN ]',
        '[ 3×3 SOBEL · 3.5S STEREO REVERB ]',
        '[ 24 SLICES · 10.0S SPATIAL SCAN ]',
      ][idx]!;
    }
    if (idx === 0) {
      return `[ ${Math.round(analysis.recipe.brightness * 100)}% LUM → ${analysis.recipe.filterCutoffHz} HZ ]`;
    }
    if (idx === 1) {
      return `[ ${analysis.kelvinEstimate}K → ${formatKeySignature(analysis.recipe.rootMidi, analysis.recipe.mode)} ]`;
    }
    if (idx === 2) {
      return `[ ${Math.round(analysis.recipe.texture * 100)}% EDGES → ${Math.round(analysis.recipe.reverbWet * 100)}% REVERB ]`;
    }
    return `[ 24 COLUMNS · ${analysis.bpm} BPM LIVE SCAN ]`;
  };

  return (
    <section
      className={`vesper-story${isSpatial3D ? ' is-spatial' : ''}`}
      aria-label="How Vesper translates light into 3D sound"
    >
      <div className="vesper-story__rail">
        <div className="vesper-story__chapters">
          {CHAPTERS.map((ch, idx) => (
            <article
              key={ch.code}
              ref={(el) => {
                chapterRefs.current[idx] = el;
              }}
              data-chapter-index={idx}
              className={`vesper-story__step${activeIndex === idx ? ' is-active' : ''}`}
            >
              <div className="vesper-story__meta-row">
                <span className="vesper-story__kicker">{`${ch.code} / 04 · ${ch.stemTag}`}</span>
                <span className="vesper-story__telemetry">{liveReadout(idx)}</span>
              </div>
              <h2 className="vesper-story__title">{ch.title}</h2>
              <p className="vesper-story__body">{ch.summary}</p>
            </article>
          ))}

          {!analysis ? (
            <div className="vesper-story__cta-row">
              <button
                type="button"
                className="vesper-pill-btn vesper-pill-btn--primary"
                onClick={onDevelopClick}
              >
                Develop Your Photo
              </button>
              <button
                type="button"
                className="vesper-pill-btn"
                onClick={onGeneratePlateClick}
              >
                Try Mathematical Light Plate
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
