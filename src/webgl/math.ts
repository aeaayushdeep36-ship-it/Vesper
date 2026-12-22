/**
 * Pure 3D math, camera rail, exponential damping, ray-plane picking, and
 * adaptive mobile DPR utilities for Vesper's zero-dependency WebGL 2 engine.
 * Fully unit-testable in Node without browser globals.
 */

export type Vec3 = readonly [number, number, number];

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Frame-rate-independent exponential damping (Rory Driscoll / Three.js MathUtils.damp).
 * Identical convergence at 60Hz, 120Hz, and variable frame times.
 */
export function damp(current: number, target: number, lambda: number, dtSec: number): number {
  const safeDt = clamp(dtSec, 0, 0.05);
  const factor = 1 - Math.exp(-lambda * safeDt);
  return lerp(current, target, factor);
}

/**
 * Adaptive DPR clamp preventing mobile fill-rate cliffs (3x Retina = 2.25x pixels vs 2x).
 */
export function computeSafeDpr(devicePixelRatio: number, isTouchOrSmall: boolean): number {
  const raw = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(raw, isTouchOrSmall ? 1.5 : 2);
}

/**
 * Evaluates a Catmull-Rom 3D spline at normalized parameter u in [0, 1].
 */
export function sampleCatmullRom3(points: readonly Vec3[], u: number): [number, number, number] {
  if (points.length === 0) return [0, 0, 0];
  if (points.length === 1) return [points[0]![0], points[0]![1], points[0]![2]];

  const clamped = clamp(u, 0, 1);
  const segments = points.length - 1;
  const scaled = clamped * segments;
  const segIdx = Math.min(segments - 1, Math.floor(scaled));
  const t = scaled - segIdx;

  const p0 = points[Math.max(0, segIdx - 1)]!;
  const p1 = points[segIdx]!;
  const p2 = points[Math.min(points.length - 1, segIdx + 1)]!;
  const p3 = points[Math.min(points.length - 1, segIdx + 2)]!;

  const t2 = t * t;
  const t3 = t2 * t;

  const interp = (a: number, b: number, c: number, d: number): number =>
    0.5 *
    (2 * b +
      (-a + c) * t +
      (2 * a - 5 * b + 4 * c - d) * t2 +
      (-a + 3 * b - 3 * c + d) * t3);

  return [
    interp(p0[0], p1[0], p2[0], p3[0]),
    interp(p0[1], p1[1], p2[1], p3[1]),
    interp(p0[2], p1[2], p2[2], p3[2]),
  ];
}

export interface CameraRailPose {
  position: [number, number, number];
  target: [number, number, number];
  explodeAmount: number;
}

const CAMERA_RAIL_POINTS: readonly Vec3[] = [
  [0.0, 0.0, 2.75],     // 0.00 Hero frontal darkroom inspection
  [0.85, 0.22, 2.65],   // 0.33 Chapter 01-02: subtle 3/4 luminance reveal
  [-0.95, 0.35, 2.75],  // 0.66 Chapter 03: Sobel edge depth & atmosphere
  [0.65, -0.18, 2.55],  // 1.00 Chapter 04: 24-slice living scan overview
];

const CAMERA_TARGET_POINTS: readonly Vec3[] = [
  [0.0, 0.0, 0.0],
  [0.08, 0.02, 0.08],
  [-0.08, 0.04, 0.14],
  [0.0, 0.0, 0.12],
];

/**
 * Computes camera position, lookAt target, and 4-stem explosion amount from
 * normalized scroll progress [0, 1] and optional manual explode toggle.
 */
export function evaluateCameraRail(
  scrollProgress: number,
  manualExplode: boolean,
  isPortrait: boolean
): CameraRailPose {
  const u = clamp(scrollProgress, 0, 1);
  const pos = sampleCatmullRom3(CAMERA_RAIL_POINTS, u);
  const target = sampleCatmullRom3(CAMERA_TARGET_POINTS, u);

  // Pull camera back slightly on portrait phones so the full slab fits comfortably
  const zScale = isPortrait ? 1.24 : 1.0;
  const xScale = isPortrait ? 0.68 : 1.0;

  // Smooth bell-curve explosion across chapters 01..04, or 1.0 if manually toggled
  const scrollExplode = clamp((u - 0.12) / 0.55, 0, 1);
  const explodeAmount = manualExplode ? 1.0 : scrollExplode;

  return {
    position: [pos[0] * xScale, pos[1], pos[2] * zScale],
    target,
    explodeAmount,
  };
}

