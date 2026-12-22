# 02 — System Architecture: Vesper

## 1. High-Level Topology (Single-Deploy Embarko Stack)
Vesper runs as a single, self-contained Node.js process on Embarko (`npm run build` followed by `npm start`), eliminating CORS complexity, external database latency, and third-party API failure modes.

```text
┌────────────────────────────────────────────────────────────────────┐
│  Mobile / Desktop Browser (Vite + React + TypeScript)              │
│                                                                    │
│  ┌──────────────────┐   ┌───────────────────┐   ┌───────────────┐  │
│  │ Scrollytelling   │   │ Image Analyzer    │   │ Web Audio DSP │  │
│  │ Engine           │──▶│ (Offscreen 96×96  │──▶│ 4-Stem Synth  │  │
│  │ (Sticky Runways  │   │  Canvas + Sobel)  │   │ + Reverb IR   │  │
│  │ + GSAP Scrub)    │   └───────────────────┘   └───────────────┘  │
│  └──────────────────┘              │                               │
│                                    ▼ (POST /api/postcards)         │
└────────────────────────────────────┼───────────────────────────────┘
                                     │ HTTPS (vesper.embarko.app)
┌────────────────────────────────────▼───────────────────────────────┐
│  Embarko Node.js Server (Express on process.env.PORT)              │
│                                                                    │
│  • Static Asset Server (dist/ + immutable cache headers)           │
│  • API Layer (/api/postcards, /api/health)                         │
│  • Security Middleware (CSP, Rate Limiter, Payload Validator)      │
│  • Atomic File Persistence (process.env.DATA_DIR || ./data)        │
└────────────────────────────────────────────────────────────────────┘
```

## 2. Repository Directory Structure

```text
vesper/
├── embarko.json                 # Persists appId across redeploys
├── package.json                 # Single root build + start scripts
├── server/
│   ├── index.ts                 # Express bootstrap, PORT binding, SPA fallback
│   ├── routes/postcards.ts      # POST /api/postcards, GET /api/postcards/:id
│   ├── storage/store.ts         # Atomic DATA_DIR persistence + LRU eviction
│   └── middleware/security.ts   # Rate limiter, headers, payload validation
├── src/
│   ├── main.tsx                 # React entry + Lenis (desktop-only smooth scroll)
│   ├── App.tsx                  # Route switch: '/' (Scrollytelling) vs '/p/:id' (Postcard)
│   ├── data/scenes.ts           # Manifest & precomputed fallback recipes for 6 scenes
│   ├── audio/
│   │   ├── imageAnalyzer.ts     # Deterministic pixel -> AcousticRecipe extractor
│   │   ├── soundEngine.ts       # 4-stem Web Audio synth + continuous morpher
│   │   ├── reverbIR.ts          # Procedural 3.5s stereo impulse response generator
│   │   └── scales.ts            # Musical scale tables (Dorian, Lydian, Minor 9th, etc.)
│   ├── scroll/
│   │   ├── useScrollytelling.ts # GSAP ScrollTrigger scrub orchestration (no mobile pin)
│   │   └── morphController.ts   # Maps scroll progress [0..1] to audio/visual blend
│   ├── components/
│   │   ├── HeroCurtain.tsx      # Act 0: Full-bleed entry + 1-tap audio unlock
│   │   ├── SceneStage.tsx       # Sticky 100dvh full-bleed photographic cinema layer
│   │   ├── ChapterOverlay.tsx   # Monumental 10% typography + live telemetry scrub
│   │   ├── ChapterRail.tsx      # Minimal 01–06 darkroom frame indicator
│   │   ├── StemDock.tsx         # Thumb-zone 4-swatch interactive audio mixer + canvas wave
│   │   ├── DarkroomUpload.tsx   # Act 7: Camera-roll upload + live recipe inspection
│   │   ├── PublishSheet.tsx     # Bottom sheet: caption, Embarko publish, PNG card export
│   │   └── PostcardView.tsx     # Dedicated /p/:id recipient view
│   └── utils/
│       ├── imageCompress.ts     # Client-side downscale to <=140 KB WebP/JPEG (strips EXIF)
│       └── storyCardExport.ts   # Offscreen 1080×1920 PNG Sonic Postcard renderer
└── public/scenes/               # Bundled 01-monsoon-glass.jpg ... 06-desert-dusk.jpg
```

## 3. Deterministic Image-to-Acoustic Pipeline (`imageAnalyzer.ts`)

Every image (bundled or user-uploaded) passes through the exact same deterministic pipeline so that identical photos always produce identical soundscapes:

