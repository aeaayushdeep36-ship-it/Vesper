/**
 * Single-pass GLSL shaders for Vesper's Optical Acoustic Slab.
 * Designed for locked 60fps on mobile GPUs (highp positions/UVs, zero multi-pass FBO bloat).
 */

export const IDLE_APERTURE_VERTEX = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const IDLE_APERTURE_FRAGMENT = `
precision highp float;
varying vec2 vUv;
uniform float uTime;
uniform float uAspect;
uniform vec2 uPointer;
uniform vec3 uAccent;
uniform float uScroll;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

void main() {
  vec2 uv = (vUv - 0.5) * vec2(uAspect, 1.0);
  // Subtle perspective parallax from pointer & scroll
  uv -= uPointer * 0.045;
  float scrollTilt = uScroll * 0.25;
  uv.y += scrollTilt * 0.08;

  float r = length(uv);
  float angle = atan(uv.y, uv.x);

  // Obsidian darkroom void
  vec3 col = vec3(0.031, 0.031, 0.042);

  // Soft volumetric tungsten + cyan optical light field
  vec2 warmPos = vec2(sin(uTime * 0.45) * 0.14, cos(uTime * 0.35) * 0.09);
  vec2 coolPos = -warmPos * 1.15;
  float warmGlow = exp(-length(uv - warmPos) * 2.8);
  float coolGlow = exp(-length(uv - coolPos) * 3.1);
  col += uAccent * warmGlow * 0.22;
  col += vec3(0.32, 0.48, 0.68) * coolGlow * 0.14;

  // Breathing Fresnel optical aperture ring (harmonic wave perturbation)
  float wave = sin(angle * 6.0 + uTime * 1.1) * 0.008 + cos(angle * 11.0 - uTime * 0.7) * 0.004;
  float ringRadius = 0.27 + wave + uScroll * 0.05;
  float ringDist = abs(r - ringRadius);
  float ringCore = smoothstep(0.0045, 0.0, ringDist);
  float ringHalo = exp(-ringDist * 26.0) * 0.42;

  // Outer precision rangefinder ring
  float outerDist = abs(r - (0.37 + uScroll * 0.06));
  float outerRing = smoothstep(0.0022, 0.0, outerDist) * 0.35;

  // Inner glass lens caustic rim
  float innerDist = abs(r - 0.16);
  float innerRing = smoothstep(0.0028, 0.0, innerDist) * 0.28;

  // 24 radial acoustic ticks around outer aperture
  float tickSector = abs(fract((angle / 6.2831853 + 0.5) * 24.0) - 0.5);
  float tickMask = smoothstep(0.06, 0.01, tickSector) *
    smoothstep(0.355, 0.362, r) * smoothstep(0.395, 0.388, r);

  // Sweeping optical hairline
  float sweepX = sin(uTime * 0.42) * 0.36;
  float sweepLine = exp(-abs(uv.x - sweepX) * 140.0) * smoothstep(0.45, 0.15, abs(uv.y)) * 0.28;

  col += mix(vec3(0.96, 0.94, 0.91), uAccent, 0.55) * (ringCore * 0.85 + ringHalo);
  col += vec3(0.96, 0.94, 0.91) * (outerRing + innerRing + tickMask * 0.45 + sweepLine);

  // Anti-banding fine darkroom film grain
  float grain = (hash(vUv * 512.0 + fract(uTime)) - 0.5) * 0.024;
  col += grain;

  gl_FragColor = vec4(col, 1.0);
}
`;

export const SLAB_VERTEX = `
precision highp float;
attribute vec3 aPos;
attribute vec2 aUv;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform sampler2D uHeightMap;
uniform float uDisplaceStrength;
uniform float uLayerMode; // 0 = sub, 1 = chord (photo), 2 = air (edge glass)
uniform float uAudioAmp;

varying vec2 vUv;
varying float vHeight;
varying float vEdge;
varying vec3 vWorldPos;
varying vec3 vNormal;

void main() {
  vUv = aUv;
  vec4 data = texture2D(uHeightMap, aUv);
  float lum = data.r;
  float edge = data.b;

  float disp = 0.0;
  if (uLayerMode < 0.5) {
    // SUB layer: deep shadow bass contours
    disp = (1.0 - lum) * 0.11 * uDisplaceStrength * (1.0 + uAudioAmp * 0.35);
  } else if (uLayerMode < 1.5) {
    // CHORD primary photo slab: luminance + edge relief
    disp = (lum * 0.13 + edge * 0.09) * uDisplaceStrength * (1.0 + uAudioAmp * 0.25);
  } else {
    // AIR layer: sharp Sobel edge filaments lifted in Z
    disp = edge * 0.18 * uDisplaceStrength * (1.0 + uAudioAmp * 0.45);
  }

  vHeight = lum;
  vEdge = edge;

  // Approximate finite-difference normal from height texture for crisp Fresnel rim
  float texel = 1.0 / 96.0;
  float hL = texture2D(uHeightMap, aUv - vec2(texel, 0.0)).r;
  float hR = texture2D(uHeightMap, aUv + vec2(texel, 0.0)).r;
  float hD = texture2D(uHeightMap, aUv + vec2(0.0, texel)).r;
  float hU = texture2D(uHeightMap, aUv - vec2(0.0, texel)).r;
  vec3 localN = normalize(vec3((hL - hR) * 2.2, (hD - hU) * 2.2, 1.0));

  vec3 displaced = vec3(aPos.x, aPos.y, aPos.z + disp);
  vec4 world = uModel * vec4(displaced, 1.0);
  vWorldPos = world.xyz;
  vNormal = normalize((uModel * vec4(localN, 0.0)).xyz);

  gl_Position = uViewProj * world;
}
`;

