import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import type { JSX } from 'react';
import { soundEngine } from '../audio/soundEngine';
import type { ImageAnalysisResult, StemRole } from '../types/postcard';
import { OpticalSlabEngine } from '../webgl/OpticalSlabEngine';

export interface OpticalSlabHandle {
  triggerRipple: (u: number, v: number) => void;
}

export interface OpticalSlabCanvasProps {
  imageSrc: string | null;
  analysis: ImageAnalysisResult | null;
  isPlaying: boolean;
  manualExplode: boolean;
  accentHex: string;
  mutedStems: Record<StemRole, boolean>;
  prefersReducedMotion: boolean;
  onUnavailable: () => void;
}

export const OpticalSlabCanvas = forwardRef<OpticalSlabHandle, OpticalSlabCanvasProps>(
  function OpticalSlabCanvas(
    {
      imageSrc,
      analysis,
      isPlaying,
      manualExplode,
      accentHex,
      mutedStems,
      prefersReducedMotion,
      onUnavailable,
    },
    ref
  ): JSX.Element {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const engineRef = useRef<OpticalSlabEngine | null>(null);
    const waveBufRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(64)));

    useImperativeHandle(
      ref,
      () => ({
        triggerRipple: (u: number, v: number) => {
          engineRef.current?.triggerRipple(u, v);
        },
      }),
      []
    );

    // Mount single persistent WebGL 2 canvas once
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      let engine: OpticalSlabEngine | null = null;
      try {
        engine = new OpticalSlabEngine(
          canvas,
          () => {
            const phase = soundEngine.getPlayheadPhase();
            let amp = 0;
            if (soundEngine.isPlaying() && soundEngine.getWaveformData(waveBufRef.current)) {
              let sum = 0;
              const buf = waveBufRef.current;
              for (let i = 0; i < buf.length; i++) {
                sum += Math.abs(((buf[i] ?? 128) - 128) / 128);
              }
              amp = Math.min(1, (sum / buf.length) * 3.2);
            }
            return { phase, amp };
          },
          onUnavailable
        );
        engineRef.current = engine;
      } catch {
        onUnavailable();
        return;
      }

      const handleScroll = (): void => {
        const doc = document.documentElement;
        const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
        const progress = Math.min(1, Math.max(0, window.scrollY / maxScroll));
        engine?.updateState({ scrollProgress: progress });
      };

      const handleResize = (): void => {
        engine?.resize();
        handleScroll();
      };

      handleScroll();
      window.addEventListener('scroll', handleScroll, { passive: true });
      window.addEventListener('resize', handleResize, { passive: true });

      return () => {
        window.removeEventListener('scroll', handleScroll);
        window.removeEventListener('resize', handleResize);
        engine?.dispose();
        engineRef.current = null;
      };
    }, [onUnavailable]);

    // Sync lightweight reactive props without restarting the WebGL loop
    useEffect(() => {
      engineRef.current?.updateState({
        isPlaying,
        manualExplode,
        accentHex,
        mutedStems,
        prefersReducedMotion,
      });
    }, [isPlaying, manualExplode, accentHex, mutedStems, prefersReducedMotion]);

    // Upload new photo + 96x96 heightmap when the user develops a new image
    useEffect(() => {
      engineRef.current?.setPhotoAndAnalysis(imageSrc, analysis);
    }, [imageSrc, analysis]);

    return (
      <canvas
        ref={canvasRef}
        className="vesper-webgl-bg"
        aria-hidden="true"
      />
    );
  }
);
