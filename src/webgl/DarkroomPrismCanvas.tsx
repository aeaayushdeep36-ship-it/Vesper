import { useEffect, useRef } from 'react';
import type { JSX } from 'react';
import {
  computeActState,
  lensToIndex,
  REVEAL_DURATION_MS,
} from '../constants/acts';
import type { DarkroomPaletteRgb } from '../constants/acts';
import type { AcousticLens } from '../types/postcard';

export interface DarkroomPrismCanvasProps {
  mode: 'story' | 'studio';
  scrollProgressRef: React.MutableRefObject<number>;
  pointerRef: React.MutableRefObject<{ x: number; y: number; down: number }>;
  getStemRms: () => readonly [number, number, number, number];
  lens: AcousticLens;
  palette: DarkroomPaletteRgb;
  revealStartMs: number | null;
  hasPhoto: boolean;
  prefersReducedMotion: boolean;
}

const VERT_300 = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}`;

const VERT_100 = `attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG_BODY = `
uniform float uTime;
uniform vec2 uResolution;
uniform float uScrollProgress;
uniform float uActIndex;
uniform vec2 uPointer;
uniform float uPointerDown;
uniform vec4 uStemRms;
uniform float uLensMode;
uniform float uReveal;
uniform vec3 uPaletteWarm;
uniform vec3 uPaletteMid;
uniform vec3 uPaletteDeep;
uniform float uHasPhoto;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

// 3D beveled rounded-box crystal slab SDF
float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

// Transform point into slab local space (tilted diamond crystal block)
vec3 toSlabSpace(vec3 p, vec3 offset, float yaw, float pitch) {
  vec3 q = p - offset;
  q.yz = rot2(pitch) * q.yz;
  q.xz = rot2(yaw) * q.xz;
  return q;
}

float mapSlab(vec3 p, vec3 offset, vec3 halfDims, float bevel, float yaw, float pitch) {
  vec3 q = toSlabSpace(p, offset, yaw, pitch);
  return sdRoundBox(q, halfDims, bevel);
}

vec3 calcNormal(vec3 p, vec3 offset, vec3 halfDims, float bevel, float yaw, float pitch) {
  vec2 e = vec2(0.0025, 0.0);
  return normalize(vec3(
    mapSlab(p + e.xyy, offset, halfDims, bevel, yaw, pitch) - mapSlab(p - e.xyy, offset, halfDims, bevel, yaw, pitch),
    mapSlab(p + e.yxy, offset, halfDims, bevel, yaw, pitch) - mapSlab(p - e.yxy, offset, halfDims, bevel, yaw, pitch),
    mapSlab(p + e.yyx, offset, halfDims, bevel, yaw, pitch) - mapSlab(p - e.yyx, offset, halfDims, bevel, yaw, pitch)
  ));
}

// Radial golden caustic rays cast onto the matte darkroom table around the crystal slab
vec3 evalFloorCaustics(vec2 xz, vec2 center, float t, float energy, vec3 warm, vec3 mid) {
  vec2 d = xz - center;
  float dist = length(d);
  float ang = atan(d.y, d.x);

  // Anisotropic star-burst caustic fans around the perimeter of the slab
  float rays1 = pow(max(0.0, sin(ang * 5.0 + t * 0.25 + sin(dist * 3.0) * 0.8)), 4.0);
  float rays2 = pow(max(0.0, cos(ang * 8.0 - t * 0.18 + dist * 1.4)), 5.0);
  float rays3 = pow(max(0.0, sin(ang * 3.0 + 0.9 - t * 0.12)), 3.0);

  // Concentrated focal hot-spot at bottom-right (opposite upper-left tungsten key light)
  vec2 hotPos = center + vec2(0.62, 0.62);
  float hotDist = length(xz - hotPos);
  float hotSpot = exp(-hotDist * 2.8) * (0.85 + 0.35 * sin(ang * 7.0 + t * 0.4));
  float hotRays = pow(max(0.0, cos(atan(xz.y - hotPos.y, xz.x - hotPos.x) * 6.0 + t * 0.15)), 4.0)
                * exp(-hotDist * 1.85);

  float ringMask = smoothstep(0.55, 1.05, dist) * exp(-max(0.0, dist - 0.85) * 1.15);
  float rayIntensity = (rays1 * 0.48 + rays2 * 0.32 + rays3 * 0.22) * ringMask;

  vec3 c = mid * (rayIntensity * 0.45) + warm * (rayIntensity * 0.55 + hotSpot * 0.72 + hotRays * 0.58);
  return c * (0.9 + energy * 0.45);
}

// Warm darkroom studio environment reflection (soft tungsten key + bronze rim, zero neon)
vec3 sampleDarkroomEnv(vec3 dir, vec3 warm, vec3 mid, vec3 deep) {
  vec3 keyDir = normalize(vec3(-0.62, 0.72, 0.48));
  vec3 rimDir = normalize(vec3(0.74, 0.38, -0.52));
  vec3 backDir = normalize(vec3(0.15, 0.85, -0.50));

  float key = pow(max(dot(dir, keyDir), 0.0), 10.0);
  float keySpec = pow(max(dot(dir, keyDir), 0.0), 64.0);
  float rim = pow(max(dot(dir, rimDir), 0.0), 8.0);
  float rimSpec = pow(max(dot(dir, rimDir), 0.0), 48.0);
  float topSheen = pow(max(dot(dir, backDir), 0.0), 6.0);

  // Subtle warm champagne-ivory highlight + soft slate-pearl edge
  vec3 champagne = vec3(0.98, 0.91, 0.80);
  vec3 env = deep * 0.28;
  env += mid * (key * 0.75 + rim * 0.55 + topSheen * 0.25);
  env += warm * (key * 0.45 + rimSpec * 0.75);
  env += champagne * (keySpec * 1.35 + rimSpec * 0.35);
  return env;
}

vec3 evalScene(vec2 uv) {
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 ndc = (uv * 2.0 - 1.0) * vec2(aspect, 1.0);

  // Layer 0: Matte espresso-obsidian darkroom backdrop + diagonal tungsten key light
  vec3 obsidian = vec3(0.055, 0.043, 0.035);
  float keyGrad = exp(-length((uv - vec2(0.14, 0.88)) * vec2(aspect * 0.65, 1.0)) * 1.35);
  float warmFloor = exp(-length((uv - vec2(0.55, 0.24)) * vec2(aspect * 0.75, 1.0)) * 1.6);
  vec3 bg = obsidian + uPaletteDeep * (keyGrad * 1.25) + uPaletteMid * (warmFloor * 0.14);

  // Post-upload studio aura rendered cleanly in shader
  if (uHasPhoto > 0.5 && uReveal > 0.99) {
    vec2 c = (uv - 0.5) * vec2(aspect, 1.0);
    float auraDist = length(c * 0.92);
    float auraEnv = exp(-auraDist * 1.25);
    float breathe = 0.88 + 0.12 * sin(uTime * 0.65) + uStemRms.x * 0.22;
    vec3 aura = mix(uPaletteDeep, uPaletteMid, 0.42) * auraEnv * 0.46 * breathe
              + uPaletteWarm * exp(-auraDist * 2.2) * (0.14 + uStemRms.y * 0.16);
    float grain = (hash12(gl_FragCoord.xy + fract(uTime * 0.37) * 97.0) - 0.5) * 0.032;
    return clamp(bg + aura + grain, 0.0, 1.0);
  }

  // Smoothly dim the 3D crystal prism during Act 3 (Chladni chamber) and Act 5 (Open Chamber)
  float act3Fade = 1.0 - smoothstep(0.36, 0.45, uScrollProgress) * (1.0 - smoothstep(0.64, 0.72, uScrollProgress));
  float act5Fade = 1.0 - smoothstep(0.80, 0.92, uScrollProgress) * 0.72;
  float prismVisibility = clamp(act3Fade * act5Fade, 0.0, 1.0);

  vec3 col = bg;

  if (prismVisibility > 0.01) {
    // Camera setup: elevated 3/4 optical bench perspective looking down at the crystal slab
    float isMobile = aspect < 0.85 ? 1.0 : 0.0;
    vec2 ptr = (uPointer - 0.5) * 2.0;

    // Position slab cleanly per act:
    // Act 1: centered slightly below headline; Act 2: shifted right; Act 4: shifted right
    float act2Shift = smoothstep(0.10, 0.26, uScrollProgress) * (1.0 - smoothstep(0.38, 0.46, uScrollProgress));
    float act4Shift = smoothstep(0.64, 0.74, uScrollProgress) * (1.0 - smoothstep(0.84, 0.92, uScrollProgress));
    float shiftX = (1.0 - isMobile) * (act2Shift * 0.78 + act4Shift * 0.68);
    float shiftY = isMobile > 0.5 ? -0.14 : -0.18 + act2Shift * 0.16 + act4Shift * 0.18;

    vec3 ro = vec3(ptr.x * 0.14, 1.95 - ptr.y * 0.10, 2.75 + isMobile * 0.65);
    vec3 ta = vec3(0.0, -0.18, 0.0);
    vec3 ww = normalize(ta - ro);
    vec3 uu = normalize(cross(ww, vec3(0.0, 1.0, 0.0)));
    vec3 vv = cross(uu, ww);
    vec3 rd = normalize(ndc.x * uu + ndc.y * vv + 1.85 * ww);

    vec3 slabOffset = vec3(shiftX, shiftY, 0.0);
    float yaw = 0.785 + sin(uTime * 0.22) * 0.06 + uScrollProgress * 1.1 + ptr.x * 0.18;
    float pitch = 0.04 * cos(uTime * 0.28) + ptr.y * 0.10;
    vec3 halfDims = vec3(0.68, 0.22, 0.68);
    float bevel = 0.18;

    float audioEnergy = dot(uStemRms, vec4(0.45)) + uPointerDown * 0.35;

    // 1. Intersect matte darkroom table plane at y = -0.58 for cast shadow + radial golden caustics
    float floorY = -0.58;
    vec3 sceneCol = bg;
    if (rd.y < -0.001) {
      float tFloor = (floorY - ro.y) / rd.y;
      if (tFloor > 0.0 && tFloor < 18.0) {
        vec3 fp = ro + rd * tFloor;
        // Soft directional shadow cast toward bottom-right
        vec2 shOff = fp.xz - (slabOffset.xz + vec2(0.28, 0.26));
        float shDist = length(shOff);
        float castShadow = exp(-shDist * shDist * 0.85) * 0.62;
        sceneCol *= (1.0 - castShadow);

        // Radial golden caustic rays spilling across the darkroom table
        vec3 caustics = evalFloorCaustics(fp.xz, slabOffset.xz, uTime, audioEnergy, uPaletteWarm, uPaletteMid);
        sceneCol += caustics * prismVisibility;
      }
    }

    // 2. Sphere-trace the 3D beveled crystal squircle slab (28 steps)
    float tHit = 0.0;
    bool hit = false;
    for (int i = 0; i < 28; i++) {
      vec3 p = ro + rd * tHit;
      float d = mapSlab(p, slabOffset, halfDims, bevel, yaw, pitch);
      if (d < 0.0025) {
        hit = true;
        break;
      }
      tHit += d;
      if (tHit > 9.0) break;
    }

    if (hit) {
      vec3 p = ro + rd * tHit;
      vec3 n = calcNormal(p, slabOffset, halfDims, bevel, yaw, pitch);
      vec3 v = -rd;
      float ndv = max(dot(n, v), 0.0);
      float fresnel = pow(1.0 - ndv, 3.2);

      // Refracted view ray through smoked amber-obsidian glass onto the floor/interior
      vec3 refrDir = refract(rd, n, 1.0 / 1.52);
      vec3 glassBase = vec3(0.075, 0.056, 0.042);

      // Internal refracted floor caustics + depth glow
      if (refrDir.y < -0.001) {
        float tIn = (floorY - p.y) / refrDir.y;
        vec3 fpIn = p + refrDir * clamp(tIn, 0.0, 4.0);
        vec3 innerCaust = evalFloorCaustics(fpIn.xz, slabOffset.xz, uTime * 1.1, audioEnergy, uPaletteWarm, uPaletteMid);
        glassBase += innerCaust * 0.78;
      }

      // Act 2 internal warm dichroic ribbons inside the crystal slab
      float act2W = smoothstep(0.12, 0.24, uScrollProgress) * (1.0 - smoothstep(0.38, 0.46, uScrollProgress));
      if (act2W > 0.001) {
        vec3 q = toSlabSpace(p, slabOffset, yaw, pitch);
        float wave = sin(q.x * 4.2 + uTime * 0.7) * 0.14;
        float r1 = exp(-abs(q.z - 0.34 + wave) * 9.0);
        float r2 = exp(-abs(q.z - 0.05 - wave * 0.8) * 9.0);
        float r3 = exp(-abs(q.z + 0.28 + wave * 0.7) * 9.0);
        glassBase += (uPaletteMid * r1 * 0.75 + uPaletteWarm * r2 * 0.95 + vec3(0.55, 0.62, 0.70) * r3 * 0.65) * act2W;
      }

      // Subtle warm internal edge thickness & bevel catchlights (champagne / copper, NO neon green)
      vec3 reflDir = reflect(rd, n);
      vec3 envRefl = sampleDarkroomEnv(reflDir, uPaletteWarm, uPaletteMid, uPaletteDeep);

      // Crisp bevel edge highlight where normal transitions from top face to side walls
      float bevelMask = smoothstep(0.18, 0.82, 1.0 - abs(n.y));
      vec3 keyLightDir = normalize(vec3(-0.62, 0.72, 0.48));
      vec3 rimLightDir = normalize(vec3(0.70, 0.30, 0.64));
      float spec1 = pow(max(dot(reflect(-keyLightDir, n), v), 0.0), 72.0);
      float spec2 = pow(max(dot(reflect(-rimLightDir, n), v), 0.0), 40.0);

      // Very subtle warm-to-cool optical prism glints only along sharp bevel highlights
      vec3 subtleDisp = vec3(1.06, 0.98, 0.90) * spec1 + vec3(0.95, 0.82, 0.65) * spec2;
      if (uLensMode >= 1.5) {
        subtleDisp += vec3(0.75, 0.85, 0.98) * bevelMask * fresnel * 0.25;
      } else if (uLensMode > 0.5) {
        glassBase *= vec3(0.84, 0.86, 1.04);
      }

      vec3 glassCol = mix(glassBase, envRefl, clamp(0.14 + fresnel * 0.82, 0.0, 0.95));
      glassCol += uPaletteWarm * bevelMask * (0.18 + fresnel * 0.34);
      glassCol += subtleDisp * 1.15;

      // Soft bottom-edge internal amber bounce light
      float bottomBounce = smoothstep(0.05, -0.32, p.y - slabOffset.y);
      glassCol += uPaletteWarm * bottomBounce * (0.28 + audioEnergy * 0.22);

      sceneCol = mix(sceneCol, glassCol, prismVisibility);
    }

    col = sceneCol;
  }

  // 680ms Radial Iris-Shockwave Reveal into User's Photo (uReveal: 0 -> 1)
  if (uReveal > 0.001 && uReveal < 1.0) {
    float ease = 1.0 - pow(1.0 - uReveal, 3.0);
    float rWave = ease * 1.55;
    float distCenter = length(ndc * 0.5);
    float ring = exp(-abs(distCenter - rWave) * 26.0) * (1.0 - uReveal * 0.5);
    col += uPaletteWarm * ring * 1.1;
  }

  // Single 3.2% film grain pass
  float grain = (hash12(gl_FragCoord.xy + fract(uTime * 0.41) * 113.0) - 0.5) * 0.032;
  return clamp(col + grain, 0.0, 1.0);
}
`;

