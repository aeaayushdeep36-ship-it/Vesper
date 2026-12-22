import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

let serverPromise: Promise<ViteDevServer> | null = null;

async function getViteServer(): Promise<ViteDevServer> {
  if (!serverPromise) {
    serverPromise = createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    }).catch((err: unknown) => {
      serverPromise = null;
      throw err;
    });
  }
  return serverPromise;
}

function normalizePosixSrcPath(posixSrcPath: string): string {
  if (posixSrcPath.includes('\\')) {
    throw new Error(`Expected POSIX /src/... path, received backslashes: "${posixSrcPath}"`);
  }
  const normalized = posixSrcPath.startsWith('/') ? posixSrcPath : `/${posixSrcPath}`;
  const posixNormalized = path.posix.normalize(normalized);
  if (!posixNormalized.startsWith('/src/') || posixNormalized.includes('/../')) {
    throw new Error(`Module path must stay under /src/: "${posixSrcPath}"`);
  }
  return posixNormalized;
}

export async function loadSrcModule<T>(posixSrcPath: string): Promise<T> {
  const normalizedPath = normalizePosixSrcPath(posixSrcPath);
  const server = await getViteServer();
  return (await server.ssrLoadModule(normalizedPath)) as T;
}

export async function closeLoader(): Promise<void> {
  if (!serverPromise) {
    return;
  }
  const pending = serverPromise;
  serverPromise = null;
  const server = await pending;
  await server.close();
}
