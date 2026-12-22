import type { ImageAnalysisResult, StemRole } from '../types/postcard';
import {
  buildSubdividedPlane,
  clamp,
  computeSafeDpr,
  computeStemLayerOffsets,
  damp,
  evaluateCameraRail,
  hexToRgbNorm,
  mat4LookAt,
  mat4Model,
  mat4Multiply,
  mat4Perspective,
  packAnalysisHeightTexture,
} from './math';
import {
  IDLE_APERTURE_FRAGMENT,
  IDLE_APERTURE_VERTEX,
  SHIMMER_FRAGMENT,
  SHIMMER_VERTEX,
  SLAB_FRAGMENT,
  SLAB_VERTEX,
} from './shaders';

export interface SlabEngineState {
  scrollProgress: number;
  manualExplode: boolean;
  isPlaying: boolean;
  playheadPhase: number;
  audioAmp: number;
  accentHex: string;
  mutedStems: Record<StemRole, boolean>;
  prefersReducedMotion: boolean;
}

const MAX_SHIMMER_POINTS = 128;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function linkProgram(
  gl: WebGLRenderingContext,
  vertSrc: string,
  fragSrc: string
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'Unknown program link error';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

export class OpticalSlabEngine {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext;
  private idleProg: WebGLProgram;
  private slabProg: WebGLProgram;
  private shimmerProg: WebGLProgram;

  // Cached attribute & uniform locations (zero per-frame GPU driver string lookups)
  private idleLocs: {
    aPos: number;
    uTime: WebGLUniformLocation | null;
    uAspect: WebGLUniformLocation | null;
    uPointer: WebGLUniformLocation | null;
    uAccent: WebGLUniformLocation | null;
    uScroll: WebGLUniformLocation | null;
  };

  private slabLocs: {
    aPos: number;
    aUv: number;
    uPhotoTex: WebGLUniformLocation | null;
    uHeightMap: WebGLUniformLocation | null;
    uViewProj: WebGLUniformLocation | null;
    uModel: WebGLUniformLocation | null;
    uCameraPos: WebGLUniformLocation | null;
    uAccent: WebGLUniformLocation | null;
    uPlayhead: WebGLUniformLocation | null;
    uIsPlaying: WebGLUniformLocation | null;
    uAudioAmp: WebGLUniformLocation | null;
    uTime: WebGLUniformLocation | null;
    uRippleUv: WebGLUniformLocation | null;
    uRippleAge: WebGLUniformLocation | null;
    uLayerMode: WebGLUniformLocation | null;
    uOpacity: WebGLUniformLocation | null;
    uMuted: WebGLUniformLocation | null;
    uDisplaceStrength: WebGLUniformLocation | null;
  };

  private shimmerLocs: {
    aPos: number;
    aLum: number;
    aPhase: number;
    uViewProj: WebGLUniformLocation | null;
    uModel: WebGLUniformLocation | null;
    uTime: WebGLUniformLocation | null;
    uExplode: WebGLUniformLocation | null;
    uAudioAmp: WebGLUniformLocation | null;
    uDpr: WebGLUniformLocation | null;
    uAccent: WebGLUniformLocation | null;
    uOpacity: WebGLUniformLocation | null;
    uMuted: WebGLUniformLocation | null;
  };

  private quadBuf: WebGLBuffer;
  private planePosBuf: WebGLBuffer;
  private planeUvBuf: WebGLBuffer;
  private planeIdxBuf: WebGLBuffer;
  private planeIndexCount = 0;

  private shimmerPosBuf: WebGLBuffer;
  private shimmerLumBuf: WebGLBuffer;
  private shimmerPhaseBuf: WebGLBuffer;
  private shimmerCount = 0;

  private photoTex: WebGLTexture;
  private heightTex: WebGLTexture;
  private hasPhoto = false;
  private photoAspect = 0.8;

  private rafId: number | null = null;
  private lastTimeMs = 0;
  private elapsedSec = 0;
  private dpr = 1;
  private disposed = false;
  private contextLost = false;

  // Smoothly damped state (frame-rate independent)
  private camPos: [number, number, number] = [0, 0, 2.75];
  private camTarget: [number, number, number] = [0, 0, 0];
  private smoothExplode = 0;
  private pointerTarget: [number, number] = [0, 0];
  private pointerSmooth: [number, number] = [0, 0];
  private rippleUv: [number, number] = [0.5, 0.5];
  private rippleAge = 10;

  private state: SlabEngineState = {
    scrollProgress: 0,
    manualExplode: false,
    isPlaying: false,
    playheadPhase: 0,
    audioAmp: 0,
    accentHex: '#C8A97E',
    mutedStems: { sub: false, chord: false, air: false, shimmer: false },
    prefersReducedMotion: false,
  };

  private getDynamicAudio: () => { phase: number; amp: number };
  private onContextLostCb?: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    getDynamicAudio: () => { phase: number; amp: number },
    onContextLost?: () => void
  ) {
    this.canvas = canvas;
    this.getDynamicAudio = getDynamicAudio;
    this.onContextLostCb = onContextLost;

    const ctx =
      canvas.getContext('webgl2', {
        alpha: false,
        antialias: true,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      }) ||
      canvas.getContext('webgl', {
        alpha: false,
        antialias: true,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      });

    if (!ctx) {
      throw new Error('WebGL context unavailable');
    }
    this.gl = ctx;

    this.idleProg = linkProgram(this.gl, IDLE_APERTURE_VERTEX, IDLE_APERTURE_FRAGMENT);
    this.slabProg = linkProgram(this.gl, SLAB_VERTEX, SLAB_FRAGMENT);
    this.shimmerProg = linkProgram(this.gl, SHIMMER_VERTEX, SHIMMER_FRAGMENT);

    this.idleLocs = {
      aPos: this.gl.getAttribLocation(this.idleProg, 'aPos'),
      uTime: this.gl.getUniformLocation(this.idleProg, 'uTime'),
      uAspect: this.gl.getUniformLocation(this.idleProg, 'uAspect'),
      uPointer: this.gl.getUniformLocation(this.idleProg, 'uPointer'),
      uAccent: this.gl.getUniformLocation(this.idleProg, 'uAccent'),
      uScroll: this.gl.getUniformLocation(this.idleProg, 'uScroll'),
    };

    this.slabLocs = {
      aPos: this.gl.getAttribLocation(this.slabProg, 'aPos'),
      aUv: this.gl.getAttribLocation(this.slabProg, 'aUv'),
      uPhotoTex: this.gl.getUniformLocation(this.slabProg, 'uPhotoTex'),
      uHeightMap: this.gl.getUniformLocation(this.slabProg, 'uHeightMap'),
      uViewProj: this.gl.getUniformLocation(this.slabProg, 'uViewProj'),
      uModel: this.gl.getUniformLocation(this.slabProg, 'uModel'),
      uCameraPos: this.gl.getUniformLocation(this.slabProg, 'uCameraPos'),
      uAccent: this.gl.getUniformLocation(this.slabProg, 'uAccent'),
      uPlayhead: this.gl.getUniformLocation(this.slabProg, 'uPlayhead'),
      uIsPlaying: this.gl.getUniformLocation(this.slabProg, 'uIsPlaying'),
      uAudioAmp: this.gl.getUniformLocation(this.slabProg, 'uAudioAmp'),
      uTime: this.gl.getUniformLocation(this.slabProg, 'uTime'),
      uRippleUv: this.gl.getUniformLocation(this.slabProg, 'uRippleUv'),
      uRippleAge: this.gl.getUniformLocation(this.slabProg, 'uRippleAge'),
      uLayerMode: this.gl.getUniformLocation(this.slabProg, 'uLayerMode'),
      uOpacity: this.gl.getUniformLocation(this.slabProg, 'uOpacity'),
      uMuted: this.gl.getUniformLocation(this.slabProg, 'uMuted'),
      uDisplaceStrength: this.gl.getUniformLocation(this.slabProg, 'uDisplaceStrength'),
    };

    this.shimmerLocs = {
      aPos: this.gl.getAttribLocation(this.shimmerProg, 'aPos'),
      aLum: this.gl.getAttribLocation(this.shimmerProg, 'aLum'),
      aPhase: this.gl.getAttribLocation(this.shimmerProg, 'aPhase'),
      uViewProj: this.gl.getUniformLocation(this.shimmerProg, 'uViewProj'),
      uModel: this.gl.getUniformLocation(this.shimmerProg, 'uModel'),
      uTime: this.gl.getUniformLocation(this.shimmerProg, 'uTime'),
      uExplode: this.gl.getUniformLocation(this.shimmerProg, 'uExplode'),
      uAudioAmp: this.gl.getUniformLocation(this.shimmerProg, 'uAudioAmp'),
      uDpr: this.gl.getUniformLocation(this.shimmerProg, 'uDpr'),
      uAccent: this.gl.getUniformLocation(this.shimmerProg, 'uAccent'),
      uOpacity: this.gl.getUniformLocation(this.shimmerProg, 'uOpacity'),
      uMuted: this.gl.getUniformLocation(this.shimmerProg, 'uMuted'),
    };

    // Fullscreen quad for procedural idle aperture
    this.quadBuf = this.gl.createBuffer()!;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.quadBuf);
    this.gl.bufferData(
      this.gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      this.gl.STATIC_DRAW
    );

    // Subdivided 64x64 slab plane (8,192 triangles — silky smooth on mobile)
    const plane = buildSubdividedPlane(64, 64);
    this.planeIndexCount = plane.indices.length;

    this.planePosBuf = this.gl.createBuffer()!;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.planePosBuf);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, plane.positions, this.gl.STATIC_DRAW);

    this.planeUvBuf = this.gl.createBuffer()!;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.planeUvBuf);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, plane.uvs, this.gl.STATIC_DRAW);

    this.planeIdxBuf = this.gl.createBuffer()!;
    this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, this.planeIdxBuf);
    this.gl.bufferData(this.gl.ELEMENT_ARRAY_BUFFER, plane.indices, this.gl.STATIC_DRAW);

    // Shimmer highlight point buffers (1 draw call)
    this.shimmerPosBuf = this.gl.createBuffer()!;
    this.shimmerLumBuf = this.gl.createBuffer()!;
    this.shimmerPhaseBuf = this.gl.createBuffer()!;

    this.photoTex = this.createLinearTexture();
    this.heightTex = this.createLinearTexture();

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    window.addEventListener('pointermove', this.handlePointerMove, { passive: true });
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.resize();
    this.startLoop();
  }

  private createLinearTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([12, 12, 16, 255])
    );
    return tex;
  }

  public updateState(partial: Partial<SlabEngineState>): void {
    this.state = { ...this.state, ...partial };
  }

  public triggerRipple(u: number, v: number): void {
    this.rippleUv = [clamp(u, 0, 1), clamp(v, 0, 1)];
    this.rippleAge = 0;
  }

  public setPhotoAndAnalysis(
    imageSrc: string | null,
    analysis: ImageAnalysisResult | null
  ): void {
    if (!imageSrc || !analysis) {
      this.hasPhoto = false;
      this.shimmerCount = 0;
      return;
    }

    const gl = this.gl;
    const packed = packAnalysisHeightTexture(analysis.grid, analysis.width, analysis.height);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      analysis.width,
      analysis.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      packed
    );

    this.uploadShimmerParticles(analysis);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.disposed || this.contextLost) return;
      const w = img.naturalWidth || img.width || 4;
      const h = img.naturalHeight || img.height || 5;
      this.photoAspect = clamp(w / Math.max(1, h), 0.58, 1.65);

      gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      this.hasPhoto = true;
    };
    img.src = imageSrc;
  }

  private uploadShimmerParticles(analysis: ImageAnalysisResult): void {
    const candidates: { x: number; y: number; lum: number }[] = [];
    const step = 4;
    for (let y = 2; y < analysis.height - 2; y += step) {
      for (let x = 2; x < analysis.width - 2; x += step) {
        const lum = analysis.grid[(y * analysis.width + x) * 4] ?? 0;
        if (lum > 0.35) {
          candidates.push({
            x: x / (analysis.width - 1) - 0.5,
            y: 0.5 - y / (analysis.height - 1),
            lum,
          });
        }
      }
    }
    candidates.sort((a, b) => b.lum - a.lum);
    const chosen = candidates.slice(0, MAX_SHIMMER_POINTS);
    this.shimmerCount = chosen.length;
    if (this.shimmerCount === 0) return;

    const pos = new Float32Array(this.shimmerCount * 3);
    const lum = new Float32Array(this.shimmerCount);
    const phase = new Float32Array(this.shimmerCount);

    for (let i = 0; i < this.shimmerCount; i++) {
      const c = chosen[i]!;
      pos[i * 3] = c.x;
      pos[i * 3 + 1] = c.y;
      pos[i * 3 + 2] = 0.04;
      lum[i] = c.lum;
      phase[i] = i * 1.6180339;
    }

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shimmerPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shimmerLumBuf);
    gl.bufferData(gl.ARRAY_BUFFER, lum, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shimmerPhaseBuf);
    gl.bufferData(gl.ARRAY_BUFFER, phase, gl.STATIC_DRAW);
  }

  public resize(): void {
    if (this.disposed || this.contextLost) return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));
    const isTouchOrSmall =
      cssW < 820 || (typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches);
    this.dpr = computeSafeDpr(window.devicePixelRatio || 1, isTouchOrSmall);

    const targetW = Math.max(1, Math.floor(cssW * this.dpr));
    const targetH = Math.max(1, Math.floor(cssH * this.dpr));

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.gl.viewport(0, 0, targetW, targetH);
    }
  }

  private handlePointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    this.pointerTarget = [clamp(nx, -1, 1), clamp(ny, -1, 1)];
  };

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    this.stopLoop();
    this.onContextLostCb?.();
  };

  private handleVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.stopLoop();
    } else if (!this.disposed && !this.contextLost && this.rafId === null) {
      this.lastTimeMs = performance.now();
      this.startLoop();
    }
  };

  private startLoop(): void {
    if (this.rafId !== null || this.disposed) return;
    this.lastTimeMs = performance.now();
    const tick = (nowMs: number): void => {
      if (this.disposed || this.contextLost) {
        this.rafId = null;
        return;
      }
      const dtSec = clamp((nowMs - this.lastTimeMs) / 1000, 0, 0.05);
      this.lastTimeMs = nowMs;
      this.elapsedSec += this.state.prefersReducedMotion ? 0 : dtSec;
      this.rippleAge = Math.min(10, this.rippleAge + dtSec);

      this.renderFrame(dtSec);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private renderFrame(dtSec: number): void {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w <= 0 || h <= 0) return;

    const aspect = w / h;
    const isPortrait = aspect < 0.9;
    const accent = hexToRgbNorm(this.state.accentHex);

    this.pointerSmooth[0] = damp(this.pointerSmooth[0], this.pointerTarget[0], 7, dtSec);
    this.pointerSmooth[1] = damp(this.pointerSmooth[1], this.pointerTarget[1], 7, dtSec);

    gl.viewport(0, 0, w, h);
    gl.clearColor(0.031, 0.031, 0.042, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (!this.hasPhoto) {
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(this.idleProg);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
      gl.enableVertexAttribArray(this.idleLocs.aPos);
      gl.vertexAttribPointer(this.idleLocs.aPos, 2, gl.FLOAT, false, 0, 0);

      gl.uniform1f(this.idleLocs.uTime, this.elapsedSec);
      gl.uniform1f(this.idleLocs.uAspect, aspect);
      gl.uniform2f(this.idleLocs.uPointer, this.pointerSmooth[0], this.pointerSmooth[1]);
      gl.uniform3f(this.idleLocs.uAccent, accent[0], accent[1], accent[2]);
      gl.uniform1f(this.idleLocs.uScroll, this.state.scrollProgress);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
      return;
    }

    const rail = evaluateCameraRail(
      this.state.scrollProgress,
      this.state.manualExplode,
      isPortrait
    );
    const camLambda = this.state.prefersReducedMotion ? 24 : 5.5;
    this.camPos[0] = damp(this.camPos[0], rail.position[0], camLambda, dtSec);
    this.camPos[1] = damp(this.camPos[1], rail.position[1], camLambda, dtSec);
    this.camPos[2] = damp(this.camPos[2], rail.position[2], camLambda, dtSec);

    this.camTarget[0] = damp(this.camTarget[0], rail.target[0], camLambda, dtSec);
    this.camTarget[1] = damp(this.camTarget[1], rail.target[1], camLambda, dtSec);
    this.camTarget[2] = damp(this.camTarget[2], rail.target[2], camLambda, dtSec);

    this.smoothExplode = damp(this.smoothExplode, rail.explodeAmount, 5.2, dtSec);

    const proj = mat4Perspective((40 * Math.PI) / 180, aspect, 0.1, 20);
    const view = mat4LookAt(this.camPos, this.camTarget);
    const viewProj = mat4Multiply(proj, view);

    const { phase, amp } = this.getDynamicAudio();
    const offsets = computeStemLayerOffsets(this.smoothExplode);

    const baseOffsetX = isPortrait ? 0 : -0.38 * (1 - this.smoothExplode * 0.65);
    const baseOffsetY = isPortrait ? 0.18 * (1 - this.smoothExplode * 0.5) : 0;
    const tiltY = this.pointerSmooth[0] * 0.12 + this.smoothExplode * 0.28;
    const tiltX = -this.pointerSmooth[1] * 0.08 - this.smoothExplode * 0.08;

    const slabHeight = isPortrait ? 1.38 : 1.56;
    const slabWidth = slabHeight * this.photoAspect;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.slabProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.planePosBuf);
    gl.enableVertexAttribArray(this.slabLocs.aPos);
    gl.vertexAttribPointer(this.slabLocs.aPos, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.planeUvBuf);
    gl.enableVertexAttribArray(this.slabLocs.aUv);
    gl.vertexAttribPointer(this.slabLocs.aUv, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.planeIdxBuf);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.uniform1i(this.slabLocs.uPhotoTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.uniform1i(this.slabLocs.uHeightMap, 1);

    gl.uniformMatrix4fv(this.slabLocs.uViewProj, false, viewProj);
    gl.uniform3f(this.slabLocs.uCameraPos, this.camPos[0], this.camPos[1], this.camPos[2]);
    gl.uniform3f(this.slabLocs.uAccent, accent[0], accent[1], accent[2]);
    gl.uniform1f(this.slabLocs.uPlayhead, phase);
    gl.uniform1f(this.slabLocs.uIsPlaying, this.state.isPlaying ? 1 : 0);
    gl.uniform1f(this.slabLocs.uAudioAmp, amp);
    gl.uniform1f(this.slabLocs.uTime, this.elapsedSec);
    gl.uniform2f(this.slabLocs.uRippleUv, this.rippleUv[0], this.rippleUv[1]);
    gl.uniform1f(this.slabLocs.uRippleAge, this.rippleAge);

    const drawSlabLayer = (
      mode: number,
      zOffset: number,
      opacity: number,
      muted: boolean,
      displaceStrength: number
    ): void => {
      const model = mat4Model(baseOffsetX, baseOffsetY, zOffset, tiltX, tiltY, slabWidth, slabHeight);
      gl.uniformMatrix4fv(this.slabLocs.uModel, false, model);
      gl.uniform1f(this.slabLocs.uLayerMode, mode);
      gl.uniform1f(this.slabLocs.uOpacity, opacity);
      gl.uniform1f(this.slabLocs.uMuted, muted ? 1 : 0);
      gl.uniform1f(this.slabLocs.uDisplaceStrength, displaceStrength);
      gl.drawElements(gl.TRIANGLES, this.planeIndexCount, gl.UNSIGNED_SHORT, 0);
    };

    if (this.smoothExplode > 0.04) {
      drawSlabLayer(
        0,
        offsets[0],
        clamp(this.smoothExplode * 0.9, 0, 0.85),
        this.state.mutedStems.sub,
        0.95
      );
    }

    drawSlabLayer(
      1,
      offsets[1],
      1.0,
      this.state.mutedStems.chord,
      0.55 + this.smoothExplode * 0.75
    );

    if (this.smoothExplode > 0.04) {
      gl.depthMask(false);
      drawSlabLayer(
        2,
        offsets[2],
        clamp(this.smoothExplode * 0.92, 0, 0.88),
        this.state.mutedStems.air,
        1.0
      );
      gl.depthMask(true);
    }

    if (this.shimmerCount > 0) {
      gl.depthMask(false);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.useProgram(this.shimmerProg);

      const sModel = mat4Model(baseOffsetX, baseOffsetY, offsets[3], tiltX, tiltY, slabWidth, slabHeight);
      gl.uniformMatrix4fv(this.shimmerLocs.uViewProj, false, viewProj);
      gl.uniformMatrix4fv(this.shimmerLocs.uModel, false, sModel);
      gl.uniform1f(this.shimmerLocs.uTime, this.elapsedSec);
      gl.uniform1f(this.shimmerLocs.uExplode, this.smoothExplode);
      gl.uniform1f(this.shimmerLocs.uAudioAmp, amp);
      gl.uniform1f(this.shimmerLocs.uDpr, this.dpr);
      gl.uniform3f(this.shimmerLocs.uAccent, accent[0], accent[1], accent[2]);
      gl.uniform1f(this.shimmerLocs.uOpacity, 0.35 + this.smoothExplode * 0.65);
      gl.uniform1f(this.shimmerLocs.uMuted, this.state.mutedStems.shimmer ? 1 : 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.shimmerPosBuf);
      gl.enableVertexAttribArray(this.shimmerLocs.aPos);
      gl.vertexAttribPointer(this.shimmerLocs.aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.shimmerLumBuf);
      gl.enableVertexAttribArray(this.shimmerLocs.aLum);
      gl.vertexAttribPointer(this.shimmerLocs.aLum, 1, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.shimmerPhaseBuf);
      gl.enableVertexAttribArray(this.shimmerLocs.aPhase);
      gl.vertexAttribPointer(this.shimmerLocs.aPhase, 1, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.POINTS, 0, this.shimmerCount);
      gl.depthMask(true);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopLoop();
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    window.removeEventListener('pointermove', this.handlePointerMove);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);

    const gl = this.gl;
    gl.deleteProgram(this.idleProg);
    gl.deleteProgram(this.slabProg);
    gl.deleteProgram(this.shimmerProg);
    gl.deleteBuffer(this.quadBuf);
    gl.deleteBuffer(this.planePosBuf);
    gl.deleteBuffer(this.planeUvBuf);
    gl.deleteBuffer(this.planeIdxBuf);
    gl.deleteBuffer(this.shimmerPosBuf);
    gl.deleteBuffer(this.shimmerLumBuf);
    gl.deleteBuffer(this.shimmerPhaseBuf);
    gl.deleteTexture(this.photoTex);
    gl.deleteTexture(this.heightTex);
  }
}
