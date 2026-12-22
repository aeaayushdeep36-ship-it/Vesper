# 05 — Design System & Scrollytelling Direction: Vesper

> **Design Mandate:** Vesper is not a normal scrolling webpage with stacked cards. It is a **phone-first, audio-reactive scrollytelling cinema**—90% full-bleed photography and live acoustic motion, 10% monumental editorial typography.

## 1. Scrollytelling Study & Original Synthesis
Before designing Vesper, we studied modern editorial scrollytelling benchmarks (`racing.porsche.com`, `scrollytelling.ai/universe-to-you`, `report.adidas-group.com/2024/en`, `yesnowww.com`, `getquoti.ai`, `inversa.com`, and `sbs.com.au/theboat`) and distilled **five structural laws**—then invented an original mechanic tailored exclusively to Vesper:

| Scrollytelling Principle | What Works Across Benchmarks | How Vesper Reinvents It (Zero Copying) |
| :--- | :--- | :--- |
| **Stage as Cinema** | Full-bleed viewport stages (`racing.porsche.com`, `theboat`) where photography dominates and UI recedes. | **The Acoustic Darkroom:** A sticky `100dvh` photographic stage that never breaks into white-box cards; the photo *is* the interface. |
| **Scrubbed Continuous State** | Scroll position scrubs frames and scale bars forward and backward (`universe-to-you`). | **Scroll-Scrubbed Sound Morphing (Vesper's Signature):** Scrolling your thumb doesn't just crossfade photos—it continuously morphs live Web Audio harmony, filter cutoff, and texture density between scenes. |
| **Micro-Telemetry Anchors** | Hairline monospace live readouts (`Phase 0% · Freq 16HZ` on `inversa.com`; rolling odometers on `racing.porsche.com`). | **Acoustic Exposure Readout:** Subtle top-left monospace telemetry (`01 / 06 · D DORIAN · 890 HZ`) that ticks smoothly as you scroll through each photograph. |
| **Character-Level Ink Lighting** | Words illuminate in sync with scroll progress (`yesnowww.com`). | **Darkroom Exposure Typography:** Short 3–5 word poetic headlines develop into crisp silver-halide ink as each scene locks into focus, then soften back into shadow. |
| **Chapter Navigation Rail** | Minimalist chapter markers (`report.adidas-group.com/2024/en`) so readers never feel trapped. | **Film-Frame Perforation Rail:** 6 hairline ticks along the right thumb edge (`01`–`06` + `STUDIO`) for instant jumping or continuous thumb scrolling. |

## 2. Original Aesthetic Identity: "Nocturne Darkroom"
Vesper's visual mood is inspired by an **analog photographic darkroom at twilight**—quiet, tactile, obsidian-dark, and deeply respectful of the photograph's natural colors.

### Color Token System
- **Canvas Obsidian (`--bg-void`):** `#09090B` — Deep matte darkroom black; never pure `#000000` (avoids OLED smearing) and never indigo/purple AI gradients.
- **Silver-Halide Ink (`--ink-primary`):** `#F4F1EA` — Warm archival photo-paper off-white (`>= 14:1` contrast on darkroom scrims).
- **Muted Aperture (`--ink-secondary`):** `rgba(244, 241, 234, 0.62)` — Used strictly for monospace telemetry and subtle captions.
- **Hairline Rule (`--border-hairline`):** `rgba(244, 241, 234, 0.14)` — 1px optical dividers; zero heavy drop shadows.
- **Dynamic Adaptive Accent (`--accent-photo`):** Never hardcoded! Dynamically bound to the **current active photograph's brightest accent swatch** (e.g., `#E3A65B` amber streetlamp in *Monsoon Glass*, `#8FA89B` sage mist in *Pine Mist*), transitioning smoothly over `600ms`.

### Typography System (Intentional Editorial Pairing)
- **Display / Monumental Headings:** `Cormorant Garamond` (Light 300 & Regular 400, tight tracking `-0.025em`, `line-height: 0.96`). Conveys quiet poetic gravity—distinctly avoiding overused `Space Grotesk` or `Instrument Serif` clichés.
- **UI & Micro-Labels:** `Instrument Sans` (Medium 500, crisp legibility on 390px mobile displays—never default `Inter`).
- **Acoustic Telemetry:** `IBM Plex Mono` (Regular 400, `tabular-nums`, uppercase `letter-spacing: 0.12em`, `10px–11px`).

| Token | Mobile (`390px`) | Desktop (`1280px+`) | Usage |
| :--- | :--- | :--- | :--- |
| `--type-hero` | `clamp(3.2rem, 14vw, 4.4rem)` | `clamp(4.5rem, 7vw, 6.8rem)` | Act 0 wordmark (`Vesper`) |
| `--type-chapter` | `clamp(2.2rem, 9.5vw, 3.1rem)` | `clamp(3.2rem, 5vw, 4.8rem)` | 2–4 word scene headlines (*Rain on Glass.*) |
| `--type-whisper` | `0.95rem` (max 1 line) | `1.05rem` | Single-line sensory caption under headline |
| `--type-mono` | `0.6875rem` (`11px`) | `0.75rem` (`12px`) | Frequency, key signature, chapter index (`01 / 06`) |

## 3. Phone-First (`390×844`) 8-Act Scrollytelling Choreography

Every screen is designed **for a 390px portrait smartphone first**, using `100dvh`, `env(safe-area-inset-top)`, and `env(safe-area-inset-bottom)`. On desktop (`>= 768px`), the experience gracefully expands into a wide darkroom cinema stage with subtle peripheral letterboxing and keyboard shortcuts (`Space`, `1–4`, `↑/↓`).

### Persistent Floating Chrome (Minimal, Non-Intrusive)
- **Top Edge (`padding-top: max(16px, env(safe-area-inset-top))`):**
  - Left: `VESPER` wordmark (`IBM Plex Mono`, `11px`, tracked) + subtle pulsing 4px acoustic dot when audio is live.
  - Right: Hairline action trigger **`+ Your Photo`** (jumps straight to Act 7 Studio at any moment).
- **Right Edge (Vertically Centered):** 6 hairline 8px ticks + 1 circle for Studio—the active tick widens to `20px` in `--accent-photo`.
- **Bottom Safe-Area Thumb Zone (`bottom: max(16px, env(safe-area-inset-bottom))`):** Persistent **4-Swatch Stem Dock** (appears once audio is unlocked).

### Act-by-Act Scroll Storyboard

1. **Act 0 — The Darkroom Curtain (`0%–12%` scroll, `100dvh`)**
   - **Visual:** Full-bleed *Monsoon Glass* (`01-monsoon-glass.jpg`) slightly dimmed behind a radial aperture vignette (`opacity: 0.72`).
   - **Copy (10% Rule):** Monumental centered display title **`Vesper`** with one 6-word whisper below: *Every photograph holds a quiet sound.*
   - **Interaction:** One centered circular hairline ring (`72px × 72px`) with **`Tap to listen`**. Tapping unlocks Web Audio, smoothly lifts the vignette to `100%` photographic clarity, blooms the rain soundscape over `0.8s`, and reveals a subtle downward hairline cue (`Scroll to listen`).

2. **Acts 1 to 6 — The Six Scrubbed Photographic Chapters (`12%–84%` scroll; 6 sticky runways × `160dvh`)**
   - **Mechanics:** As the user scrolls continuously through each runway:
     - `0.00 → 0.25`: Incoming photograph opens via a smooth opacity + gentle `scale(1.06 → 1.0)` darkroom lens settle; live Web Audio morphs smoothly from the previous scene's scale and filter cutoff into the new scene's recipe.
     - `0.25 → 0.70`: Scene holds in full-bleed clarity. Top-left monospace telemetry updates (`02 / 06 · F LYDIAN · 1,840 HZ`). A single 2–4 word display headline (*Salt & Amber.*, *Dawn in Cedar.*, *Wet Sodium.*, *Midnight Desk.*, *After the Light.*) settles in the calm upper-third negative space of each photograph.
     - `0.70 → 1.00`: Headline fades upward with subtle opacity decay; audio begins cross-interpolating toward the next photograph.
   - **Visual Guarantee:** All 6 bundled photographs in `images/` were specifically composed with calm negative space in the upper third so monumental headlines achieve effortless legibility without heavy black boxes.

3. **Act 7 — The Darkroom Studio (`84%–100%` scroll, `100dvh`)**
   - **Visual:** Smoothly transitions to a tactile darkroom aperture frame (`9:16` live canvas) ready for the visitor's own camera roll.
   - **Headline:** *Hear your own.*
   - **Primary Action:** Single prominent archival off-white button **`Choose a Photo`**.
   - **Once Uploaded:** The user's photo fills the entire `100dvh` screen immediately; a `350ms` horizontal exposure scanline sweeps down the image as the 4 swatches populate in the bottom Stem Dock and the bespoke soundscape swells in.
   - **Secondary Action:** **`Publish Postcard`** opens the bottom sheet to add a 60-character caption, persist to Embarko (`vesper.embarko.app/p/{id}`), copy/share the link, or download the 9:16 Sonic Postcard PNG.

## 4. The Thumb-Zone 4-Swatch Stem Dock (Interactive Signature)
Pinned cleanly above the bottom home indicator (`height: 68px`, `margin: 0 16px`), styled with ultra-subtle darkroom translucency (`rgba(9, 9, 11, 0.72)`, `1px solid var(--border-hairline)`):
- Contains **4 equal color pills** rendered in the photo's exact 4 extracted hex colors.
- Inside each swatch: tiny `9px` monospace role (`SUB`, `CHORD`, `AIR`, `SHIMMER`) + a hairline live audio level bar.
- **Tap a swatch:** Toggles mute/unmute for that stem (muted swatch dims to `25%` opacity with a clean strikethrough).
- **Long-press a swatch:** Solos that stem so users (and demo viewers!) can hear how each color literally maps to its own acoustic layer.
- Above the 4 swatches sits a `14px`-tall hairline **live waveform canvas** (`AnalyserNode` time-domain curve drawn in `--ink-primary` at `1.25px` stroke).

## 5. Downloadable 9:16 Sonic Postcard PNG Spec (`1080×1920`)
Rendered offscreen via Canvas when the user taps **Save Story Card**:
- Full-bleed matte `#09090B` archival frame with `64px` outer darkroom margin.
- Centered `4:5` crop of the user's photograph with crisp hairline border.
- Directly below the photo: a `28px`-tall horizontal **4-color acoustic bar** (the 4 extracted swatches) + static snapshot of the photo's waveform.
- Bottom footer: User's caption in `Cormorant Garamond` (left) + acoustic key/frequency & `vesper.embarko.app/p/{id}` in `IBM Plex Mono` (right).

## 6. Anti-AI-Slop Guardrails (Mandatory Design Audit)
Before shipping, verify **zero** instances of the following:
- No glowing neon borders, no purple/indigo radial mesh blobs, no heavy `backdrop-blur-2xl` frosted SaaS cards.
- No multi-column feature grids, no fake testimonials, no unverified stat counters, no raw emojis as UI icons (use custom `1.25px` geometric SVG icons only).
- No `Inter` or `Space Grotesk + Instrument Serif` font pairings.
- No text exceeding 12 words per scrollytelling chapter—let the photographs and sound carry 90% of the emotional weight.
