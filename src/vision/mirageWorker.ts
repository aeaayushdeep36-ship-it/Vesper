/// <reference lib="webworker" />

import { parseMirageRawJson } from '../audio/semanticFusion';
import type { MirageSemanticRecord } from '../types/postcard';

interface CactusWasmModule {
  HEAPU8: Uint8Array;
  _malloc: (size: number) => number;
  _free: (ptr: number) => void;
  _cactus_load: (cactPtr: number, length: bigint) => number;
  _cactus_models: () => number;
  _cactus_last_error: () => number;
  _cactus_describe: (
    rgbPtr: number,
    width: number,
    height: number,
    optionsPtr: number,
    languagePtr: number,
    keywordsPtr: number,
    outPtr: number,
    outCapacity: number
  ) => number;
  UTF8ToString: (ptr: number, maxBytesToRead?: number) => string;
}

type CactusFactory = (moduleArg: { wasmBinary: Uint8Array }) => Promise<CactusWasmModule>;

type WorkerInboundMessage =
  | { type: 'load' }
  | {
      type: 'describe';
      id: number;
      width: number;
      height: number;
      rgbBuffer: ArrayBuffer;
    };

type WorkerOutboundMessage =
  | { type: 'status'; phase: 'loading' | 'ready' | 'error'; detail?: string }
  | { type: 'result'; id: number; record: MirageSemanticRecord | null }
  | { type: 'error'; id: number; message: string };

const MODEL_BASE_PATH = '/models/mirage';
const CACHE_NAME = 'vesper-mirage-cache-v1';
const CACTUS_VISION_BIT = 4;
const OUT_BUFFER_CAPACITY = 131072; // 128 KB JSON output buffer

const DESCRIBE_OPTIONS_JSON = JSON.stringify({
  sections: ['scene', 'objects'],
  fields: ['bbox', 'score', 'description'],
  conf: 0.3,
  max_objects: 12,
  max_tokens: 320,
});

const encoder = new TextEncoder();

let wasmModule: CactusWasmModule | null = null;
let engineVersion = '4.2.2';
let loadPromise: Promise<CactusWasmModule> | null = null;

function post(msg: WorkerOutboundMessage): void {
  self.postMessage(msg);
}

async function fetchCachedArrayBuffer(url: string): Promise<ArrayBuffer> {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        return await cached.arrayBuffer();
      }
      const fresh = await fetch(url);
      if (!fresh.ok) {
        throw new Error(`HTTP ${fresh.status} fetching ${url}`);
      }
      await cache.put(url, fresh.clone());
      return await fresh.arrayBuffer();
    } catch {
      // Fall through to direct fetch when Cache Storage is unavailable
    }
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return await response.arrayBuffer();
}

async function fetchCachedText(url: string): Promise<string> {
  const buf = await fetchCachedArrayBuffer(url);
  return new TextDecoder().decode(buf);
}