1. **Normalization:** Draw source image onto an offscreen `96×96` canvas (`9,216` pixels) to guarantee `<15 ms` analysis on mobile CPUs.
2. **4-Swatch Palette Extraction:** Run deterministic k-means clustering (`k = 4`, fixed seeded centroids in sRGB) and sort the resulting 4 swatches by relative luminance (`L = 0.2126R + 0.7152G + 0.0722B`):
   - Swatch 0 (Darkest) → **Sub Drone**
   - Swatch 1 (Lower-Mid) → **Harmonic Chord**
   - Swatch 2 (Upper-Mid / Most Saturated) → **Atmosphere / Air**
   - Swatch 3 (Brightest) → **Shimmer Motes**
3. **Acoustic Feature Computation:**
   - **Warmth (`-1.0` to `+1.0`):** Mean `(R - B) / 255` weighted by saturation. Maps to musical mode:
     - `warmth < -0.15` → **Dorian** (cool, rainy, contemplative)
     - `-0.15 <= warmth < 0.05` → **Minor 9th / Aeolian** (misty, nocturnal)
     - `0.05 <= warmth < 0.22` → **Sus2 / Open 5th** (wide, twilight)
     - `warmth >= 0.22` → **Lydian / Major 9th** (golden, warm, intimate)
   - **Brightness (`0.0` to `1.0`):** Mean luminance. Maps exponentially to master low-pass filter cutoff (`620 Hz` at `0.0` up to `2,400 Hz` at `1.0`).
   - **Contrast (`0.0` to `1.0`):** Standard deviation of luminance. Controls stereo delay feedback and shimmer note density.
   - **Edge Density (`0.0` to `1.0`):** Mean 3×3 Sobel gradient magnitude across the luminance buffer.
     - High edge density (`> 0.35`, e.g., rain droplets, city lights) → higher bandpass frequency & crisp rain/shimmer texture.
     - Low edge density (`< 0.18`, e.g., desert dusk, coastal horizon) → deeper bandpass wind/ocean swell and longer reverb decay.

## 4. 4-Stem Web Audio DSP Graph (`soundEngine.ts`)

```text
[Stem 1: Sub Drone]   (Sine + Triangle -1 oct) ─▶ LPF ─▶ Gain(s1) ──┐
[Stem 2: Chord Pad]   (3-voice detuned Tri/Saw) ─▶ LPF ─▶ Gain(s2) ─┼─▶ [Convolver Reverb IR] ──┐
[Stem 3: Atmosphere]  (Looping Pink/Brown Noise)─▶ Dual BPF + Pan ─▶ Gain(s3) ──────────────────┼─▶ [Master Compressor] ─▶ [AnalyserNode] ─▶ Destination
[Stem 4: Shimmer]     (Scale-locked Bell Plucks)─▶ Ping-Pong Delay ─▶ Gain(s4) ─────────────────┘
```

- **Continuous Scroll Morphing:** Instead of tearing down and recreating audio nodes between chapters, the 4 stems remain alive once unlocked. As scroll progress moves between Chapter `i` and Chapter `i+1` (`t ∈ [0, 1]`), `morphController.ts` interpolates:
  - Target frequencies via `frequency.setTargetAtTime(lerpedFreq, now, 0.25)`
  - Filter cutoffs via `frequency.setTargetAtTime(lerpedCutoff, now, 0.20)`
  - Texture bandpass center & stereo pan depth
- **Mobile Lifecycle Safety:** Listen to `document.visibilitychange`—fade master gain to `0.0001` over `0.3s` and call `audioCtx.suspend()` when hidden; call `audioCtx.resume()` and fade back in when foregrounded.

## 5. Mobile-Safe Scrollytelling Engine (`useScrollytelling.ts`)
To avoid mobile Safari's `position: fixed` + GSAP `pin: true` spacer bugs:
- **Sticky Stage Architecture:** Wrap the 6-chapter gallery in a tall semantic scroll runway (`6 × 180dvh`). Place the full-bleed photographic canvas inside a CSS `position: sticky; top: 0; height: 100dvh;` viewport frame.
- **GSAP `ScrollTrigger` (`scrub: 0.6`, `pin: false`):** Attach lightweight scrub triggers to each chapter's runway sentinel to drive image opacity/clip-path crossfades, subtle `scale(1.06 → 1.0)` darkroom lens motion, character-by-character heading reveals, and `morphController.update(chapterIndex, progress)`.
- **Smooth Scrolling:** Initialize `Lenis` with `{ smoothTouch: false, lerp: 0.085 }` so desktop mice/trackpads get weighted cinematic inertia while touch devices retain native 120Hz OS physics.

## 6. Embarko Deployment Contract
- Server binds strictly to `process.env.PORT || 3000` on `0.0.0.0`.
- Persistent files write exclusively under `path.resolve(process.env.DATA_DIR || './data')`.
- SPA wildcard route (`GET *`) serves `dist/index.html` after `/api/*` routes so deep links like `/p/k7m2x9` resolve cleanly on direct mobile taps.
