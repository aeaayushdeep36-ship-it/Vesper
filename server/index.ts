import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { securityHeaders } from './middleware/security.js';
import { postcardsRouter } from './routes/postcards.js';
import { getStoreStats, initStore } from './storage/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, '../dist');

const app = express();
const startTime = Date.now();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(securityHeaders);
app.use(express.json({ limit: '200kb' }));

// Graceful JSON parse / payload-size errors
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status?: unknown }).status;
    if (status === 413) {
      res.status(413).json({ error: 'payload_too_large' });
      return;
    }
    if (status === 400) {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }
  }
  next(err);
});

app.get('/api/health', (_req, res) => {
  const stats = getStoreStats();
  res.json({
    ok: true,
    status: 'healthy',
    uptimeSec: Math.floor((Date.now() - startTime) / 1000),
    postcardsCount: stats.count,
  });
});

app.use('/api/postcards', postcardsRouter);

// Serve static Vite build with long-lived immutable cache for hashed assets
app.use(
  express.static(distDir, {
    index: false,
    setHeaders: (res, filePath) => {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=3600');
      }
    },
  })
);

// SPA fallback for client routes (e.g., /p/:id) and 404 for unknown /api/* routes
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).json({ error: 'method_not_allowed' });
    return;
  }
  res.sendFile(path.join(distDir, 'index.html'));
});

async function bootstrap(): Promise<void> {
  await initStore();
  const port = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`[vesper] listening on http://0.0.0.0:${port}`);
  });
}

bootstrap().catch((err) => {
  console.error('[vesper] fatal startup error:', err);
  process.exit(1);
});