async function loadCactusFactory(glueCode: string): Promise<CactusFactory> {
  // Wrap Emscripten classic UMD script into an ES module blob so it loads inside
  // a Vite module Web Worker without requiring 'unsafe-eval' in CSP.
  const esmSource = `${glueCode}\nexport default createCactus;\n`;
  const blobUrl = URL.createObjectURL(
    new Blob([esmSource], { type: 'text/javascript' })
  );
  try {
    const imported = (await import(/* @vite-ignore */ blobUrl)) as {
      default?: CactusFactory;
    };
    if (typeof imported.default !== 'function') {
      throw new Error('Cactus WASM glue did not export createCactus factory');
    }
    return imported.default;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function allocCString(M: CactusWasmModule, value: string): number {
  const bytes = encoder.encode(value);
  const ptr = M._malloc(bytes.length + 1);
  if (!ptr) {
    throw new Error('WASM heap allocation failed for string');
  }
  M.HEAPU8.set(bytes, ptr);
  M.HEAPU8[ptr + bytes.length] = 0;
  return ptr;
}

async function ensureModelLoaded(): Promise<CactusWasmModule> {
  if (wasmModule) return wasmModule;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    post({ type: 'status', phase: 'loading', detail: 'Fetching Mirage 2-bit runtime' });

    // Read manifest version if present (non-fatal)
    try {
      const manifestRes = await fetch(`${MODEL_BASE_PATH}/manifest.json`);
      if (manifestRes.ok) {
        const manifest = (await manifestRes.json()) as { engineVersion?: string };
        if (typeof manifest.engineVersion === 'string' && manifest.engineVersion) {
          engineVersion = manifest.engineVersion;
        }
      }
    } catch {
      // Optional manifest
    }

    const [glueCode, wasmBuf, cactBuf] = await Promise.all([
      fetchCachedText(`${MODEL_BASE_PATH}/cactus.js`),
      fetchCachedArrayBuffer(`${MODEL_BASE_PATH}/cactus.wasm`),
      fetchCachedArrayBuffer(`${MODEL_BASE_PATH}/mirage.cact`),
    ]);

    const createCactus = await loadCactusFactory(glueCode);
    const M = await createCactus({ wasmBinary: new Uint8Array(wasmBuf) });

    const cactBytes = new Uint8Array(cactBuf);
    const cactPtr = M._malloc(cactBytes.length);
    if (!cactPtr) {
      throw new Error('Failed to allocate WASM memory for mirage.cact');
    }
    try {
      M.HEAPU8.set(cactBytes, cactPtr);
      // cactus_load expects unsigned long long -> BigInt in JS/WASM ABI
      const rc = M._cactus_load(cactPtr, BigInt(cactBytes.length));
      if (rc < 0) {
        const errPtr = M._cactus_last_error();
        const errText = errPtr ? M.UTF8ToString(errPtr) : `code ${rc}`;
        throw new Error(`cactus_load failed: ${errText}`);
      }
    } finally {
      M._free(cactPtr);
    }

    const loadedMask = M._cactus_models();
    if ((loadedMask & CACTUS_VISION_BIT) === 0) {
      throw new Error(`Mirage vision weights not active (mask=${loadedMask})`);
    }

    wasmModule = M;
    post({ type: 'status', phase: 'ready', detail: `Mirage v${engineVersion}` });
    return M;
  })().catch((err) => {
    loadPromise = null;
    const message = err instanceof Error ? err.message : 'Failed to load Mirage WASM';
    post({ type: 'status', phase: 'error', detail: message });
    throw err;
  });

  return loadPromise;
}

function describePackedRgb(
  M: CactusWasmModule,
  rgb: Uint8Array,
  width: number,
  height: number
): MirageSemanticRecord | null {
  const rgbPtr = M._malloc(rgb.length);
  const optPtr = allocCString(M, DESCRIBE_OPTIONS_JSON);
  const langPtr = allocCString(M, 'en');
  const outPtr = M._malloc(OUT_BUFFER_CAPACITY);

  if (!rgbPtr || !outPtr) {
    if (rgbPtr) M._free(rgbPtr);
    M._free(optPtr);
    M._free(langPtr);
    if (outPtr) M._free(outPtr);
    throw new Error('WASM heap allocation failed during cactus_describe');
  }

  try {
    M.HEAPU8.set(rgb, rgbPtr);
    const t0 = performance.now();
    const rc = M._cactus_describe(
      rgbPtr,
      width,
      height,
      optPtr,
      langPtr,
      0,
      outPtr,
      OUT_BUFFER_CAPACITY
    );
    const latencyMs = performance.now() - t0;

    if (rc < 0) {
      const errPtr = M._cactus_last_error();
      const errText = errPtr ? M.UTF8ToString(errPtr) : `code ${rc}`;
      throw new Error(`cactus_describe failed: ${errText}`);
    }

    // Read full null-terminated UTF-8 JSON (rc is token count, not byte count)
    const rawJson = M.UTF8ToString(outPtr);
    return parseMirageRawJson(rawJson, latencyMs, engineVersion);
  } finally {
    M._free(rgbPtr);
    M._free(optPtr);
    M._free(langPtr);
    M._free(outPtr);
  }
}

self.addEventListener('message', (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'load') {
    void ensureModelLoaded().catch(() => {
      // Status already posted
    });
    return;
  }

  if (msg.type === 'describe') {
    void (async () => {
      try {
        const M = await ensureModelLoaded();
        const rgb = new Uint8Array(msg.rgbBuffer);
        const record = describePackedRgb(M, rgb, msg.width, msg.height);
        post({ type: 'result', id: msg.id, record });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Mirage inference failed';
        post({ type: 'error', id: msg.id, message });
      }
    })();
  }
});
