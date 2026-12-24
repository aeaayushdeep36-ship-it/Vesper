import type { MirageSemanticRecord, MirageStatus } from '../types/postcard';

const MIRAGE_MAX_SIDE = 512;

interface PendingRequest {
  id: number;
  epoch: number;
  resolve: (record: MirageSemanticRecord | null) => void;
}

interface QueuedPayload {
  id: number;
  epoch: number;
  width: number;
  height: number;
  rgbBuffer: ArrayBuffer;
  resolve: (record: MirageSemanticRecord | null) => void;
}

type WorkerOutboundMessage =
  | { type: 'status'; phase: 'loading' | 'ready' | 'error'; detail?: string }
  | { type: 'result'; id: number; record: MirageSemanticRecord | null }
  | { type: 'error'; id: number; message: string };

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

function canAutoWarmUp(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (navigator.onLine === false) return false;
  const conn = (navigator as unknown as { connection?: NetworkInformationLike }).connection;
  if (conn?.saveData) return false;
  if (
    conn?.effectiveType &&
    ['slow-2g', '2g', '3g'].includes(conn.effectiveType)
  ) {
    return false;
  }
  return true;
}

function getSourceDimensions(source: CanvasImageSource): {
  width: number;
  height: number;
} {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    return { width: source.width, height: source.height };
  }
  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    return { width: source.width, height: source.height };
  }
  return { width: 0, height: 0 };
}

