# Vesper — Deployment & Pre-Submission Guide (Embarko)

## Local Development & Verification (Windows PowerShell)

```powershell
npm ci
npm run lint
npm run build
node --test tests/*.test.ts
$env:PORT = 3000
$env:DATA_DIR = ".\data"
npm start
```

Open `http://localhost:3000` (or your LAN IP on a real smartphone over the same Wi-Fi network).

## Environment Contract (Embarko)
- **`PORT`**: Server binds strictly to `Number(process.env.PORT) || 3000` on `0.0.0.0`.
- **`DATA_DIR`**: Persistent storage root for `index.json` and `postcards/{id}.json` (defaults to `./data`).
- **`embarko.json`**: Persists the Embarko `appId` across redeploys.

## Build & Start Commands
- **Build command:** `npm run build` (`tsc --noEmit && vite build && tsc -p tsconfig.server.json`)
- **Start command:** `npm start` (`node dist-server/index.js`)
- **Health endpoint:** `GET /api/health`

## Pre-Submission QA Checklist
- [x] `npm run lint` exits `0` with zero errors and zero warnings.
- [x] `npm run build` exits `0` with zero TypeScript errors (strict mode + `noUncheckedIndexedAccess` + `noUnusedLocals` + `noUnusedParameters`).
- [x] `node --test tests/*.test.ts` passes all unit tests (`40/40`).
- [x] All 6 bundled scenes in `public/scenes/` are compressed under `150 KB` (`70–137 KB`, metadata stripped).
- [x] Atomic `DATA_DIR` persistence verified across simulated server restart.
- [x] Invalid ID (`/p/00000000`), path-traversal ID, spoofed image magic bytes, and `429` burst rate-limit verified.
- [ ] Deploy to `vesper.embarko.app` via Embarko and **claim the deployment immediately** so it persists beyond the 24-hour anonymous window.
- [ ] Open `vesper.embarko.app` on a real **iPhone (Safari)** and **Android phone (Chrome)** over mobile data:
  - Confirm 1-tap audio unlock produces clean stereo audio without clicks/pops.
  - Scroll all 6 scenes forward and backward; verify visual crossfades and live audio morphing.
  - Upload a >5 MB camera-roll photo, publish a postcard, copy/share `/p/{id}`, and open it in an incognito mobile tab.
