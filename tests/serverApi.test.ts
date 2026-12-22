import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const TEST_PORT = 3891;

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function requestLocal(
  method: string,
  reqPath: string,
  bodyObj?: unknown
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: TEST_PORT,
        path: reqPath,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Express 5 production server end-to-end API & CSP verification', () => {
  const dataDir = path.join(process.cwd(), 'data', `test-smoke-${Date.now()}`);
  let serverProc: ReturnType<typeof spawn> | null = null;

  before(async () => {
    fs.mkdirSync(dataDir, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(process.execPath, ['dist-server/index.js'], {
        env: {
          ...process.env,
          PORT: String(TEST_PORT),
          DATA_DIR: dataDir,
          NODE_ENV: 'production',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      serverProc = proc;

      const timer = setTimeout(() => {
        reject(new Error('Server failed to start within 8s'));
      }, 8000);

      proc.stdout?.on('data', (chunk: Buffer) => {
        if (chunk.toString('utf8').includes('listening')) {
          clearTimeout(timer);
          resolve();
        }
      });

      proc.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited prematurely with code ${String(code)}`));
      });
    });
  });

  after(() => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM');
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on Windows
    }
  });

  it('serves /api/health, / with blob-enabled CSP, and preserves all 6 test fixture JPEGs', async () => {
    const health = await requestLocal('GET', '/api/health');
    assert.equal(health.status, 200);
    const parsed = JSON.parse(health.body) as { ok: boolean; status: string };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.status, 'healthy');

    const root = await requestLocal('GET', '/');
    assert.equal(root.status, 200);
    const csp = String(root.headers['content-security-policy'] ?? '');
    assert.ok(csp.includes('blob:'), `Expected blob: in CSP, got: ${csp}`);
    assert.equal(root.body.includes('/scenes/'), false);

    const fixtureJpgs = fs
      .readdirSync(path.join(process.cwd(), 'images'))
      .filter((name) => name.endsWith('.jpg'));
    assert.equal(fixtureJpgs.length, 6);
  });

  it('persists and retrieves a 24-slice spatial postcard via POST /api/postcards, GET /api/postcards/:id, and GET /p/:id', async () => {
    // Minimal valid JPEG signature bytes
    const jpegBuf = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
      0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const imageDataUrl = `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;

    const slices = Array.from({ length: 24 }, (_, i) => ({
      index: i,
      luminance: 0.4,
      warmth: 0.1,
      edgeEnergy: 0.3,
      saturation: 0.5,
      hue: 200,
      verticalCentroid: 0.5,
      hex: '#445566',
    }));

    const recipe = {
      mode: 'dorian',
      rootMidi: 50,
      warmth: -0.2,
      brightness: 0.42,
      contrast: 0.51,
      texture: 0.38,
      filterCutoffHz: 1180,
      reverbWet: 0.62,
      bpm: 74,
      lens: 'nocturne',
      slices,
      swatches: [
        { role: 'sub', hex: '#141820', label: 'Shadow', gain: 0.82, muted: false },
        { role: 'chord', hex: '#38465A', label: 'Midtone', gain: 0.74, muted: false },
        { role: 'air', hex: '#68798E', label: 'Mist', gain: 0.61, muted: false },
        { role: 'shimmer', hex: '#C8A97E', label: 'Highlight', gain: 0.55, muted: false },
      ],
    };

    const createdRes = await requestLocal('POST', '/api/postcards', {
      caption: 'Smoke Test Frame',
      imageDataUrl,
      recipe,
    });
    assert.equal(createdRes.status, 201, createdRes.body);
    const created = JSON.parse(createdRes.body) as { id: string; url: string };
    assert.match(created.id, /^[A-Za-z0-9_-]{8,16}$/);

    const fetchedRes = await requestLocal('GET', `/api/postcards/${created.id}`);
    assert.equal(fetchedRes.status, 200);
    const fetched = JSON.parse(fetchedRes.body) as {
      caption: string;
      recipe: { slices: unknown[]; bpm: number; lens: string };
    };
    assert.equal(fetched.caption, 'Smoke Test Frame');
    assert.equal(fetched.recipe.slices.length, 24);
    assert.equal(fetched.recipe.bpm, 74);
    assert.equal(fetched.recipe.lens, 'nocturne');

    const pageRes = await requestLocal('GET', `/p/${created.id}`);
    assert.equal(pageRes.status, 200);
    assert.ok(pageRes.body.includes('<div id="root"></div>'));

    const missingRes = await requestLocal('GET', '/api/postcards/nonexistent00');
    assert.equal(missingRes.status, 404);
  });
});
