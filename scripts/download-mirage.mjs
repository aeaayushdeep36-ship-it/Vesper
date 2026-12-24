import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadFile, listFiles } from '@huggingface/hub';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'public', 'models', 'mirage');

const CACTUS_REPO = 'Cactus-Compute/cactus';
const MIRAGE_REPO = 'Cactus-Compute/mirage';
const WASM_FILES = ['cactus.js', 'cactus.wasm', 'cactus.h'];

async function saveFromHub(repo, filePath, destPath) {
  const result = await downloadFile({ repo, path: filePath });
  if (!result) {
    throw new Error(`Failed to download ${repo}/${filePath}`);
  }
  if ('ok' in result && !result.ok) {
    throw new Error(`HTTP ${result.status} downloading ${repo}/${filePath}`);
  }
  const buf = Buffer.from(await result.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  return buf.length;
}

async function findLatestWasmRelease() {
  const releases = new Set();
  for await (const entry of listFiles({ repo: CACTUS_REPO, path: 'releases', recursive: false })) {
    if (entry.type === 'directory' && entry.path.startsWith('releases/')) {
      releases.add(entry.path.slice('releases/'.length));
    }
  }
  return [...releases].sort((a, b) =>
    b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' })
  );
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const releases = await findLatestWasmRelease();
  console.log('[mirage] available Cactus releases:', releases.join(', '));

  let resolvedRelease = null;
  for (const rel of releases) {
    try {
      const wasmFiles = [];
      for await (const entry of listFiles({
        repo: CACTUS_REPO,
        path: `releases/${rel}/wasm`,
        recursive: false,
      })) {
        if (entry.type === 'file') {
          wasmFiles.push(path.basename(entry.path));
        }
      }
      if (wasmFiles.includes('cactus.js') && wasmFiles.includes('cactus.wasm')) {
        resolvedRelease = rel;
        for (const file of WASM_FILES) {
          if (!wasmFiles.includes(file)) continue;
          const dest = path.join(OUT_DIR, file);
          if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
            console.log(`[mirage] already present: ${file} (${fs.statSync(dest).size} bytes)`);
            continue;
          }
          const bytes = await saveFromHub(CACTUS_REPO, `releases/${rel}/wasm/${file}`, dest);
          console.log(`[mirage] downloaded ${file} (v${rel}, ${bytes} bytes)`);
        }
        break;
      }
    } catch (err) {
      console.warn(`[mirage] skipping release ${rel}:`, err instanceof Error ? err.message : err);
    }
  }

  if (!resolvedRelease) {
    throw new Error('Could not find a Cactus release with wasm/cactus.js and wasm/cactus.wasm');
  }

  const weightsDest = path.join(OUT_DIR, 'mirage.cact');
  if (fs.existsSync(weightsDest) && fs.statSync(weightsDest).size > 15_000_000) {
    console.log(`[mirage] already present: mirage.cact (${fs.statSync(weightsDest).size} bytes)`);
  } else {
    console.log('[mirage] downloading mirage.cact (~21.6 MB)...');
    const bytes = await saveFromHub(MIRAGE_REPO, 'mirage.cact', weightsDest);
    console.log(`[mirage] downloaded mirage.cact (${bytes} bytes)`);
  }

  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        engineVersion: resolvedRelease,
        model: MIRAGE_REPO,
        weightsFile: 'mirage.cact',
        wasmFile: 'cactus.wasm',
        glueFile: 'cactus.js',
        weightsBytes: fs.statSync(weightsDest).size,
      },
      null,
      2
    )
  );

  console.log(`[mirage] ready in ${OUT_DIR} (engine v${resolvedRelease})`);
}

main().catch((err) => {
  console.error('[mirage] download failed:', err);
  process.exit(1);
});
