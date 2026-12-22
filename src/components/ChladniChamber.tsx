import { useEffect, useRef } from 'react';
import type { JSX } from 'react';

export interface ChladniChamberProps {
  activeStemIdx: number;
  prefersReducedMotion?: boolean;
}

const MODE_PARAMS: ReadonlyArray<{
  lobes: number;
  secondary: number;
  speed: number;
  huePrimary: string;
  hueSecondary: string;
}> = [
  { lobes: 2, secondary: 3, speed: 0.45, huePrimary: '#C97A2B', hueSecondary: '#F2B463' },
  { lobes: 4, secondary: 3, speed: 0.65, huePrimary: '#F2B463', hueSecondary: '#7C8FA6' },
  { lobes: 5, secondary: 4, speed: 0.85, huePrimary: '#7C8FA6', hueSecondary: '#F4EFE8' },
  { lobes: 6, secondary: 5, speed: 1.05, huePrimary: '#F4EFE8', hueSecondary: '#F2B463' },
];

export function ChladniChamber({
  activeStemIdx,
  prefersReducedMotion = false,
}: ChladniChamberProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stemRef = useRef<number>(activeStemIdx);
  stemRef.current = activeStemIdx;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const start = performance.now();

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const draw = (now: number): void => {
      const w = canvas.width;
      const h = canvas.height;
      const cx = w * 0.5;
      const cy = h * 0.5;
      const rx = w * 0.42;
      const ry = h * 0.39;
      const t = prefersReducedMotion ? 0 : (now - start) * 0.001;
      const mode = MODE_PARAMS[stemRef.current] ?? MODE_PARAMS[1]!;

      ctx.clearRect(0, 0, w, h);

      // Subtle warm center radial glow
      const bgGlow = ctx.createRadialGradient(cx, cy, 2, cx, cy, Math.max(rx, ry) * 1.1);
      bgGlow.addColorStop(0, 'rgba(242, 180, 99, 0.14)');
      bgGlow.addColorStop(0.55, 'rgba(124, 143, 166, 0.05)');
      bgGlow.addColorStop(1, 'rgba(14, 11, 9, 0)');
      ctx.fillStyle = bgGlow;
      ctx.fillRect(0, 0, w, h);

      // Fine optical crosshairs + concentric guide rings
      ctx.save();
      ctx.strokeStyle = 'rgba(244, 239, 232, 0.11)';
      ctx.lineWidth = Math.max(1, w * 0.0014);
      ctx.beginPath();
      ctx.moveTo(cx - rx * 1.05, cy);
      ctx.lineTo(cx + rx * 1.05, cy);
      ctx.moveTo(cx, cy - ry * 1.05);
      ctx.lineTo(cx, cy + ry * 1.05);
      ctx.stroke();

      // Diagonal faint guide rays
      ctx.strokeStyle = 'rgba(244, 239, 232, 0.05)';
      ctx.beginPath();
      ctx.moveTo(cx - rx * 0.65, cy - ry * 0.65);
      ctx.lineTo(cx + rx * 0.65, cy + ry * 0.65);
      ctx.moveTo(cx + rx * 0.65, cy - ry * 0.65);
      ctx.lineTo(cx - rx * 0.65, cy + ry * 0.65);
      ctx.stroke();

      // Draw layered Chladni harmonic standing-wave rings
      const rings = [
        { scale: 0.34, lobes: mode.lobes, amp: 0.12, phase: t * mode.speed, color: '#F4EFE8', alpha: 0.72, lw: 1.5 },
        { scale: 0.54, lobes: mode.lobes, amp: 0.14, phase: -t * mode.speed * 0.8 + 0.6, color: mode.huePrimary, alpha: 0.9, lw: 2.0 },
        { scale: 0.72, lobes: mode.secondary, amp: 0.11, phase: t * mode.speed * 0.6 + 1.4, color: mode.hueSecondary, alpha: 0.65, lw: 1.4 },
        { scale: 0.90, lobes: mode.lobes + 2, amp: 0.08, phase: -t * mode.speed * 0.45, color: '#C97A2B', alpha: 0.48, lw: 1.15 },
      ];

      ctx.globalCompositeOperation = 'lighter';
      const steps = 180;
      for (const ring of rings) {
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const theta = (i / steps) * Math.PI * 2;
          const mod =
            1 +
            ring.amp * Math.cos(ring.lobes * theta + ring.phase) +
            ring.amp * 0.45 * Math.sin((ring.lobes + 2) * theta - ring.phase * 1.3);
          // Slight horizontal stadium stretch
          const x = cx + Math.cos(theta) * rx * ring.scale * mod;
          const y = cy + Math.sin(theta) * ry * ring.scale * mod;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = ring.color;
        ctx.globalAlpha = ring.alpha;
        ctx.lineWidth = ring.lw * (w / 640);
        ctx.shadowColor = ring.color;
        ctx.shadowBlur = 14 * (w / 640);
        ctx.stroke();
        ctx.restore();
      }

      // Outer luminous resonance halo wings (horizontal harmonic standing lobes)
      for (let side = -1; side <= 1; side += 2) {
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i <= 60; i++) {
          const u = i / 60;
          const ang = (u - 0.5) * Math.PI * 0.85;
          const dist = rx * (0.72 + 0.24 * Math.cos(ang * 2.0 + t * 0.5));
          const x = cx + side * Math.cos(ang) * dist;
          const y = cy + Math.sin(ang) * ry * 0.78;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#C97A2B';
        ctx.globalAlpha = 0.42;
        ctx.lineWidth = 1.4 * (w / 640);
        ctx.shadowColor = '#F2B463';
        ctx.shadowBlur = 12 * (w / 640);
        ctx.stroke();
        ctx.restore();
      }

      // Center pinprick spark
      ctx.fillStyle = '#F4EFE8';
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1.5, w * 0.003), 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [prefersReducedMotion]);

  return (
    <div className="dk-chamber-bezel" aria-hidden="true">
      <span className="dk-chamber-bezel__title">
        OPTICAL RESONANCE CHAMBER — CHLADNI WAVEFORM SPECTRUM
      </span>

      <span className="dk-chamber-mark dk-chamber-mark--tl">+</span>
      <span className="dk-chamber-mark dk-chamber-mark--tr">⌖</span>
      <span className="dk-chamber-mark dk-chamber-mark--bl">+</span>
      <span className="dk-chamber-mark dk-chamber-mark--br">⌖</span>

      <div className="dk-chamber-lens">
        <span className="dk-chamber-deg dk-chamber-deg--top">0°</span>
        <span className="dk-chamber-deg dk-chamber-deg--right">90°</span>
        <span className="dk-chamber-deg dk-chamber-deg--bottom">180°</span>
        <span className="dk-chamber-deg dk-chamber-deg--left">270°</span>
        <canvas ref={canvasRef} className="dk-chamber-canvas" />
      </div>
    </div>
  );
}
