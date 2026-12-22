import { useEffect, useRef } from 'react';
import type { JSX } from 'react';

export interface ChladniChamberProps {
  activeStemIdx: number;
  prefersReducedMotion?: boolean;
}

interface ModeSpec {
  lobes: number;
  secondary: number;
  speed: number;
  amp: number;
  spread: number;
  primaryRgb: [number, number, number];
  secondaryRgb: [number, number, number];
  coreRgb: [number, number, number];
  freqReadout: string;
}

// Warm darkroom optical modes tuned to Vesper's espresso-obsidian / amber / copper palette
const MODE_PARAMS: ReadonlyArray<ModeSpec> = [
  {
    lobes: 2,
    secondary: 4,
    speed: 0.36,
    amp: 0.055,
    spread: 1.0,
    primaryRgb: [201, 122, 43],   // copper
    secondaryRgb: [242, 180, 99], // amber
    coreRgb: [244, 224, 194],
    freqReadout: '60 HZ',
  },
  {
    lobes: 4,
    secondary: 4,
    speed: 0.48,
    amp: 0.088,
    spread: 0.96,
    primaryRgb: [242, 180, 99],   // amber
    secondaryRgb: [201, 122, 43], // copper
    coreRgb: [244, 239, 232],
    freqReadout: 'F#4',
  },
  {
    lobes: 5,
    secondary: 3,
    speed: 0.62,
    amp: 0.072,
    spread: 1.03,
    primaryRgb: [148, 165, 184],  // muted warm slate
    secondaryRgb: [232, 196, 146],
    coreRgb: [244, 239, 232],
    freqReadout: '8 KHZ',
  },
  {
    lobes: 6,
    secondary: 6,
    speed: 0.74,
    amp: 0.095,
    spread: 0.98,
    primaryRgb: [244, 239, 232],  // warm ivory
    secondaryRgb: [242, 180, 99], // amber
    coreRgb: [255, 245, 224],
    freqReadout: '14 KHZ',
  },
];

