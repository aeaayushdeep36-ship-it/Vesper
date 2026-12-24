import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AcousticRecipe,
  IndexEntry,
  IndexManifest,
  PostcardRecord,
} from '../types.js';
import { isValidPostcardId } from '../middleware/security.js';

export const DATA_DIR = path.resolve(
  process.env.VESPER_DATA_DIR || process.env.DATA_DIR || './data'
);
export const POSTCARDS_DIR = path.join(DATA_DIR, 'postcards');
const INDEX_PATH = path.join(DATA_DIR, 'index.json');

const MAX_POSTCARDS = 2000;
const MAX_TOTAL_BYTES = 280 * 1024 * 1024; // 280 MB
const EVICT_TARGET_RATIO = 0.9;
const BASE36_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

let indexState: IndexManifest = {
  version: 1,
  totalBytes: 0,
  entries: [],
};

let mutexChain: Promise<void> = Promise.resolve();

function runWithIndexLock<T>(task: () => Promise<T>): Promise<T> {
  const result = mutexChain.then(task, task);
  mutexChain = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = `${targetPath}.tmp.${process.pid}.${nonce}`;
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, targetPath);
}

function generateId(): string {
  // Rejection sampling avoids modulo bias across the 36-char alphabet
  const maxByte = 252; // 36 * 7
  let id = '';
  while (id.length < 8) {
    const bytes = crypto.randomBytes(16);
    for (const byte of bytes) {
      if (byte < maxByte) {
        const ch = BASE36_CHARS[byte % 36];
        if (ch) {
          id += ch;
          if (id.length === 8) {
            return id;
          }
        }
      }
    }
  }
  return id;
}

