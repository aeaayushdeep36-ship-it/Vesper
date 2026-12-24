import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve('dist');
const forbiddenDirs = ['assets/aistudio'];
const forbiddenExts = new Set(['.md', '.mp4', '.mov', '.psd', '.fig', '.zip']);
const allowlistedPrefixes = ['models/mirage/'];
const maxDistBytes = 25 * 1024 * 1024; // 25 MB budget (baseline ~21.6 MB)

let totalBytes = 0;
const errors = [];

for (const rel of forbiddenDirs) {
  if (fs.existsSync(path.join(distDir, rel))) {
    errors.push(`Forbidden directory found in dist/: ${rel}`);
  }
}

if (!fs.existsSync(path.join(distDir, 'models/mirage'))) {
  errors.push('Missing required Cactus Mirage directory: dist/models/mirage/');
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(distDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      walk(full);
    } else {
      const stat = fs.statSync(full);
      totalBytes += stat.size;
      const ext = path.extname(entry.name).toLowerCase();
      const allowlisted = allowlistedPrefixes.some((p) => rel.startsWith(p));
      if (!allowlisted && forbiddenExts.has(ext)) {
        errors.push(`Disallowed asset extension in dist/: ${rel} (${(stat.size / 1e6).toFixed(2)} MB)`);
      }
    }
  }
}

walk(distDir);
if (totalBytes > maxDistBytes) {
  errors.push(
    `dist/ size ${(totalBytes / 1024 / 1024).toFixed(2)} MB exceeds ${(maxDistBytes / 1024 / 1024).toFixed(0)} MB budget`
  );
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`dist/ asset check OK: ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);