// Deterministic pseudo-random nodal sand table for calm, non-strobing grain shimmer
const PARTICLE_COUNT = 260;
const PARTICLE_SEEDS = Array.from({ length: PARTICLE_COUNT }, (_, i) => {
  const s1 = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
  const s2 = Math.sin(i * 78.233 + 1.919) * 24634.6345;
  const s3 = Math.sin(i * 39.425 + 9.211) * 19531.1127;
  return {
    u: s1 - Math.floor(s1),
    v: (s2 - Math.floor(s2)) * 2 - 1,
    size: 0.6 + (s3 - Math.floor(s3)) * 1.0,
    ringIdx: i % 4,
  };
});

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rgba(rgb: readonly [number, number, number], a: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${a.toFixed(3)})`;
}

function mixRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

// Always evaluate harmonic lobes as integers so curves are 100% periodic at theta = 0 / 2*PI
function evalModeWave(
  lobes: number,
  amp: number,
  theta: number,
  rot: number,
  phase: number
): number {
  return (
    1 +
    amp * Math.cos(lobes * (theta + rot) + phase) +
    amp * 0.34 * Math.sin((lobes + 2) * (theta - rot * 0.6) - phase * 0.85)
  );
}

export function ChladniChamber({
  activeStemIdx,
  prefersReducedMotion = false,
}: ChladniChamberProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stemRef = useRef<number>(activeStemIdx);
  const redrawRef = useRef<(() => void) | null>(null);
  stemRef.current = activeStemIdx;

  const activeMode = MODE_PARAMS[activeStemIdx] ?? MODE_PARAMS[1]!;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let resizeRafId = 0;
    let isVisible = true;
    let lastNow = performance.now();
    let phaseTime = 0;

    // Cross-fade smoothly between integer modes instead of interpolating fractional lobe counts
    let fromModeIdx = stemRef.current;
    let toModeIdx = stemRef.current;
    let blend = 1;

    const initial = MODE_PARAMS[stemRef.current] ?? MODE_PARAMS[1]!;
    let curSpeed = initial.speed;
    let curSpread = initial.spread;
    let curPrimary: [number, number, number] = [...initial.primaryRgb];
    let curSecondaryRgb: [number, number, number] = [...initial.secondaryRgb];
    let curCoreRgb: [number, number, number] = [...initial.coreRgb];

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

    const strokeSoftGlow = (rgb: readonly [number, number, number], alpha: number, lw: number): void => {
      ctx.strokeStyle = rgba(rgb, alpha * 0.14);
      ctx.lineWidth = lw * 3.8;
      ctx.stroke();
      ctx.strokeStyle = rgba(rgb, alpha * 0.30);
      ctx.lineWidth = lw * 1.9;
      ctx.stroke();
      ctx.strokeStyle = rgba(rgb, alpha);
      ctx.lineWidth = lw;
      ctx.stroke();
    };

    resize();
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (resizeRafId) return;
            resizeRafId = window.requestAnimationFrame(() => {
              resizeRafId = 0;
              resize();
              if (prefersReducedMotion) {
                draw(performance.now());
              }
            });
          })
        : null;
    ro?.observe(canvas);

    const draw = (now: number): void => {
      if (!isVisible) {
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) * 0.001));
      lastNow = now;

      const targetIdx = stemRef.current;
      if (targetIdx !== toModeIdx) {
        fromModeIdx = blend > 0.5 ? toModeIdx : fromModeIdx;
        toModeIdx = targetIdx;
        blend = prefersReducedMotion ? 1 : 0;
      } else if (blend < 1) {
        blend = prefersReducedMotion ? 1 : Math.min(1, blend + dt * 2.8);
      }

      // Smooth cubic ease for seamless harmonic cross-fade
      const easeBlend = blend * blend * (3 - 2 * blend);

      const fromMode = MODE_PARAMS[fromModeIdx] ?? MODE_PARAMS[1]!;
      const toMode = MODE_PARAMS[toModeIdx] ?? MODE_PARAMS[1]!;
      const k = prefersReducedMotion ? 1 : 1 - Math.exp(-dt * 4.5);

      curSpeed = lerp(curSpeed, toMode.speed, k);
      curSpread = lerp(curSpread, toMode.spread, k);
      curPrimary = mixRgb(curPrimary, toMode.primaryRgb, k);
      curSecondaryRgb = mixRgb(curSecondaryRgb, toMode.secondaryRgb, k);
      curCoreRgb = mixRgb(curCoreRgb, toMode.coreRgb, k);

      if (!prefersReducedMotion) {
        phaseTime += dt * curSpeed;
      }
      const t = phaseTime;

      const w = canvas.width;
      const h = canvas.height;
      const cx = w * 0.5;
      const cy = h * 0.5;
      // Scale strictly from min(w, h) so geometry never distorts or clips in any orientation
      const size = Math.min(w, h);
      const radius = size * 0.41;
      const s = size / 420;

      ctx.clearRect(0, 0, w, h);

      // Subtle warm tungsten core bloom echoing the Act 1 crystal slab
      const coreGlow = ctx.createRadialGradient(cx, cy, size * 0.01, cx, cy, size * 0.54);
      coreGlow.addColorStop(0, rgba(curPrimary, 0.22));
      coreGlow.addColorStop(0.36, rgba(curSecondaryRgb, 0.08));
      coreGlow.addColorStop(0.72, 'rgba(18, 13, 10, 0.02)');
      coreGlow.addColorStop(1, 'rgba(10, 8, 7, 0)');
      ctx.fillStyle = coreGlow;
      ctx.fillRect(0, 0, w, h);

      // Soft tapered optical caustic fans (zero squared-off edges)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 4; i++) {
        const ang = i * (Math.PI * 0.5) + Math.PI * 0.25 + Math.sin(t * 0.2 + i) * 0.04;
        const spreadAng = 0.14;
        const len = radius * 1.12;
        const tipX = cx + Math.cos(ang) * len;
        const tipY = cy + Math.sin(ang) * len;
        const fanGrad = ctx.createRadialGradient(cx, cy, radius * 0.06, cx, cy, len);
        fanGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
        fanGrad.addColorStop(0.24, rgba(curPrimary, 0.09));
        fanGrad.addColorStop(0.62, rgba(curSecondaryRgb, 0.035));
        fanGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = fanGrad;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, len, ang - spreadAng, ang + spreadAng);
        ctx.closePath();
        ctx.fill();

        // Whisper-soft center caustic filament
        const lineGrad = ctx.createLinearGradient(cx, cy, tipX, tipY);
        lineGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
        lineGrad.addColorStop(0.26, rgba(curCoreRgb, 0.09));
        lineGrad.addColorStop(0.75, rgba(curPrimary, 0.025));
        lineGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.strokeStyle = lineGrad;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.8, 1.4 * s);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
      }
      ctx.restore();

      // Delicate optical reticle circle + four short cardinal hairline ticks
      ctx.save();
      ctx.strokeStyle = 'rgba(244, 239, 232, 0.085)';
      ctx.lineWidth = Math.max(0.75, 1.0 * s);
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(242, 180, 99, 0.24)';
      for (let i = 0; i < 4; i++) {
        const ang = i * (Math.PI * 0.5);
        const rIn = radius * 0.94;
        const rOut = radius * 1.04;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
        ctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
        ctx.stroke();
      }

      // Faint inner crosshair hairlines
      ctx.strokeStyle = 'rgba(244, 239, 232, 0.05)';
      ctx.beginPath();
      ctx.moveTo(cx - radius * 0.88, cy);
      ctx.lineTo(cx + radius * 0.88, cy);
      ctx.moveTo(cx, cy - radius * 0.88);
      ctx.lineTo(cx, cy + radius * 0.88);
      ctx.stroke();
      ctx.restore();

      // Continuous, mathematically seamless closed Chladni harmonic rings
      const rings = [
        {
          base: 0.28 * curSpread,
          useSecondary: false,
          ampScale: 0.72,
          phase: t * 1.15,
          rot: t * 0.08,
          rgb: curCoreRgb,
          alpha: 0.72,
          lw: 1.35 * s,
        },
        {
          base: 0.48 * curSpread,
          useSecondary: false,
          ampScale: 1.05,
          phase: -t * 0.82 + 0.65,
          rot: -t * 0.06,
          rgb: mixRgb(curCoreRgb, curPrimary, 0.42),
          alpha: 0.78,
          lw: 1.6 * s,
        },
        {
          base: 0.68 * curSpread,
          useSecondary: false,
          ampScale: 1.18,
          phase: t * 0.68 + 1.35,
          rot: t * 0.045,
          rgb: curPrimary,
          alpha: 0.84,
          lw: 1.85 * s,
        },
        {
          base: 0.84 * curSpread,
          useSecondary: true,
          ampScale: 0.78,
          phase: -t * 0.52 + 0.9,
          rot: -t * 0.035,
          rgb: curSecondaryRgb,
          alpha: 0.46,
          lw: 1.2 * s,
        },
      ];

      const evalRingWave = (ring: (typeof rings)[number], theta: number): number => {
        const lFrom = ring.useSecondary ? fromMode.secondary : fromMode.lobes;
        const lTo = ring.useSecondary ? toMode.secondary : toMode.lobes;
        const wFrom = evalModeWave(lFrom, fromMode.amp * ring.ampScale, theta, ring.rot, ring.phase);
        const wTo = evalModeWave(lTo, toMode.amp * ring.ampScale, theta, ring.rot, ring.phase);
        return lerp(wFrom, wTo, easeBlend);
      };

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      const steps = 180;
      for (const ring of rings) {
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const theta = (i / steps) * Math.PI * 2;
          const wave = evalRingWave(ring, theta);
          // Subtle soft diamond-squircle envelope matching Vesper's optical crystal motif
          const sqEnv = 1 + 0.04 * Math.cos(4 * (theta + Math.PI * 0.25));
          const rr = radius * ring.base * wave * sqEnv;
          const x = cx + Math.cos(theta) * rr;
          const y = cy + Math.sin(theta) * rr;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        strokeSoftGlow(ring.rgb, ring.alpha, ring.lw);
      }

      // Soft stippled Chladni nodal dust clinging symmetrically around the standing waves
      for (const p of PARTICLE_SEEDS) {
        const ring = rings[p.ringIdx] ?? rings[1]!;
        const theta = p.u * Math.PI * 2;
        const wave = evalRingWave(ring, theta);
        const sqEnv = 1 + 0.04 * Math.cos(4 * (theta + Math.PI * 0.25));
        const jitter = p.v * 0.055;
        const rr = radius * ring.base * (wave + jitter) * sqEnv;
        const x = cx + Math.cos(theta) * rr;
        const y = cy + Math.sin(theta) * rr;
        const alpha = (0.20 + 0.36 * (1 - Math.abs(p.v))) * ring.alpha;
        ctx.fillStyle = rgba(ring.rgb, alpha);
        const dot = Math.max(0.9, p.size * s * 1.15);
        ctx.fillRect(x - dot * 0.5, y - dot * 0.5, dot, dot);
      }

      // Restrained warm optical nucleus
      const sparkGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(6, 16 * s));
      sparkGlow.addColorStop(0, rgba(curCoreRgb, 0.72));
      sparkGlow.addColorStop(0.35, rgba(curPrimary, 0.26));
      sparkGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = sparkGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(6, 16 * s), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = rgba(curCoreRgb, 0.88);
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1.5, 2.2 * s), 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      if (!prefersReducedMotion && isVisible) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const entry = entries[0];
              const nextVis = Boolean(entry?.isIntersecting);
              if (nextVis !== isVisible) {
                isVisible = nextVis;
                if (isVisible && !rafId) {
                  lastNow = performance.now();
                  rafId = window.requestAnimationFrame(draw);
                }
              }
            },
            { threshold: 0.01 }
          )
        : null;
    io?.observe(canvas);

    redrawRef.current = () => {
      if (isVisible) draw(performance.now());
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      redrawRef.current = null;
      window.cancelAnimationFrame(rafId);
      if (resizeRafId) {
        window.cancelAnimationFrame(resizeRafId);
      }
      ro?.disconnect();
      io?.disconnect();
    };
  }, [prefersReducedMotion]);

  // Redraw immediately when activeStemIdx changes under reduced motion
  useEffect(() => {
    if (!prefersReducedMotion) return;
    redrawRef.current?.();
  }, [activeStemIdx, prefersReducedMotion]);

  return (
    <div className="dk-resonance-stage" aria-hidden="true">
      <div className="dk-resonance-halo" />
      <div className="dk-resonance-aperture">
        <canvas ref={canvasRef} className="dk-resonance-canvas" />
        <div className="dk-resonance-sheen" />
        <div className="dk-resonance-readout">{activeMode.freqReadout}</div>
      </div>
    </div>
  );
}
