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

/**
 * Physically-based WebGL2/1 raymarched smoked-crystal squircle slab:
 * - True flat-topped chamfered rounded-square optical prism (not a rounded box pillow)
 * - Fast bounding-sphere early exit so empty background/table pixels pay zero march steps
 * - Two-interface optical refraction (IOR 1.52) with inner bottom/wall TIR reflections
 * - Elongated studio softbox strip reflections along bevel facets + subtle warm dispersion
 * - Motion-video internal golden caustic ribbons (Act 2) & concentric Chladni ripples (audio)
 * - Directional darkroom cast shadow + finely striated golden caustic rays & bottom-right hot-spot
 */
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

// Smooth squircle 2D distance (rounded square with generous optical corner arcs)
float sdSquircle2D(vec2 p, float halfW, float r) {
  vec2 q = abs(p) - (halfW - r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// Chunky precision-cut smoked-crystal optical slab SDF (matches Reference Image 1 proportions):
// Flat polished optical top & bottom faces, generous bevel shoulder, substantial transparent vertical walls
float sdCrystalSlabLocal(vec3 q) {
  const float halfW = 0.61;
  const float cornerR = 0.24;
  const float halfH = 0.215;
  const float topChamfer = 0.088;
  const float botChamfer = 0.064;

  float dXY = sdSquircle2D(q.xz, halfW, cornerR);
  float dTop = q.y - halfH;
  float dBot = -q.y - halfH;

  float dBevelTop = (dXY + (q.y - (halfH - topChamfer))) * 0.70710678;
  float dBevelBot = (dXY + (-q.y - (halfH - botChamfer))) * 0.70710678;
  float dShoulder = (dXY * 0.88 + (q.y - (halfH - topChamfer * 0.42)) * 0.475);

  float d = max(dTop, dBot);
  float k1 = 0.011;
  float h1 = clamp(0.5 - 0.5 * (dXY - d) / k1, 0.0, 1.0);
  d = mix(dXY, d, h1) + k1 * h1 * (1.0 - h1);

  float k2 = 0.013;
  float dB = max(dBevelTop, dBevelBot);
  float h2 = clamp(0.5 - 0.5 * (dB - d) / k2, 0.0, 1.0);
  d = mix(dB, d, h2) + k2 * h2 * (1.0 - h2);

  float k3 = 0.010;
  float h3 = clamp(0.5 - 0.5 * (dShoulder - d) / k3, 0.0, 1.0);
  d = mix(dShoulder, d, h3) + k3 * h3 * (1.0 - h3);

  return d;
}

vec3 toSlabLocal(vec3 p, vec3 offset, float yaw, float pitch, float roll) {
  vec3 q = p - offset;
  q.yz = rot2(pitch) * q.yz;
  q.xy = rot2(roll) * q.xy;
  q.xz = rot2(yaw) * q.xz;
  return q;
}

float mapSlab(vec3 p, vec3 offset, float yaw, float pitch, float roll) {
  return sdCrystalSlabLocal(toSlabLocal(p, offset, yaw, pitch, roll));
}

vec3 calcNormal(vec3 p, vec3 offset, float yaw, float pitch, float roll) {
  vec2 e = vec2(0.0014, 0.0);
  float d0 = mapSlab(p, offset, yaw, pitch, roll);
  return normalize(vec3(
    mapSlab(p + e.xyy, offset, yaw, pitch, roll) - d0,
    mapSlab(p + e.yxy, offset, yaw, pitch, roll) - d0,
    mapSlab(p + e.yyx, offset, yaw, pitch, roll) - d0
  ));
}

bool hitSphere(vec3 ro, vec3 rd, vec3 center, float radius, out float tMin, out float tMax) {
  vec3 oc = ro - center;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - radius * radius;
  float disc = b * b - c;
  if (disc < 0.0) {
    tMin = 0.0;
    tMax = 0.0;
    return false;
  }
  float s = sqrt(disc);
  tMin = max(0.0, -b - s);
  tMax = -b + s;
  return tMax > 0.0;
}

// High-contrast Leica darkroom studio environment: deep glossy obsidian base +
// crisp wet-polished softbox mirror arcs on curved crystal shoulders
vec3 evalStudioReflections(vec3 refl, vec3 warm, vec3 mid) {
  vec3 env = vec3(0.010, 0.008, 0.006);

  // 1. Primary upper-left tungsten softbox (soft warm halo + tight wet-mirror core)
  vec3 kDir = normalize(vec3(-0.66, 0.62, 0.42));
  vec3 kUp = normalize(vec3(0.45, 0.78, -0.43));
  float kAlong = smoothstep(0.16, 0.90, dot(refl, kDir));
  float kSoft = kAlong * exp(-pow(abs(dot(refl, kUp)) * 9.0, 2.0));
  float kCore = kAlong * exp(-pow(abs(dot(refl, kUp)) * 28.0, 2.0));

  // 2. Right-side champagne reflector card (clean glossy arc on front-right curved shoulder)
  vec3 rDir = normalize(vec3(0.82, 0.28, 0.49));
  vec3 rUp = normalize(vec3(0.24, -0.94, 0.24));
  float rAlong = smoothstep(0.20, 0.92, dot(refl, rDir));
  float rSoft = rAlong * exp(-pow(abs(dot(refl, rUp)) * 10.5, 2.0));
  float rCore = rAlong * exp(-pow(abs(dot(refl, rUp)) * 30.0, 2.0));

  // 3. Narrow secondary darkroom strip cutting crisp contrast on curved side walls
  vec3 vDir = normalize(vec3(0.44, 0.14, 0.88));
  vec3 vRight = normalize(vec3(0.89, 0.0, -0.45));
  float vStrip = smoothstep(0.32, 0.92, dot(refl, vDir)) * exp(-pow(abs(dot(refl, vRight)) * 22.0, 2.0));

  // 4. Subtle cool smoked-slate overhead skylight blade (authentic crystal clarity)
  vec3 sDir = normalize(vec3(-0.14, 0.94, -0.30));
  float skyBlade = smoothstep(0.50, 0.96, dot(refl, sDir)) * exp(-pow(abs(refl.x + 0.10) * 11.0, 2.0));

  // 5. Warm golden bounce rising from the floor caustic pool
  float hotBounce = pow(max(0.0, dot(refl, normalize(vec3(0.56, -0.46, 0.68)))), 12.0);
  float backRim = pow(max(0.0, dot(refl, normalize(vec3(-0.78, 0.26, -0.56)))), 26.0);

  // 6. Subtle diagonal sheen sweeping across the flat polished top glass face
  float topSheen = smoothstep(0.34, 0.96, dot(refl, normalize(vec3(-0.48, 0.82, 0.30)))) * 0.095;

  vec3 champagne = vec3(1.0, 0.93, 0.81);
  vec3 coolSlate = vec3(0.62, 0.72, 0.85);

  env += champagne * (kCore * 1.42 + rCore * 1.24 + vStrip * 0.68 + backRim * 0.62);
  env += warm * (kSoft * 0.22 + rSoft * 0.20 + hotBounce * 0.62 + topSheen * 0.32);
  env += mid * (hotBounce * 0.28 + backRim * 0.24);
  env += coolSlate * (skyBlade * 0.44 + topSheen * 0.28);
  return env;
}

// Silky, softly-feathered optical caustic ribbon (delicate structure, ZERO harsh laser needles)
float softCausticPlume(vec2 d, vec2 dir, float width, float decay, float curveAmt, float tPhase) {
  float dist = length(d);
  vec2 nd = d / max(dist, 0.0001);
  float align = dot(nd, dir);
  float side = nd.x * dir.y - nd.y * dir.x;
  float curved = side - sin(dist * 2.2 + tPhase) * curveAmt;
  float spread = width * (1.0 + dist * 0.42);
  float softEnvelope = exp(-pow(curved / (spread * 2.0), 2.0)) * 0.38;
  float silkCore = exp(-pow(curved / spread, 2.0)) * 0.62;
  return (softEnvelope + silkCore) * smoothstep(0.02, 0.58, align) * exp(-dist * decay) * smoothstep(0.03, 0.18, dist);
}

// Velvety, optically-structured golden-amber floor caustics comfortable on the eyes (Image 1 parity)
vec3 evalTableCaustics(vec2 xz, vec2 center, float yaw, float t, float energy, vec3 warm, vec3 mid) {
  vec2 d = xz - center;
  vec2 dl = rot2(yaw) * d;
  float slabFoot = sdSquircle2D(dl, 0.61, 0.24);
  float drift = sin(t * 0.24) * 0.04;

  // Soft diffused bronze aura wrapping gently outside the glass base
  float baseHalo = smoothstep(-0.10, 0.12, slabFoot) * exp(-max(0.0, slabFoot) * 2.6) * 0.11;

  // Graceful curved amber caustic ribbons fanning softly off the crystal flanks
  float flankL = softCausticPlume(d - vec2(-0.30, 0.22), normalize(vec2(-0.74, 0.67)), 0.115, 1.72, 0.075, drift) * 0.44
               + softCausticPlume(d - vec2(-0.40, 0.04), normalize(vec2(-0.90, 0.28)), 0.13, 1.95, -0.055, drift) * 0.28
               + softCausticPlume(d - vec2(-0.18, 0.34), normalize(vec2(-0.42, 0.90)), 0.12, 1.95, 0.045, drift) * 0.26;
  float flankR = softCausticPlume(d - vec2(0.40, -0.16), normalize(vec2(0.90, -0.22)), 0.12, 1.80, 0.065, drift) * 0.38
               + softCausticPlume(d - vec2(0.46, 0.10), normalize(vec2(0.94, 0.24)), 0.125, 1.66, -0.05, drift) * 0.40;

  // Primary soft golden-amber focal caustic pool at bottom-right along shadow penumbra
  vec2 hotPos = center + vec2(0.42, 0.56);
  vec2 hd = xz - hotPos;
  float hDist = length(hd);

  // Silky radiating caustic petals (distinct glass-refracted ribbons, soft feathered edges)
  float petals = 0.0;
  petals += softCausticPlume(hd, normalize(vec2(0.95, -0.18)), 0.11, 1.82, 0.06, t * 0.18) * 0.50;
  petals += softCausticPlume(hd, normalize(vec2(0.84, 0.54)), 0.12, 1.66, -0.065, t * 0.16) * 0.56;
  petals += softCausticPlume(hd, normalize(vec2(0.32, 0.95)), 0.13, 1.78, 0.055, t * 0.20) * 0.40;
  petals += softCausticPlume(hd, normalize(vec2(-0.56, 0.83)), 0.135, 1.96, -0.055, t * 0.14) * 0.34;
  petals += softCausticPlume(hd, normalize(vec2(-0.90, -0.22)), 0.14, 2.25, 0.05, t * 0.18) * 0.26;
  petals += softCausticPlume(hd, normalize(vec2(-0.28, -0.96)), 0.13, 2.15, -0.045, t * 0.15) * 0.30;

  // Warm velvety honey-amber core bloom (rich glow, zero blinding white needle!)
  float softCore = exp(-hDist * hDist * 9.5) * 0.48 + exp(-hDist * 2.8) * 0.18;
  float honeyPin = exp(-hDist * hDist * 24.0) * 0.28;

  // Soft warm bounce pool kissing the bottom-front crystal wall
  float frontWash = exp(-length((d - vec2(0.18, 0.48)) * vec2(0.95, 1.50)) * 2.8) * 0.14;

  float energyScale = 0.94 + energy * 0.30;
  float totalSoft = baseHalo + flankL + flankR + petals + frontWash;

  vec3 honey = vec3(1.0, 0.81, 0.50);
  vec3 c = mid * (totalSoft * 0.58 + softCore * 0.34);
  c += warm * (totalSoft * 0.50 + softCore * 0.58);
  c += honey * honeyPin;

  return c * energyScale;
}

// Motion-video internal optical ribbons & concentric Chladni standing-wave ripples inside crystal
vec3 evalInternalCrystalWaves(vec3 q, float t, float act2W, float energy, vec3 warm, vec3 mid) {
  float r = length(q.xz);
  float ang = atan(q.z, q.x);
  vec3 c = vec3(0.0);

  // Subtle translucent whisper in Act 1; lush sweeping golden/copper/slate ribbons in Act 2 or audio play
  float ribbonAmt = clamp(act2W * 1.15 + energy * 0.48, 0.0, 1.0);
  if (ribbonAmt > 0.02) {
    float waveA = sin(q.x * 4.0 + t * 0.55) * 0.13;
    float waveB = cos(q.x * 3.3 - t * 0.44) * 0.11;
    float maskX = smoothstep(0.58, 0.18, abs(q.x));

    float dA = abs(q.z + waveA + 0.05);
    float dB = abs(q.z - waveB - 0.11);
    float dS = abs(q.z + waveA * 0.72 - 0.19);

    float rAmber = (exp(-dA * 12.0) * 0.56 + exp(-dA * 34.0) * 0.62) * maskX;
    float rCopper = (exp(-dB * 11.0) * 0.46 + exp(-dB * 30.0) * 0.52) * smoothstep(0.56, 0.18, abs(q.x));
    float rSlate = (exp(-dS * 14.0) * 0.44 + exp(-dS * 36.0) * 0.56) * smoothstep(0.55, 0.18, abs(q.x));

    c += warm * (rAmber * 0.76 * ribbonAmt);
    c += mid * (rCopper * 0.58 * ribbonAmt);
    c += vec3(0.58, 0.70, 0.86) * (rSlate * 0.56 * ribbonAmt);
  }

  // Concentric Chladni standing-wave ripples blooming inside the slab when playing audio or scrolling
  float rippleAmt = clamp(energy * 1.10 + act2W * 0.28, 0.0, 1.0);
  if (rippleAmt > 0.03) {
    float chladniMod = 1.0 + 0.10 * cos(ang * 4.0 + t * 0.8) + 0.05 * sin(ang * 2.0 - t * 0.5);
    float ringPhase = r * 26.0 * chladniMod - t * 2.6;
    float rings = pow(max(0.0, cos(ringPhase)), 6.0) * exp(-r * 2.6) * smoothstep(0.02, 0.08, r);
    c += mix(warm, vec3(1.0, 0.90, 0.72), 0.32) * rings * rippleAmt * 0.64;
  }

  return c;
}

// Warm matte espresso-obsidian darkroom table with soft directional shadow & velvety caustics
vec3 evalDarkroomTable(vec3 fp, vec3 slabOffset, float yaw, float t, float energy, float vis, vec3 warm, vec3 mid, vec3 deep) {
  vec2 d = fp.xz - slabOffset.xz;
  // Slightly lifted warm espresso matte bench so tonal separation feels photographic, not pitch-black
  vec3 tableBase = vec3(0.044, 0.034, 0.026);
  float keyPool = exp(-length(fp.xz - vec2(-0.85, -0.55)) * 0.42);
  vec3 col = tableBase + deep * (keyPool * 0.46);

  // Soft-penumbra cast shadow stretching down-right opposite the upper-left tungsten key
  vec2 shCenter = d - vec2(0.28, 0.30);
  float shD = sdSquircle2D(rot2(yaw) * shCenter, 0.61, 0.24);
  float castShadow = smoothstep(0.32, -0.10, shD) * 0.76;

  // Tight soft contact AO right underneath the thick crystal slab
  float aoD = sdSquircle2D(rot2(yaw) * d, 0.59, 0.22);
  float contactAo = smoothstep(0.14, -0.06, aoD) * 0.66;

  col *= (1.0 - max(castShadow, contactAo) * vis);
  col += evalTableCaustics(fp.xz, slabOffset.xz, yaw, t, energy, warm, mid) * vis;
  return col;
}

vec3 evalScene(vec2 uv) {
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 ndc = (uv * 2.0 - 1.0) * vec2(aspect, 1.0);

  // Warm espresso-obsidian matte darkroom ground (#120D0A)
  vec3 obsidian = vec3(0.040, 0.031, 0.024);

  // Soft diagonal upper-left tungsten wash matching reference Image 1
  vec2 beamOrigin = vec2(-0.04, 1.06);
  vec2 bv = (uv - beamOrigin) * vec2(aspect, 1.0);
  float beamAng = atan(bv.y, bv.x);
  float beamDist = length(bv);
  float shaft = exp(-pow((beamAng + 0.58) * 3.2, 2.0)) * exp(-beamDist * 1.12);
  float cornerKey = exp(-length((uv - vec2(0.03, 0.99)) * vec2(aspect * 0.85, 1.0)) * 1.85);

  vec3 bg = obsidian + uPaletteDeep * (cornerKey * 0.60 + shaft * 0.72) + uPaletteMid * (shaft * 0.06);

  // Gentle vignette keeping corners warm-dark rather than dead black
  float vig = 1.0 - smoothstep(0.45, 1.48, length((uv - vec2(0.47, 0.54)) * vec2(1.0, 1.0)));
  bg *= mix(0.58, 1.0, vig);

  // Post-upload studio darkroom aura (blends in cleanly once user drops a photo)
  float studioAuraMix = uHasPhoto > 0.5 ? smoothstep(0.0, 0.65, max(uReveal, 0.85)) : 0.0;
  if (uHasPhoto > 0.5 && studioAuraMix > 0.99) {
    vec2 c = (uv - 0.5) * vec2(aspect, 1.0);
    float auraDist = length(c * 0.9);
    float auraEnv = exp(-auraDist * 1.3);
    float breathe = 0.88 + 0.12 * sin(uTime * 0.6) + uStemRms.x * 0.22;
    vec3 aura = mix(uPaletteDeep, uPaletteMid, 0.38) * auraEnv * 0.42 * breathe
              + uPaletteWarm * exp(-auraDist * 2.2) * (0.12 + uStemRms.y * 0.15);
    float grain = (hash12(gl_FragCoord.xy + fract(uTime * 0.37) * 97.0) - 0.5) * 0.024;
    return clamp(bg + aura + grain, 0.0, 1.0);
  }

  // Completely fade out 3D prism during Act 3 (Chladni chamber & stem ledger) and Studio photo view
  float act3Fade = 1.0 - smoothstep(0.30, 0.37, uScrollProgress) * (1.0 - smoothstep(0.64, 0.71, uScrollProgress));
  float act5Fade = 1.0 - smoothstep(0.80, 0.91, uScrollProgress) * 0.78;
  float studioFade = 1.0 - studioAuraMix;
  float prismVis = clamp(act3Fade * act5Fade * studioFade, 0.0, 1.0);

  vec3 col = bg;

  if (prismVis > 0.008) {
    float isMobile = aspect < 0.85 ? 1.0 : 0.0;
    vec2 ptr = (uPointer - 0.5) * 2.0;

    float act2W = smoothstep(0.10, 0.24, uScrollProgress) * (1.0 - smoothstep(0.36, 0.44, uScrollProgress));
    float act4W = smoothstep(0.65, 0.74, uScrollProgress) * (1.0 - smoothstep(0.84, 0.92, uScrollProgress));

    float shiftX = (1.0 - isMobile) * (act2W * 0.82 + act4W * 0.76);
    float shiftY = isMobile > 0.5 ? -0.10 : -0.14 + act2W * 0.09 + act4W * 0.07;

    // Elevated ~38 deg 3/4 optical-bench perspective with rich crystal presence
    vec3 ro = vec3(ptr.x * 0.10, 2.05 - ptr.y * 0.08, 2.38 + isMobile * 0.82);
    vec3 ta = vec3(0.0, -0.11, 0.0);
    vec3 ww = normalize(ta - ro);
    vec3 uu = normalize(cross(ww, vec3(0.0, 1.0, 0.0)));
    vec3 vv = cross(uu, ww);
    vec3 rd = normalize(ndc.x * uu + ndc.y * vv + 2.02 * ww);

    vec3 slabOffset = vec3(shiftX, shiftY, 0.0);
    float yaw = 0.785398 + sin(uTime * 0.19) * 0.035 + uScrollProgress * 0.95 + ptr.x * 0.14;
    float pitch = 0.025 * cos(uTime * 0.23) + ptr.y * 0.07;
    float roll = 0.012 * sin(uTime * 0.17);
    float floorY = slabOffset.y - 0.232;

    float audioEnergy = dot(uStemRms, vec4(0.45)) + uPointerDown * 0.35;

    // 1. Matte darkroom table plane (soft shadow + velvety golden caustic plumes)
    vec3 sceneCol = bg;
    if (rd.y < -0.001) {
      float tFloor = (floorY - ro.y) / rd.y;
      if (tFloor > 0.0 && tFloor < 18.0) {
        vec3 fp = ro + rd * tFloor;
        vec3 tableCol = evalDarkroomTable(fp, slabOffset, yaw, uTime, audioEnergy, prismVis, uPaletteWarm, uPaletteMid, uPaletteDeep);
        float tableBlend = exp(-max(0.0, length(fp.xz - slabOffset.xz) - 1.15) * 0.78);
        sceneCol = mix(bg, tableCol, clamp(tableBlend, 0.0, 1.0));
      }
    }

    // 2. Fast bounding-sphere check before raymarching chunky crystal slab
    float tEnter, tExit;
    if (hitSphere(ro, rd, slabOffset, 1.02, tEnter, tExit)) {
      float t = tEnter;
      bool hit = false;
      for (int i = 0; i < 46; i++) {
        vec3 p = ro + rd * t;
        float d = mapSlab(p, slabOffset, yaw, pitch, roll);
        if (d < 0.0014) {
          hit = true;
          break;
        }
        t += d * 0.92;
        if (t > tExit) break;
      }

      if (hit) {
        vec3 p = ro + rd * t;
        vec3 n = calcNormal(p, slabOffset, yaw, pitch, roll);
        vec3 qHit = toSlabLocal(p, slabOffset, yaw, pitch, roll);
        vec3 v = -rd;
        float ndv = max(dot(n, v), 0.0);

        // Dielectric Fresnel for polished smoked optical glass (IOR 1.52 -> F0 = 0.043)
        float fresnel = 0.043 + (1.0 - 0.043) * pow(1.0 - ndv, 4.2);
        float topMask = smoothstep(0.90, 0.985, abs(n.y));
        float bevelMask = smoothstep(0.18, 0.72, 1.0 - abs(n.y)) * smoothstep(0.12, 0.65, abs(n.y));
        float sideMask = smoothstep(0.45, 0.08, abs(n.y));

        // Refracted ray entering the thick crystal block
        vec3 refr = refract(rd, n, 1.0 / 1.52);

        // Fast 12-step internal exit trace to reveal real thick-glass double-wall depth
        float internalDist = 0.06;
        vec3 qIn = qHit;
        for (int j = 0; j < 12; j++) {
          internalDist += 0.072;
          qIn = toSlabLocal(p + refr * internalDist, slabOffset, yaw, pitch, roll);
          if (sdCrystalSlabLocal(qIn) > 0.0) {
            break;
          }
        }

        // Deep translucent smoked-bronze Beer-Lambert absorption (clear glass, zero milky fog!)
        vec3 absorb = exp(-internalDist * vec3(1.18, 1.62, 2.45));

        // Refracted warm darkroom table visible through the thick clear crystal body
        vec3 transmitted = vec3(0.018, 0.014, 0.011);
        if (refr.y < -0.001) {
          float tTab = (floorY - p.y) / refr.y;
          vec3 fp = p + refr * clamp(tTab, 0.0, 3.6);
          vec3 rawTab = evalDarkroomTable(fp, slabOffset, yaw, uTime, audioEnergy, 1.0, uPaletteWarm, uPaletteMid, uPaletteDeep);
          transmitted = rawTab * absorb * (1.05 + topMask * 0.55);
        }

        // Subtle warm dark-bronze glass depth tint (kept rich & deep so glass looks wet, not matte!)
        vec3 bodyGradient = mix(
          vec3(0.048, 0.036, 0.028),
          vec3(0.016, 0.012, 0.009),
          smoothstep(-0.38, 0.46, qHit.x + qHit.z * 0.5)
        );
        float wallThick = 1.0 - smoothstep(0.0, 0.38, -sdSquircle2D(qHit.xz, 0.54, 0.20));

        // Visible internal refracted back/bottom edge gleaming cleanly through the thick glass block
        float rearRimXZ = exp(-abs(sdSquircle2D(qIn.xz, 0.56, 0.22)) * 68.0);
        float rearCornerWarm = smoothstep(-0.28, 0.62, qIn.x + qIn.z);
        float rearRimMask = rearRimXZ * smoothstep(-0.04, -0.20, qIn.y) * (0.42 + 0.58 * topMask);
        vec3 rearTint = mix(vec3(0.70, 0.56, 0.44), vec3(1.0, 0.84, 0.58), rearCornerWarm);

        // Warm golden internal caustic refracted near the bottom seam (keeps middle vertical glass dark & glossy!)
        float baseAmberGlow = smoothstep(-0.08, -0.215, qHit.y) * smoothstep(-0.20, 0.60, qHit.x + qHit.z);
        vec3 wallInnerCaustic = mix(uPaletteMid, uPaletteWarm, 0.58) * baseAmberGlow * sideMask * 0.52;

        // Clean glossy smoked crystal interior
        vec3 glassInterior = transmitted + bodyGradient * (0.34 + wallThick * 0.26);
        glassInterior += rearTint * rearRimMask * 0.72;
        glassInterior += wallInnerCaustic;

        // Subtle lens mood tinting
        if (uLensMode > 0.5 && uLensMode < 1.5) {
          glassInterior *= vec3(0.82, 0.87, 1.10);
        } else if (uLensMode >= 1.5) {
          glassInterior += vec3(0.45, 0.58, 0.78) * bevelMask * fresnel * 0.34;
        }

        // Motion-video internal optical ribbons + concentric Chladni ripples
        vec3 internalWaves = evalInternalCrystalWaves(mix(qHit, qIn, 0.38), uTime, act2W, audioEnergy, uPaletteWarm, uPaletteMid);
        glassInterior += internalWaves * (0.82 + topMask * 0.18);

        // High-contrast Leica darkroom wet-polished softbox reflections
        vec3 reflDir = reflect(rd, n);
        vec3 envRefl = evalStudioReflections(reflDir, uPaletteWarm, uPaletteMid);

        // Authentic Fresnel blend: clear deep center looking straight down, glossy mirror rim at grazing angles
        float reflWeight = clamp(fresnel * 0.90 + 0.03, 0.03, 0.84);
        vec3 glassCol = mix(glassInterior, envRefl, reflWeight);

        // Crisp twin diamond-cut bevel edge catchlights (wet-polished crystal definition, zero milky wash)
        float dOuterXZ = abs(sdSquircle2D(qHit.xz, 0.605, 0.236));
        float dInnerXZ = abs(sdSquircle2D(qHit.xz, 0.525, 0.200));
        float topCrownLine = exp(-abs(qHit.y - 0.205) * 130.0) * exp(-dInnerXZ * 52.0);
        float midBevelLine = exp(-abs(qHit.y - 0.122) * 110.0) * exp(-dOuterXZ * 48.0);
        float botLipLine   = exp(-abs(qHit.y + 0.168) * 90.0) * exp(-dOuterXZ * 44.0);

        vec3 champ = vec3(1.0, 0.93, 0.82);
        float rimKeyBias = 0.22 + 0.64 * max(0.0, dot(normalize(qHit.xz + 0.001), normalize(vec2(-0.78, -0.35))))
                         + 0.82 * max(0.0, dot(normalize(qHit.xz + 0.001), normalize(vec2(0.76, 0.56))));
        glassCol += champ * (topCrownLine * 0.44 + midBevelLine * 0.34) * rimKeyBias;
        glassCol += mix(uPaletteMid, uPaletteWarm, 0.55) * botLipLine * (0.24 + 0.48 * rearCornerWarm);

        // Glossy wet-crystal specular highlights on curved beveled corners
        float edgeSpecL = pow(max(dot(reflDir, normalize(vec3(-0.66, 0.62, 0.42))), 0.0), 56.0);
        float edgeSpecR = pow(max(dot(reflDir, normalize(vec3(0.82, 0.28, 0.49))), 0.0), 48.0);
        float edgeSpecBack = pow(max(dot(reflDir, normalize(vec3(-0.20, 0.86, -0.46))), 0.0), 52.0);
        glassCol += champ * (edgeSpecL * (0.56 + bevelMask * 0.94) + edgeSpecR * (0.48 + bevelMask * 0.86));
        glassCol += vec3(0.66, 0.77, 0.92) * edgeSpecBack * bevelMask * 0.50;

        // Delicate warm-amber / copper / smoked-slate chromatic prism dispersion inside front-right bevel
        float prismCorner = smoothstep(0.06, 0.56, qHit.x + qHit.z * 0.55) * bevelMask * pow(1.0 - ndv, 2.4);
        float dispBand = sin(qHit.x * 9.0 - qHit.z * 7.0) * 0.5 + 0.5;
        glassCol += vec3(0.98, 0.50, 0.18) * prismCorner * (0.30 + 0.18 * dispBand);
        glassCol += vec3(0.42, 0.64, 0.94) * pow(prismCorner, 1.5) * (0.34 + 0.18 * (1.0 - dispBand));

        // Soft golden internal caustic pool kissing the lowest right crystal foot
        float hotEdge = exp(-length(qHit.xz - vec2(0.28, 0.42)) * 3.4) * smoothstep(-0.08, -0.215, qHit.y);
        glassCol += vec3(0.98, 0.76, 0.44) * hotEdge * (0.48 + audioEnergy * 0.20);

        sceneCol = mix(sceneCol, glassCol, prismVis);
      }
    }

    col = sceneCol;
  }

  // 680ms Radial Iris-Shockwave Reveal into User's Photo
  if (uReveal > 0.001 && uReveal < 1.0) {
    float ease = 1.0 - pow(1.0 - uReveal, 3.0);
    float rWave = ease * 1.55;
    float distCenter = length(ndc * 0.5);
    float ring = exp(-abs(distCenter - rWave) * 24.0) * (1.0 - uReveal * 0.5);
    col += uPaletteWarm * ring * 0.85;
  }

  // Soft filmic shoulder keeping bright champagne highlights velvety, creamy & gentle on the eyes
  col = (col * (2.25 * col + 0.05)) / (col * (2.35 * col + 0.68) + 0.16);
  col = min(col, vec3(0.94, 0.90, 0.84));

  // Subtle darkroom film grain
  float grain = (hash12(gl_FragCoord.xy + fract(uTime * 0.41) * 113.0) - 0.5) * 0.022;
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

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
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

    const isSoftwareGl = detectSoftwareGl();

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
      const dpr = Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1.0 : 1.75);
      const baseScale = isSoftwareGl
        ? 0.72
        : isTouch
          ? dpr * 0.65
          : Math.min(dpr, 1.35);
      const finalScale = Math.max(0.5, baseScale * dynamicScale);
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
    let timerId = 0;
    const startTime = performance.now();
    let lastTime = startTime;
    let isHidden = document.hidden;

    const scheduleNext = (cb: (now: number) => void): void => {
      if (isSoftwareGl && gl && 'fenceSync' in gl) {
        const gl2 = gl as WebGL2RenderingContext;
        const sync = gl2.fenceSync(gl2.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl2.flush();
        const poll = (): void => {
          const state = sync ? gl2.getSyncParameter(sync, gl2.SYNC_STATUS) : gl2.SIGNALED;
          if (sync && state === gl2.UNSIGNALED) {
            timerId = window.setTimeout(poll, 10);
          } else {
            if (sync) gl2.deleteSync(sync);
            timerId = window.setTimeout(() => {
              rafId = window.requestAnimationFrame(cb);
            }, 120);
          }
        };
        timerId = window.setTimeout(poll, 10);
      } else {
        rafId = window.requestAnimationFrame(cb);
      }
    };

    const render2dFallback = (t: number): void => {
      if (!ctx2d) return;
      const w = canvas.width;
      const h = canvas.height;
      const { palette: pal } = propsRef.current;
      ctx2d.fillStyle = '#0E0B09';
      ctx2d.fillRect(0, 0, w, h);

      const g1 = ctx2d.createRadialGradient(
        w * 0.16,
        h * 0.12,
        10,
        w * 0.16,
        h * 0.12,
        Math.max(w, h) * 0.72
      );
      g1.addColorStop(
        0,
        `rgba(${Math.round(pal.mid[0] * 255)}, ${Math.round(pal.mid[1] * 255)}, ${Math.round(pal.mid[2] * 255)}, 0.24)`
      );
      g1.addColorStop(1, 'rgba(14, 11, 9, 0)');
      ctx2d.fillStyle = g1;
      ctx2d.fillRect(0, 0, w, h);

      const cx = w * (0.5 + 0.03 * Math.sin(t * 0.4));
      const cy = h * (0.5 + 0.02 * Math.cos(t * 0.35));
      const g2 = ctx2d.createRadialGradient(cx, cy, 4, cx, cy, Math.min(w, h) * 0.38);
      g2.addColorStop(
        0,
        `rgba(${Math.round(pal.warm[0] * 255)}, ${Math.round(pal.warm[1] * 255)}, ${Math.round(pal.warm[2] * 255)}, 0.22)`
      );
      g2.addColorStop(1, 'rgba(14, 11, 9, 0)');
      ctx2d.fillStyle = g2;
      ctx2d.fillRect(0, 0, w, h);
    };

    const drawFrame = (now: number): void => {
      const dt = Math.min(100, Math.max(1, now - lastTime));
      lastTime = now;

      if (!isSoftwareGl) {
        emaFrameMs = emaFrameMs * 0.9 + dt * 0.1;
        if (emaFrameMs > 24) {
          slowFrames += 1;
          fastFrames = 0;
          if (slowFrames >= 24 && dynamicScale > 0.55) {
            dynamicScale = Math.max(0.55, dynamicScale * 0.85);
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
      }

      const {
        mode: curMode,
        lens: curLens,
        palette: pal,
        revealStartMs: revStart,
        hasPhoto: curHasPhoto,
        prefersReducedMotion: reduced,
        getStemRms: readRms,
      } = propsRef.current;

      const t = reduced ? 0.0 : ((now - startTime) * 0.001) % 3600;
      const targetScroll = scrollProgressRef.current;
      smoothScroll += (targetScroll - smoothScroll) * (reduced || isSoftwareGl ? 0.85 : 0.14);

      const pTarget = pointerRef.current;
      smoothPtrX += (pTarget.x - smoothPtrX) * 0.16;
      smoothPtrY += (pTarget.y - smoothPtrY) * 0.16;
      smoothPtrDown += (pTarget.down - smoothPtrDown) * 0.2;

      const inStudio = curMode === 'studio' && curHasPhoto;
      let uReveal = 0;
      if (inStudio) {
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
        gl.uniform1f(uniforms.uHasPhoto ?? null, inStudio ? 1.0 : 0.0);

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
        scheduleNext(drawFrame);
      }
    };

    const startLoop = (): void => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    const onVisibilityChange = (): void => {
      isHidden = document.hidden;
      if (isHidden) {
        window.cancelAnimationFrame(rafId);
        window.clearTimeout(timerId);
      } else {
        startLoop();
      }
    };

    const onContextLost = (e: Event): void => {
      e.preventDefault();
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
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
      window.clearTimeout(timerId);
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
      data-testid="prism-canvas"
      aria-hidden="true"
    />
  );
}
