# Vesper — Warm Darkroom Optics UI Implementation Plan

A production blueprint for building the **Warm Darkroom Optics** interface for **Vesper** (`D:\Freelance\Vesper`), matching the four concept visuals (`01-act1-hero-warm-darkroom.png`, `02-act3-four-stems-chladni.png`, `03-desktop-studio-64-36.png`, `04-mobile-studio-9-16.png`) and the 10-second optical prism motion study while keeping every control wired to Vesper's real Web Audio and export engines.

## 1. Visual Constitution and Hard Constraints

Every screen, shader, and component must obey these non-negotiable visual and product rules:

| Rule | Specification |
| :--- | :--- |
| **Polarity & Ground** | Matte espresso-obsidian (`#0E0B09`) with upper-left tungsten key wash (`#231710`). Never use beige, cream, white archival borders, or neon cyber-HUD cyan/magenta. |
| **Color Palette** | Primary amber `#F2B463`, burnt copper `#C97A2B`, cool slate `#7C8FA6`, warm ivory ink `#F4EFE8`, muted ink `rgba(244,239,232,0.58)`, hairline `rgba(244,239,232,0.14)`. |
| **Typography Triad** | Display `Archivo` (`500`, `700`, `800`), Editorial Italic Splice `Instrument Serif` (`400`, `400i`), Telemetry Mono `IBM Plex Mono` (`400`, `500`). Static weights only; zero `font-variation-settings` animation. |
| **Single Liquid Glass Layer** | `rgba(20, 15, 12, 0.68)`, `backdrop-filter: blur(18px)`, `1px solid rgba(242, 180, 99, 0.20)`. Never stack glass panels on top of glass panels. |
| **Zero Hardcoded Photos** | Never embed stock, preset, or `/images/` fixture photos anywhere in the production UI. Pre-upload acts use pure optical glass, caustics, and Chladni waves; the Studio only renders the user's own uploaded, pasted, or captured photograph. |
| **Zero AI-Slop Copy** | No 2–4 sentence marketing paragraphs over visuals. Every label must read like Leica or Teenage Engineering hardware typography: short, functional, uppercase mono or 3-word editorial headlines. |
| **Performance Floor** | 60fps on mobile (`375–430px`) and desktop (`1440px+`), capped DPR (`<= 1.5`–`1.75`), compositor-only scroll transforms (`transform`, `opacity`), and full `prefers-reduced-motion` support. |

## 2. Screen-by-Screen Visual Blueprint

### Act 1 — Hero Aperture (`01-act1-hero-warm-darkroom.png` + Motion Video)

- **Top Bar:** Left-aligned stacked wordmark `VESPER` (`Archivo 800`, wide tracking) with `OPUS 01 · OPTICAL AUDIO INSTRUMENT` (`IBM Plex Mono`, 9px) directly beneath. Right-aligned single liquid-glass pill `+ Photo`.
- **Left Vertical Progress Rail:** Thin vertical hairline on the far left with 5 horizontal tick marks (`01` through `05`). Active tick glows amber and expands to `01 / RESONANCE` (or the current act label).
- **Center Focal Hero:**
  - Two-line poster headline centered in the upper half: `HEAR WHAT` (`Archivo 800`, `#F4EFE8`) over `LIGHT remembers.` (`LIGHT` in `Archivo 800`, `remembers.` in italic `Instrument Serif`, `#F2B463`).
  - Single-line micro-caption centered directly below: `AN OPTICAL PHOTO-TO-AUDIO INSTRUMENT` (`IBM Plex Mono`, 11px, `0.2em` tracking). No paragraph copy.
  - **3D Smoked-Crystal Squircle Slab:** Positioned directly beneath and slightly overlapped by the bottom edge of `LIGHT remembers.`. Rendered from an elevated 3/4 optical-bench perspective (~32° pitch, rotated ~45° in diamond orientation) as a thick, beveled rounded-square glass block with:
    - Physical glass refraction (`IOR ~1.52`), smoked amber-obsidian absorption, and crisp champagne/bronze corner speculars (strictly zero neon-green or magenta rainbow edges).
    - Directional darkroom contact shadow cast toward the bottom-right.
    - **Radial star-burst golden caustic light rays** fanning outward onto the matte table surface with a warm focal caustic hot-spot at the bottom-right, subtly pulsing with pointer tilt and live audio RMS.