function extractPackedRgb(
  source: CanvasImageSource
): { width: number; height: number; rgb: Uint8Array } | null {
  if (typeof document === 'undefined') return null;
  const { width: srcW, height: srcH } = getSourceDimensions(source);
  if (srcW <= 0 || srcH <= 0) return null;

  const scale = Math.min(1, MIRAGE_MAX_SIDE / Math.max(srcW, srcH));
  const width = Math.max(16, Math.round(srcW * scale));
  const height = Math.max(16, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(source, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);

  for (let i = 0, j = 0; i < imageData.length; i += 4, j += 3) {
    rgb[j] = imageData[i] ?? 0;
    rgb[j + 1] = imageData[i + 1] ?? 0;
    rgb[j + 2] = imageData[i + 2] ?? 0;
  }

  return { width, height, rgb };
}

export class MirageVisionClient {
  private worker: Worker | null = null;
  private status: MirageStatus = 'idle';
  private nextRequestId = 1;
  private latestRequestId = 0;
  private workerEpoch = 0;
  private inFlight: PendingRequest | null = null;
  private queued: QueuedPayload | null = null;
  private statusListeners = new Set<(status: MirageStatus) => void>();

  private setStatus(next: MirageStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }

  public getStatus(): MirageStatus {
    return this.status;
  }

  public subscribeStatus(listener: (status: MirageStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private ensureWorker(): Worker | null {
    if (
      typeof Worker === 'undefined' ||
      typeof WebAssembly === 'undefined' ||
      typeof window === 'undefined'
    ) {
      this.setStatus('unavailable');
      return null;
    }
    if (this.worker) return this.worker;

    try {
      this.workerEpoch += 1;
      const worker = new Worker(
        new URL('./mirageWorker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.addEventListener('message', this.handleWorkerMessage);
      worker.addEventListener('error', this.handleWorkerError);
      this.worker = worker;
      return worker;
    } catch {
      this.setStatus('degraded');
      return null;
    }
  }

  private dispatchNext(): void {
    if (this.inFlight || !this.queued) return;
    const worker = this.ensureWorker();
    if (!worker) {
      const q = this.queued;
      this.queued = null;
      q.resolve(null);
      return;
    }
    const next = this.queued;
    this.queued = null;
    this.inFlight = {
      id: next.id,
      epoch: next.epoch,
      resolve: next.resolve,
    };
    if (this.status !== 'loading') {
      this.setStatus('analyzing');
    }
    worker.postMessage(
      {
        type: 'describe',
        id: next.id,
        width: next.width,
        height: next.height,
        rgbBuffer: next.rgbBuffer,
      },
      [next.rgbBuffer]
    );
  }

  private readonly handleWorkerMessage = (
    event: MessageEvent<WorkerOutboundMessage>
  ): void => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'status') {
      if (msg.phase === 'loading') {
        this.setStatus('loading');
      } else if (msg.phase === 'ready') {
        this.setStatus(this.inFlight || this.queued ? 'analyzing' : 'ready');
        this.dispatchNext();
      } else if (msg.phase === 'error') {
        // Transient fetch/load failure enters retryable 'degraded' state instead of permanently locking out
        this.setStatus('degraded');
        if (this.inFlight) {
          this.inFlight.resolve(null);
          this.inFlight = null;
        }
        if (this.queued) {
          this.queued.resolve(null);
          this.queued = null;
        }
      }
      return;
    }

    if (msg.type === 'result' || msg.type === 'error') {
      const req = this.inFlight;
      if (req && req.id === msg.id) {
        this.inFlight = null;
        const record = msg.type === 'result' && msg.id === this.latestRequestId ? msg.record : null;
        req.resolve(record);
      }
      if (this.queued) {
        this.dispatchNext();
      } else if (this.status !== 'degraded' && this.status !== 'unavailable') {
        this.setStatus('ready');
      }
    }
  };

  private readonly handleWorkerError = (): void => {
    this.setStatus('degraded');
    if (this.inFlight) {
      this.inFlight.resolve(null);
      this.inFlight = null;
    }
    if (this.queued) {
      this.queued.resolve(null);
      this.queued = null;
    }
    // Reset worker so a future user upload can retry cleanly
    if (this.worker) {
      this.worker.removeEventListener('message', this.handleWorkerMessage);
      this.worker.removeEventListener('error', this.handleWorkerError);
      this.worker.terminate();
      this.worker = null;
    }
  };

  /**
   * Begins downloading and caching the 21.6 MB Mirage model + WASM engine in the
   * background worker without blocking FCP or wasting metered/slow connections.
   */
  public warmUp(force = false): void {
    if (!force && !canAutoWarmUp()) return;
    if (this.status === 'ready' || this.status === 'loading' || this.status === 'analyzing') {
      return;
    }
    const worker = this.ensureWorker();
    if (!worker || this.status === 'unavailable') return;
    this.setStatus('loading');
    worker.postMessage({ type: 'load' });
  }

  /**
   * Runs Cactus Mirage WASM inference with latest-wins single-slot coalescing.
   * Retries cleanly after transient 'degraded' failures.
   */
  public analyzeImageSource(
    source: CanvasImageSource
  ): Promise<MirageSemanticRecord | null> {
    const worker = this.ensureWorker();
    if (!worker || this.status === 'unavailable') {
      return Promise.resolve(null);
    }

    const packed = extractPackedRgb(source);
    if (!packed) {
      return Promise.resolve(null);
    }

    if (this.status === 'degraded') {
      this.setStatus('loading');
      worker.postMessage({ type: 'load' });
    }

    const id = this.nextRequestId++;
    this.latestRequestId = id;

    // Supersede any previously queued (not yet started) request immediately
    if (this.queued) {
      this.queued.resolve(null);
      this.queued = null;
    }

    return new Promise<MirageSemanticRecord | null>((resolve) => {
      this.queued = {
        id,
        epoch: this.workerEpoch,
        width: packed.width,
        height: packed.height,
        rgbBuffer: packed.rgb.buffer as ArrayBuffer,
        resolve,
      };
      this.dispatchNext();
    });
  }

  public dispose(): void {
    if (this.worker) {
      this.worker.removeEventListener('message', this.handleWorkerMessage);
      this.worker.removeEventListener('error', this.handleWorkerError);
      this.worker.terminate();
      this.worker = null;
    }
    if (this.inFlight) {
      this.inFlight.resolve(null);
      this.inFlight = null;
    }
    if (this.queued) {
      this.queued.resolve(null);
      this.queued = null;
    }
    this.setStatus('idle');
  }
}

export const mirageClient = new MirageVisionClient();