const FRAG_300 = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
${FRAG_BODY}
void main() {
  fragColor = vec4(evalScene(vUv), 1.0);
}`;

const FRAG_100 = `precision highp float;
varying vec2 vUv;
${FRAG_BODY}
void main() {
  gl_FragColor = vec4(evalScene(vUv), 1.0);
}`;

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

export function DarkroomPrismCanvas({
  mode,
  scrollProgressRef,
  pointerRef,
  getStemRms,
  lens,
  palette,
  revealStartMs,
  hasPhoto,
  prefersReducedMotion,
}: DarkroomPrismCanvasProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({
    mode,
    lens,
    palette,
    revealStartMs,
    hasPhoto,
    prefersReducedMotion,
    getStemRms,
  });
  propsRef.current = {
    mode,
    lens,
    palette,
    revealStartMs,
    hasPhoto,
    prefersReducedMotion,
    getStemRms,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const opts: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    };

    let gl: WebGL2RenderingContext | WebGLRenderingContext | null = null;
    let isWebGL2 = false;
    let ctx2d: CanvasRenderingContext2D | null = null;
    let program: WebGLProgram | null = null;
    let quadVbo: WebGLBuffer | null = null;
    let restoreAttempts = 0;

    let uniforms: Record<string, WebGLUniformLocation | null> = {};

    const initGl = (): boolean => {
      const gl2 = canvas.getContext('webgl2', opts);
      if (gl2) {
        const prog = createProgram(gl2, VERT_300, FRAG_300);
        if (prog) {
          gl = gl2;
          isWebGL2 = true;
          program = prog;
        }
      }
      if (!gl || !program) {
        const gl1 = canvas.getContext('webgl', opts);
        if (gl1) {
          const prog = createProgram(gl1, VERT_100, FRAG_100);
          if (prog) {
            gl = gl1;
            isWebGL2 = false;
            program = prog;
            quadVbo = gl1.createBuffer();
            gl1.bindBuffer(gl1.ARRAY_BUFFER, quadVbo);
            gl1.bufferData(
              gl1.ARRAY_BUFFER,
              new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
              gl1.STATIC_DRAW
            );
          }
        }
      }
      if (!gl || !program) {
        ctx2d = canvas.getContext('2d');
        return false;
      }

      const names = [
        'uTime',
        'uResolution',
        'uScrollProgress',
        'uActIndex',
        'uPointer',
        'uPointerDown',
        'uStemRms',
        'uLensMode',
        'uReveal',
        'uPaletteWarm',
        'uPaletteMid',
        'uPaletteDeep',
        'uHasPhoto',
      ];
      uniforms = {};
      for (const name of names) {
        uniforms[name] = gl.getUniformLocation(program, name);
      }
      return true;
    };

    initGl();

    const isTouch =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches ||
        (navigator.maxTouchPoints ?? 0) > 0);

    let dynamicScale = 1.0;
    let emaFrameMs = 16.0;
    let slowFrames = 0;
    let fastFrames = 0;

    const resize = (): void => {
      const dpr = Math.min(window.devicePixelRatio || 1, isTouch ? 1.5 : 1.5);
      const baseScale = isTouch ? dpr * 0.55 : Math.min(dpr, 1.0);
      const finalScale = Math.max(0.45, baseScale * dynamicScale);
      const w = Math.max(1, Math.floor(window.innerWidth * finalScale));
      const h = Math.max(1, Math.floor(window.innerHeight * finalScale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };
    resize();

    let smoothScroll = scrollProgressRef.current;
    let smoothPtrX = 0.5;
    let smoothPtrY = 0.5;
    let smoothPtrDown = 0;
    let rafId = 0;
    const startTime = performance.now();
    let lastTime = startTime;
    let isHidden = document.hidden;

    const render2dFallback = (t: number): void => {
      if (!ctx2d) return;
      const w = canvas.width;
      const h = canvas.height;
      const { palette: pal } = propsRef.current;
      ctx2d.fillStyle = '#0E0B09';
      ctx2d.fillRect(0, 0, w, h);

      const g1 = ctx2d.createRadialGradient(
        w * 0.2,
        h * 0.16,
        10,
        w * 0.2,
        h * 0.16,
        Math.max(w, h) * 0.72
      );
      g1.addColorStop(
        0,
        `rgba(${Math.round(pal.mid[0] * 255)}, ${Math.round(pal.mid[1] * 255)}, ${Math.round(pal.mid[2] * 255)}, 0.26)`
      );
      g1.addColorStop(1, 'rgba(14, 11, 9, 0)');
      ctx2d.fillStyle = g1;
      ctx2d.fillRect(0, 0, w, h);

      const cx = w * (0.5 + 0.04 * Math.sin(t * 0.4));
      const cy = h * (0.5 + 0.03 * Math.cos(t * 0.35));
      const g2 = ctx2d.createRadialGradient(cx, cy, 4, cx, cy, Math.min(w, h) * 0.38);
      g2.addColorStop(
        0,
        `rgba(${Math.round(pal.warm[0] * 255)}, ${Math.round(pal.warm[1] * 255)}, ${Math.round(pal.warm[2] * 255)}, 0.24)`
      );
      g2.addColorStop(1, 'rgba(14, 11, 9, 0)');
      ctx2d.fillStyle = g2;
      ctx2d.fillRect(0, 0, w, h);
    };

    const drawFrame = (now: number): void => {
      const dt = Math.min(100, Math.max(1, now - lastTime));
      lastTime = now;

      emaFrameMs = emaFrameMs * 0.9 + dt * 0.1;
      if (emaFrameMs > 22) {
        slowFrames += 1;
        fastFrames = 0;
        if (slowFrames >= 20 && dynamicScale > 0.45) {
          dynamicScale = Math.max(0.45, dynamicScale * 0.85);
          slowFrames = 0;
          resize();
        }
      } else if (emaFrameMs < 14) {
        fastFrames += 1;
        slowFrames = 0;
        if (fastFrames >= 90 && dynamicScale < 1.0) {
          dynamicScale = Math.min(1.0, dynamicScale * 1.05);
          fastFrames = 0;
          resize();
        }
      }

      const {
        lens: curLens,
        palette: pal,
        revealStartMs: revStart,
        hasPhoto: curHasPhoto,
        prefersReducedMotion: reduced,
        getStemRms: readRms,
      } = propsRef.current;

      const t = reduced ? 0.0 : ((now - startTime) * 0.001) % 3600;
      const targetScroll = scrollProgressRef.current;
      smoothScroll += (targetScroll - smoothScroll) * (reduced ? 1 : 0.14);

      const pTarget = pointerRef.current;
      smoothPtrX += (pTarget.x - smoothPtrX) * 0.14;
      smoothPtrY += (pTarget.y - smoothPtrY) * 0.14;
      smoothPtrDown += (pTarget.down - smoothPtrDown) * 0.18;

      let uReveal = 0;
      if (curHasPhoto) {
        if (revStart === null || reduced) {
          uReveal = 1;
        } else {
          uReveal = Math.min(1, Math.max(0, (now - revStart) / REVEAL_DURATION_MS));
        }
      }

      if (!gl || !program) {
        render2dFallback(t);
      } else {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(program);

        const act = computeActState(smoothScroll);
        const rms = readRms();

        gl.uniform1f(uniforms.uTime ?? null, t);
        gl.uniform2f(uniforms.uResolution ?? null, canvas.width, canvas.height);
        gl.uniform1f(uniforms.uScrollProgress ?? null, smoothScroll);
        gl.uniform1f(uniforms.uActIndex ?? null, act.actIndex);
        gl.uniform2f(uniforms.uPointer ?? null, smoothPtrX, 1.0 - smoothPtrY);
        gl.uniform1f(uniforms.uPointerDown ?? null, smoothPtrDown);
        gl.uniform4f(uniforms.uStemRms ?? null, rms[0], rms[1], rms[2], rms[3]);
        gl.uniform1f(uniforms.uLensMode ?? null, lensToIndex(curLens));
        gl.uniform1f(uniforms.uReveal ?? null, uReveal);
        gl.uniform3f(uniforms.uPaletteWarm ?? null, pal.warm[0], pal.warm[1], pal.warm[2]);
        gl.uniform3f(uniforms.uPaletteMid ?? null, pal.mid[0], pal.mid[1], pal.mid[2]);
        gl.uniform3f(uniforms.uPaletteDeep ?? null, pal.deep[0], pal.deep[1], pal.deep[2]);
        gl.uniform1f(uniforms.uHasPhoto ?? null, curHasPhoto ? 1.0 : 0.0);

        if (isWebGL2) {
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        } else if (quadVbo) {
          const loc = gl.getAttribLocation(program, 'aPos');
          gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }

      if (!reduced && !isHidden) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const startLoop = (): void => {
      window.cancelAnimationFrame(rafId);
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    const onVisibilityChange = (): void => {
      isHidden = document.hidden;
      if (isHidden) {
        window.cancelAnimationFrame(rafId);
      } else {
        startLoop();
      }
    };

    const onContextLost = (e: Event): void => {
      e.preventDefault();
      window.cancelAnimationFrame(rafId);
      gl = null;
      program = null;
      ctx2d = canvas.getContext('2d');
      render2dFallback(0);
    };

    const onContextRestored = (): void => {
      restoreAttempts += 1;
      if (restoreAttempts <= 2 && initGl()) {
        startLoop();
      }
    };

    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);

    startLoop();

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      if (gl && program) {
        gl.deleteProgram(program);
      }
      if (gl && quadVbo) {
        gl.deleteBuffer(quadVbo);
      }
    };
  }, [pointerRef, scrollProgressRef]);

  return (
    <canvas
      ref={canvasRef}
      className="dk-prism-canvas"
      aria-hidden="true"
    />
  );
}