- **Bottom Action Dock:** Centered horizontal triad: `→ Choose Photo` (text button), a centered liquid-glass pill containing an animated 5-bar amber waveform + `▶ Hear Light` (toggles `previewSynth.toggleHearLight()`), and `+ Take Photo` (text button).
- **Footer Telemetry:** Ultra-subtle single hairline strip at bottom: `OPTICAL FREQUENCY MAPPING · SPECTRAL HARMONICS · DROP IMAGE TO TRANSLATE` on the left, `LOCAL · STEREO 48KHZ` on the right.

### Act 2 — Refraction (`200svh` Scroll Segment)

- **Layout:** Left 5 columns hold `02 / 05 · REFRACTION`, stacked `COLOR / becomes / CHORD.`, and a single crisp technical line (`24 vertical scan slices · luminance to harmony`).
- **3D Prism Continuity:** The Act 1 crystal slab glides smoothly to the right half of the viewport, rotates smoothly in 3D, and illuminates internal warm copper, amber, and slate dichroic ribbons.
- **Bottom Ruler:** Full-width 24-tick hairline ruler (`SLICE 01`, `06`, `12`, `18`, `24`) anchored to the bottom edge.

### Act 3 — The Four Stems (`02-act3-four-stems-chladni.png`)

- **Strict Non-Overlapping Split:** The background 3D prism fades cleanly out during Act 3 so zero background geometry collides with the ledger.
- **Left Column (`cols 1–4`):** Giant stacked headline `FOUR` / `living` (amber italic) / `VOICES.` with a minimal prompt (`Select a voice to audition`).
- **Right Column (`cols 5–12`) — Vertical Stack:**
  1. **Top Half — Machined Optical Resonance Chamber:** Rounded anodized darkroom bezel (`border-radius: 16px`, warm top specular rim, `OPTICAL RESONANCE CHAMBER — CHLADNI WAVEFORM SPECTRUM` engraved header, four corner registration crosshairs `+` / `⌖`) housing a recessed stadium/pill glass lens with `0°`, `90°`, `180°`, `270°` degree markings and live glowing concentric amber/copper/slate Chladni standing-wave contours (`ChladniChamber.tsx`).
  2. **Bottom Half — Four-Stem Interactive Ledger:** Placed strictly below the chamber bezel with zero overlap. Four horizontal hairline rows:
     - `01 · SUB · shadow weight · 60 Hz`
     - `02 · CHORD · hue harmony · F#4`
     - `03 · AIR · highlight drift · 8 kHz`
     - `04 · SHIMMER · grain sparkle · 14 kHz`
     - Active row displays a glowing amber status dot, amber text highlight, subtle tungsten row fill, and a horizontal mini-meter bar on the right. Clicking any row triggers `previewSynth.auditionStem(role)` and morphs the Chladni harmonic mode.

### Act 4 — Lenses & Touch-to-Hear (`160svh`) & Act 5 — Open Chamber (`120svh`)

- **Act 4:** Vertically centered split. Left holds `TUNE THE glass.` + three acoustic lens radio pills (`Natural`, `Nocturne`, `Prism`). Right holds a vertically centered `9:16` Touch-to-Hear optical aperture (`max-height: 60svh`, four copper viewfinder corner brackets, `9:16 · TOUCH TO HEAR` badge) that lets the user press and drag to trigger `previewSynth.startPlaygroundProbe(nx, ny, lens)` with a live Leica reticle and note pill.
- **Act 5:** Centered liquid-glass Open Chamber portal (`ENTER THE chamber.`, `JPG · PNG · WEBP · PROCESSED LOCALLY`, `LOAD PHOTOGRAPH` amber primary pill, `LIVE CAMERA` secondary pill). Dragging any image anywhere on the window illuminates a full-viewport drop veil (`Release to compose`) and transitions via a 680ms radial iris shockwave into the Studio.