function safePostcardPath(id: string): string | null {
  if (!isValidPostcardId(id)) {
    return null;
  }
  const resolved = path.resolve(POSTCARDS_DIR, `${id}.json`);
  if (!resolved.startsWith(POSTCARDS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

async function persistIndex(): Promise<void> {
  await writeFileAtomic(INDEX_PATH, JSON.stringify(indexState));
}

async function rebuildIndexFromDisk(): Promise<IndexManifest> {
  const files = await fs.readdir(POSTCARDS_DIR);
  const entries: IndexEntry[] = [];
  let totalBytes = 0;

  for (const file of files) {
    if (!file.endsWith('.json')) {
      continue;
    }
    const id = file.slice(0, -5);
    if (!isValidPostcardId(id)) {
      continue;
    }
    const fullPath = path.join(POSTCARDS_DIR, file);
    try {
      const stat = await fs.stat(fullPath);
      const raw = await fs.readFile(fullPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PostcardRecord>;
      const createdAtMs =
        typeof parsed.createdAt === 'string'
          ? Date.parse(parsed.createdAt) || stat.mtimeMs
          : stat.mtimeMs;
      entries.push({
        id,
        createdAt: createdAtMs,
        lastAccessedAt: stat.atimeMs || createdAtMs,
        bytes: stat.size,
        pinned: parsed.pinned === true,
      });
      totalBytes += stat.size;
    } catch {
      // Skip unreadable or corrupted individual files during recovery
    }
  }

  return {
    version: 1,
    totalBytes,
    entries,
  };
}

export async function initStore(): Promise<void> {
  if (
    process.env.NODE_ENV === 'production' &&
    !process.env.VESPER_DATA_DIR &&
    !process.env.DATA_DIR
  ) {
    console.warn(
      `[vesper] Warning: storing postcards at default ephemeral path "${DATA_DIR}". Set VESPER_DATA_DIR to a persistent volume in production.`
    );
  }
  await fs.mkdir(POSTCARDS_DIR, { recursive: true });

  await runWithIndexLock(async () => {
    try {
      const raw = await fs.readFile(INDEX_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<IndexManifest>;
      if (
        parsed.version === 1 &&
        typeof parsed.totalBytes === 'number' &&
        Array.isArray(parsed.entries)
      ) {
        indexState = {
          version: 1,
          totalBytes: parsed.totalBytes,
          entries: parsed.entries,
        };
        return;
      }
    } catch {
      // Fall through to rebuild
    }

    indexState = await rebuildIndexFromDisk();
    await persistIndex();
  });
}

async function evictIfNeeded(): Promise<void> {
  const needsEviction =
    indexState.entries.length > MAX_POSTCARDS ||
    indexState.totalBytes > MAX_TOTAL_BYTES;
  if (!needsEviction) {
    return;
  }

  const targetCount = Math.floor(MAX_POSTCARDS * EVICT_TARGET_RATIO);
  const targetBytes = Math.floor(MAX_TOTAL_BYTES * EVICT_TARGET_RATIO);

  const candidates = indexState.entries
    .filter((entry) => !entry.pinned)
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

  const removedIds = new Set<string>();

  for (const candidate of candidates) {
    if (
      indexState.entries.length - removedIds.size <= targetCount &&
      indexState.totalBytes <= targetBytes
    ) {
      break;
    }
    const targetPath = safePostcardPath(candidate.id);
    if (targetPath) {
      try {
        await fs.unlink(targetPath);
      } catch {
        // File may already be absent
      }
    }
    removedIds.add(candidate.id);
    indexState.totalBytes = Math.max(0, indexState.totalBytes - candidate.bytes);
  }

  if (removedIds.size > 0) {
    indexState.entries = indexState.entries.filter(
      (entry) => !removedIds.has(entry.id)
    );
  }
}

export interface CreatePostcardInput {
  caption: string;
  mimeType: 'image/webp' | 'image/jpeg';
  imageDataUrl: string;
  recipe: AcousticRecipe;
}

export async function savePostcard(
  input: CreatePostcardInput
): Promise<PostcardRecord> {
  let id = generateId();
  let targetPath = safePostcardPath(id);
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!targetPath) {
      id = generateId();
      targetPath = safePostcardPath(id);
      continue;
    }
    try {
      await fs.access(targetPath);
      id = generateId();
      targetPath = safePostcardPath(id);
    } catch {
      break;
    }
  }

  if (!targetPath) {
    throw new Error('Failed to generate unique postcard id');
  }

  const now = Date.now();
  const record: PostcardRecord = {
    version: 1,
    id,
    createdAt: new Date(now).toISOString(),
    caption: input.caption,
    mimeType: input.mimeType,
    imageDataUrl: input.imageDataUrl,
    recipe: input.recipe,
  };

  const serialized = JSON.stringify(record);
  const byteSize = Buffer.byteLength(serialized, 'utf8');

  await writeFileAtomic(targetPath, serialized);

  await runWithIndexLock(async () => {
    indexState.entries.push({
      id,
      createdAt: now,
      lastAccessedAt: now,
      bytes: byteSize,
      pinned: false,
    });
    indexState.totalBytes += byteSize;
    await evictIfNeeded();
    await persistIndex();
  });

  return record;
}

export async function getPostcardById(id: string): Promise<PostcardRecord | null> {
  const targetPath = safePostcardPath(id);
  if (!targetPath) {
    return null;
  }

  let raw: string;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
  } catch {
    return null;
  }

  let record: PostcardRecord;
  try {
    record = JSON.parse(raw) as PostcardRecord;
  } catch {
    return null;
  }

  // Update LRU access timestamp asynchronously under the index mutex
  void runWithIndexLock(async () => {
    const entry = indexState.entries.find((item) => item.id === id);
    if (entry) {
      entry.lastAccessedAt = Date.now();
      await persistIndex();
    }
  }).catch(() => undefined);

  return record;
}

export function getStoreStats(): { count: number; totalBytes: number } {
  return {
    count: indexState.entries.length,
    totalBytes: indexState.totalBytes,
  };
}
