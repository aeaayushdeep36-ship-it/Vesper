# Vesper — Hear What Light Remembers

Vesper is a phone-first, zero-preset **optical photo-to-audio instrument** built for the **Deploy With Embarko Student Challenge**. Drop any photograph, capture one with your camera, or generate a procedural mathematical light plate — Vesper analyzes real pixel luminance, color temperature, and 3×3 Sobel edge energy across **24 vertical spatial slices** locally in your browser to synthesize a living four-stem Web Audio soundscape.

You can shape the sound with acoustic lenses, touch directly across the photograph to hear individual pixels, and export a **9:16 video clip**, **10-second stereo WAV**, **9:16 spectral PNG story card**, or permanent `/p/:id` sonic postcard link.

## Core Features

- **Zero Hardcoded Audio Presets:** Every sound is synthesized live in the browser from the pixels of your photograph via the Web Audio API.
- **24-Slice Spatial Scanline Engine** ([imageAnalyzer.ts](src/audio/imageAnalyzer.ts), [soundEngine.ts](src/audio/soundEngine.ts)): Slices an uploaded image into 24 vertical columns and sweeps an optical playhead across the frame, modulating lowpass filter cutoff, bandpass air, stereo shimmer notes, and tempo in real time.
- **Warm Darkroom & WebGL Optical Stage** ([DarkroomStory.tsx](src/components/DarkroomStory.tsx), [DarkroomStudio.tsx](src/components/DarkroomStudio.tsx), [DarkroomPrismCanvas.tsx](src/webgl/DarkroomPrismCanvas.tsx)): Interactive WebGL prism stage with darkroom scroll storytelling, dedicated `100dvh` studio view, and palette-reactive shaders.
- **Touch-to-Hear Optical Stage** ([OpticalStage.tsx](src/components/OpticalStage.tsx)): Touch or drag directly across the photograph to probe individual pixels on a 96×96 acoustic grid (`noteName · % LUM · #HEX`) with a stereo-panned FM/sine preview voice and optical reticle.
- **Acoustic Lenses & 4-Stem Mixer** ([EnamelMixer.tsx](src/components/EnamelMixer.tsx), [StemDock.tsx](src/components/StemDock.tsx)): Mix `Sub`, `Chord`, `Air`, and `Shimmer` stems with mute/solo controls and switch between `Natural`, `Nocturne`, and `Prism` acoustic lenses.
- **Procedural Light Plates** ([lightPlateGenerator.ts](src/audio/lightPlateGenerator.ts)): Generates mathematical optical fields (`caustic`, `prism`, `aurora`, `eclipse`) on canvas and feeds them through the same pixel-analysis pipeline.
- **Native Media Export Suite:**
  - **9:16 Video (MP4 / WebM)** via `captureStream(30)` + `MediaStreamDestination` + `MediaRecorder` ([videoExport.ts](src/utils/videoExport.ts)).
  - **10s Stereo WAV** via `OfflineAudioContext` and 16-bit PCM RIFF/WAVE encoding ([wavExport.ts](src/audio/wavExport.ts)).
  - **9:16 Spectral Story Card PNG** with the 24-slice profile and 4-swatch palette bar ([storyCardExport.ts](src/utils/storyCardExport.ts)).
- **Privacy-First Shareable Postcards** ([server/](server/)): Client-side EXIF stripping and `<= 140 KB` image compression ([imageCompress.ts](src/utils/imageCompress.ts)), Express 5 backend with atomic JSON storage under `DATA_DIR`, strict CSP and security headers, and `/p/:id` deep links.

## Project Structure

```text
├── src/
│   ├── App.tsx                 # App shell, routing (/ and /p/:id), studio/story state
│   ├── audio/                  # Image analyzer, 4-stem Web Audio engine, reverb, scales, WAV export
│   ├── components/             # DarkroomStory, DarkroomStudio, OpticalStage, mixers, export & publish UI
│   ├── webgl/                  # OpticalSlabEngine, shaders, math helpers, DarkroomPrismCanvas
│   ├── utils/                  # Image compression, story card PNG & video export helpers
│   ├── constants/              # Darkroom acts and default palette tokens
│   ├── styles/                 # Design tokens, global styles, scrollytelling & studio CSS
│   └── types/                  # Shared postcard and acoustic recipe types
├── server/
│   ├── index.ts                # Express 5 entrypoint (serves dist/, /api/*, /p/:id)
│   ├── routes/postcards.ts     # Postcard CRUD API endpoints
│   ├── storage/store.ts        # Atomic JSON persistence using DATA_DIR
│   └── middleware/security.ts  # Security headers, CSP, rate limiting, validation
├── tests/                      # Unit and server integration tests (node:test)
├── public/                     # Static public assets
├── docs/                       # Supporting documentation
└── DEPLOY.md                   # Embarko deployment guide
```

## Local Development & Verification

Requires **Node.js 22+**.

```powershell
npm install
npm run dev       # Start Vite dev server
npm run lint      # ESLint across src/ and server/
npm run build     # TypeScript check + Vite bundle + Express server build
npm test          # Run Node test suite (node --test tests/*.test.ts)
```

To run the production Express 5 server locally (PowerShell):

```powershell
$env:PORT = "3000"
$env:DATA_DIR = ".\data"
npm start
```

Open `http://localhost:3000` in your browser. Health check endpoint: `GET /api/health`.

## Deployment

See [DEPLOY.md](DEPLOY.md) for single-container Node 22 / Embarko deployment details (`PORT=3000`, `DATA_DIR=./data`, `embarko.json`).