### Post-Upload Studio — Desktop `64/36` (`03-desktop-studio-64-36.png`) & Mobile `100dvh` (`04-mobile-studio-9-16.png`)

- **Viewport Lock:** `height: 100dvh; overflow: hidden;` (`data-view="studio"` locks page scroll). Background WebGL shader renders a soft, breathing, photo-palette-matched darkroom aura (zero live CSS `blur(64px)`).
- **Print Stage (64% Left on Desktop / Upper Stage on Mobile):**
  - Top bar: `← Story` pill, `SLICE XX / 24` mono readout (desktop), or italic `Vesper` wordmark + icon-only Camera / Upload / Export buttons (mobile).
  - **Developed Print Bezel:** User's photograph framed in a tight 1px smoked dichroic glass bezel (zero white polaroid border) with:
    - **1.5px glowing amber vertical scanline** driven at 60fps by `soundEngine.getPlayheadPhase()` via `translate3d`.
    - **Concentric Calibrated Leica Optical Reticle (`56×56px`):** Appears on pointer-down/drag anywhere on the photo (`probePixelAt(analysis, nx, ny)` + `soundEngine.triggerProbe(sample)`), with inner/outer rings, amber crosshairs, and a floating liquid-glass chip (`F#4 · #C89B6E`).
  - **Scrubbable 24-Tick Micro-Ruler:** Directly beneath the photo (`01 · 06 · 12 · 18 · 24`); dragging or pressing `←`/`→` scrubs `soundEngine.setPlayheadPhase(nx)`.
- **Tactile Hardware Console (Floating Rounded Right Card on Desktop / Docked Bottom Deck on Mobile):**
  - **Desktop Top Actions:** 3-button pill strip (`Camera`, `+ Photo`, amber `Export`) + italic photo title and mono telemetry (`KEY · BPM · KELVIN`).
  - **Transport & Lens Row:** `60×60px` **brushed anodized bronze Play/Pause disc** (conic metallic sheen + audio-reactive outer amber ring) beside a 3-position sliding capsule (`Natural | Nocturne | Prism`).
  - **4 Vertical Stem Faders (`SUB`, `CHORD`, `AIR`, `SHIMMER`):** Recessed dark track well with glowing amber GPU `scaleY()` live meter fill, **flanking precision dB tick marks** on both sides, **knurled brushed-bronze rectangular fader cap**, OP-1 Field drag-only dB tooltip (`-2.6 dB`), and `26×26px` `M` / `S` toggle badges with invisible `44×44px` touch hit targets (`inset: -9px`).

## 3. Recommended Rendering Architecture for Photorealistic Fidelity

To achieve the exact photorealistic 3D beveled crystal prism and caustics from `01-act1-hero-warm-darkroom.png` and the motion video:

| Layer | Best Implementation Choice | Why It Matches the Concept Best |
| :--- | :--- | :--- |
| **3D Crystal Prism & Floor Caustics** | **Option A (Highest Visual Fidelity):** Lightweight `three` (`WebGLRenderer`) with a custom rounded-bevel `ExtrudeGeometry` squircle mesh using `MeshPhysicalMaterial` (`transmission: 0.94`, `thickness: 1.4`, `ior: 1.52`, `roughness: 0.06`, `attenuationColor: '#3a2212'`, `clearcoat: 1.0`) + procedural studio HDR environment (`RoomEnvironment` or custom warm softbox lights) + custom GLSL caustic shader plane beneath the slab. **Option B (Zero-Dependency):** Single-pass WebGL2 3D raymarched `sdRoundBox` fragment shader (`DarkroomPrismCanvas.tsx`) with multi-step internal refraction, Fresnel environment reflections, and analytical floor caustic rays. | Option A delivers true physical glass thickness, double-sided internal reflections, and crisp beveled specular highlights identical to the concept image/video. Option B keeps the bundle zero-dependency (~115 kB gzip). |
| **Act 3 Chladni Resonance Chamber** | Dedicated `ChladniChamber.tsx` `<canvas>` inside a machined CSS darkroom bezel (`border-radius: 16px` outer frame + `border-radius: 999px` inner stadium glass lens with `0°/90°/180°/270°` ticks). | Guarantees 100% crisp alignment and zero overlap between the Chladni waveforms and the 4-row stem ledger at all aspect ratios. |
| **Studio Tactile Controls** | Pure CSS hardware shading (`conic-gradient` brushed bronze disc, `repeating-linear-gradient` flanking dB ticks and knurled metallic fader caps, GPU `transform: scaleY()` meters). | Zero image assets required, crisp at 3x Retina DPR, and instant tactile response. |