export const SLAB_FRAGMENT = `
precision highp float;

uniform sampler2D uPhotoTex;
uniform sampler2D uHeightMap;
uniform vec3 uCameraPos;
uniform vec3 uAccent;
uniform float uPlayhead;
uniform float uIsPlaying;
uniform float uLayerMode; // 0 = sub, 1 = chord (photo), 2 = air
uniform float uOpacity;
uniform float uMuted;
uniform float uTime;
uniform vec2 uRippleUv;
uniform float uRippleAge;

varying vec2 vUv;
varying float vHeight;
varying float vEdge;
varying vec3 vWorldPos;
varying vec3 vNormal;

void main() {
  vec4 photo = texture2D(uPhotoTex, vUv);
  vec3 V = normalize(uCameraPos - vWorldPos);
  float ndotv = clamp(dot(normalize(vNormal), V), 0.0, 1.0);
  float fresnel = pow(1.0 - ndotv, 2.8);

  // Subtle darkroom border frame
  vec2 borderDist = min(vUv, 1.0 - vUv);
  float edgeFrame = 1.0 - smoothstep(0.003, 0.009, min(borderDist.x, borderDist.y));

  // Volumetric 24-slice playhead sweep beam
  float scanDist = abs(vUv.x - uPlayhead);
  float scanBeam = exp(-scanDist * 42.0) * (0.28 + 0.52 * uIsPlaying);
  float scanCore = smoothstep(0.0045, 0.0, scanDist) * (0.45 + 0.55 * uIsPlaying);

  // Touch-to-Hear GPU sonar ripple radiating from tapped UV
  float rippleDist = length(vUv - uRippleUv);
  float rippleRadius = uRippleAge * 0.42;
  float rippleFade = max(0.0, 1.0 - uRippleAge * 1.15);
  float rippleRing = exp(-abs(rippleDist - rippleRadius) * 65.0) * rippleFade;

  vec3 col = photo.rgb;
  float alpha = uOpacity;

  if (uLayerMode < 0.5) {
    // SUB bass shadow slab: deep obsidian monochrome + low contour glow
    float shadowMask = smoothstep(0.55, 0.05, vHeight);
    col = mix(vec3(0.04, 0.05, 0.08), uAccent * 0.45, shadowMask * 0.65);
    col += uAccent * fresnel * 0.55;
    alpha *= (0.28 + shadowMask * 0.52);
  } else if (uLayerMode < 1.5) {
    // CHORD primary photographic relief slab
    col = mix(col, vec3(dot(col, vec3(0.299, 0.587, 0.114))), uMuted * 0.72);
    col += uAccent * fresnel * 0.32;
    col += mix(uAccent, vec3(0.96, 0.94, 0.91), 0.6) * (scanBeam * 0.45 + scanCore * 0.85);
    col += vec3(0.98, 0.95, 0.90) * rippleRing * 0.9;
    col += vec3(0.96, 0.94, 0.91) * edgeFrame * 0.25;
  } else {
    // AIR Sobel edge glass plate: translucent wireframe filaments
    float filament = smoothstep(0.14, 0.52, vEdge);
    col = mix(uAccent, vec3(0.96, 0.94, 0.91), filament * 0.75);
    col += vec3(0.96, 0.94, 0.91) * (scanCore * 0.8 + edgeFrame * 0.35 + rippleRing * 0.7);
    alpha *= clamp(filament * 0.85 + edgeFrame * 0.45 + scanBeam * 0.35, 0.0, 0.9);
  }

  // Dim smoothly when stem is muted in StemDock
  col *= (1.0 - uMuted * 0.52);
  alpha *= (1.0 - uMuted * 0.45);

  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

export const SHIMMER_VERTEX = `
precision highp float;
attribute vec3 aPos;
attribute float aLum;
attribute float aPhase;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uTime;
uniform float uExplode;
uniform float uAudioAmp;
uniform float uDpr;

varying float vLum;
varying float vTwinkle;

void main() {
  float drift = sin(uTime * 1.4 + aPhase) * 0.018 * (0.4 + uExplode);
  vec3 pos = vec3(aPos.x, aPos.y + drift, aPos.z + aLum * 0.12 * uExplode);
  vec4 world = uModel * vec4(pos, 1.0);
  gl_Position = uViewProj * world;

  vLum = aLum;
  vTwinkle = 0.55 + 0.45 * sin(uTime * 2.2 + aPhase * 3.1);
  gl_PointSize = (2.6 + aLum * 5.2 + uAudioAmp * 3.0) * uDpr;
}
`;

export const SHIMMER_FRAGMENT = `
precision highp float;
uniform vec3 uAccent;
uniform float uOpacity;
uniform float uMuted;

varying float vLum;
varying float vTwinkle;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float dist = length(c);
  if (dist > 0.5) discard;
  float glow = smoothstep(0.5, 0.04, dist);
  vec3 col = mix(uAccent, vec3(0.98, 0.96, 0.92), 0.65);
  float alpha = glow * vTwinkle * (0.4 + vLum * 0.6) * uOpacity * (1.0 - uMuted * 0.75);
  gl_FragColor = vec4(col, alpha);
}
`;