/**
 * Computes Z-offsets for the 4 acoustic stem plates (sub, chord, air, shimmer).
 */
export function computeStemLayerOffsets(explodeAmount: number): readonly [number, number, number, number] {
  const e = clamp(explodeAmount, 0, 1);
  return [
    -0.28 * e, // SUB: shadow bass foundation behind main slab
    0.0,       // CHORD: primary photographic relief slab
    0.26 * e,  // AIR: Sobel edge wireframe / atmosphere glass plate
    0.48 * e,  // SHIMMER: specular highlight particle field
  ];
}

/**
 * Packs our 96x96x4 Float32Array [lum, warmth, edge, sat] into a GPU-ready
 * RGBA8 Uint8Array so vertex/fragment shaders can sample height and edge energy
 * in a single texture fetch with zero float-texture extension issues on mobile.
 */
export function packAnalysisHeightTexture(grid: Float32Array, width: number, height: number): Uint8Array {
  const count = width * height;
  const out = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const src = i * 4;
    const dst = i * 4;
    out[dst] = Math.round(clamp(grid[src] ?? 0, 0, 1) * 255);              // R: luminance
    out[dst + 1] = Math.round(clamp(((grid[src + 1] ?? 0) + 1) * 0.5, 0, 1) * 255); // G: warmth [0..1]
    out[dst + 2] = Math.round(clamp(grid[src + 2] ?? 0, 0, 1) * 255);      // B: edgeEnergy
    out[dst + 3] = Math.round(clamp(grid[src + 3] ?? 0, 0, 1) * 255);      // A: saturation
  }
  return out;
}

export function hexToRgbNorm(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [0.78, 0.66, 0.49];
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return [0.78, 0.66, 0.49];
  }
  return [r / 255, g / 255, b / 255];
}

// Column-major 4x4 matrix utilities for WebGL uniforms
export function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(0.01, aspect);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

export function mat4LookAt(eye: Vec3, center: Vec3, up: Vec3 = [0, 1, 0]): Float32Array {
  let zx = eye[0] - center[0];
  let zy = eye[1] - center[1];
  let zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len;
  zy /= len;
  zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len;
  xy /= len;
  xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const out = new Float32Array(16);
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

export function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!;
    const b1 = b[col * 4 + 1]!;
    const b2 = b[col * 4 + 2]!;
    const b3 = b[col * 4 + 3]!;
    out[col * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
  return out;
}

export function mat4Model(
  tx: number,
  ty: number,
  tz: number,
  rotX: number,
  rotY: number,
  scaleX = 1,
  scaleY = 1
): Float32Array {
  const cx = Math.cos(rotX);
  const sx = Math.sin(rotX);
  const cy = Math.cos(rotY);
  const sy = Math.sin(rotY);

  // R = Ry * Rx, scaled on X/Y and translated by (tx, ty, tz)
  const out = new Float32Array(16);
  out[0] = cy * scaleX;
  out[1] = 0;
  out[2] = -sy * scaleX;
  out[3] = 0;

  out[4] = sy * sx * scaleY;
  out[5] = cx * scaleY;
  out[6] = cy * sx * scaleY;
  out[7] = 0;

  out[8] = sy * cx;
  out[9] = -sx;
  out[10] = cy * cx;
  out[11] = 0;

  out[12] = tx;
  out[13] = ty;
  out[14] = tz;
  out[15] = 1;
  return out;
}

/**
 * Generates an indexed subdivided plane grid in [-0.5, 0.5] x [-0.5, 0.5] with UVs.
 */
export function buildSubdividedPlane(segX: number, segY: number): {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
} {
  const cols = segX + 1;
  const rows = segY + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices = new Uint16Array(segX * segY * 6);

  let pIdx = 0;
  let uIdx = 0;
  for (let y = 0; y < rows; y++) {
    const v = y / segY;
    for (let x = 0; x < cols; x++) {
      const u = x / segX;
      positions[pIdx++] = u - 0.5;
      positions[pIdx++] = 0.5 - v; // top = +0.5, bottom = -0.5
      positions[pIdx++] = 0;
      uvs[uIdx++] = u;
      uvs[uIdx++] = v;
    }
  }

  let iIdx = 0;
  for (let y = 0; y < segY; y++) {
    for (let x = 0; x < segX; x++) {
      const a = y * cols + x;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices[iIdx++] = a;
      indices[iIdx++] = c;
      indices[iIdx++] = b;
      indices[iIdx++] = b;
      indices[iIdx++] = c;
      indices[iIdx++] = d;
    }
  }

  return { positions, uvs, indices };
}