## 4. Exact Codebase Wiring Contract (`D:\Freelance\Vesper`)

Preserve all existing backend, DSP, and export integrations without breaking tests:

- **Audio Engine (`src/audio/soundEngine.ts`):** `init(recipe)`, `applyRecipe(recipe)`, `resume()`, `pause()`, `setLens(lens)`, `setStemGain(role, 0..1)`, `setStemMuted(role, bool)`, `soloStem(role | null)`, `getPlayheadPhase()`, `setPlayheadPhase(0..1)`, `triggerProbe(sample)`, `updateProbe(sample)`, `releaseProbe()`, `getWaveformData(Uint8Array(new ArrayBuffer(256)))`.
- **Pre-Upload Synth (`src/audio/previewSynth.ts`):** `toggleHearLight()`, `auditionStem(role)`, `startPlaygroundProbe(nx, ny, lens)`, `updatePlaygroundProbe(nx, ny, lens)`, `stopPlaygroundProbe()`, `getRmsLevels()`, `stopAll()`.
- **Image Analysis & Utilities:** `analyzeImageFileFull(file)`, `probePixelAt(analysis, nx, ny)`, `compressImageFile(file)`, `formatKeySignature(rootMidi, mode)`.
- **Modals & Routes:** Keep `PublishSheet` (`9:16 Video`, `WAV`, `PNG Postcard`, `Share Link`), `PostcardView` (`/p/:id`), `IosSilentHint`, and `Toast` (returns `null` when empty).
- **Shared Constants (`src/constants/acts.ts`):** Maintain 5 acts (`150 / 200 / 220 / 160 / 120svh` = `850svh`), cumulative boundaries `[0.18, 0.41, 0.67, 0.86]`, and `REVEAL_DURATION_MS = 680` so `tests/darkroomActs.test.ts` stays green.

## 5. Implementation Sequence and Verification Checklist

1. **Design Tokens & Fonts (`index.html`, `src/styles/tokens.css`, `src/styles/global.css`):** Load `Archivo`, `Instrument Serif`, and `IBM Plex Mono`; enforce `#0E0B09` ground and `data-view="studio"` scroll lock.
2. **3D Crystal Prism Stage (`src/webgl/DarkroomPrismCanvas.tsx`):** Implement the elevated 3/4 beveled smoked-crystal squircle slab with floor caustics, pointer parallax, scroll choreography, Act 3 fade-out, and 680ms upload reveal.
3. **5-Act Scrollytelling (`src/components/DarkroomStory.tsx`, `src/components/ChladniChamber.tsx`, `src/styles/scrollytelling.css`):** Build Acts 1–5 with sparse Leica-style typography, zero AI-slop paragraphs, non-overlapping Act 3 chamber + ledger, and vertically centered Act 4 Touch-to-Hear aperture.
4. **Darkroom Studio (`src/components/DarkroomStudio.tsx`, `src/styles/studio.css`):** Build the `64/36` desktop and locked `100dvh` mobile studio with brushed bronze play dial, knurled faders, flanking dB ticks, calibrated Leica reticle, inline live camera, and keyboard shortcuts (`Space`, `←/→`, `1–3`, `E`).
5. **Verification Gates:**
   - `npm run lint` (`eslint src server`) — 0 errors, 0 warnings.
   - `npm run build` (`tsc --noEmit && vite build && tsc -p tsconfig.server.json`) — clean production bundle.
   - `npm test` (`node --test tests/*.test.ts`) — 44/44 passing across 10 suites.
   - Visual verification at `1440×900` (Acts 1–5 + Desktop Studio) and `390×844` (Mobile Act 1 + Mobile Studio) against the four concept PNGs.
