# 01 — Product Requirements Document (PRD): Vesper

## 1. Product Vision
**Vesper** is a phone-first, audio-reactive scrollytelling website that transforms any photograph into a living ambient soundscape and publishes it as a permanent, shareable web postcard on **Embarko** (`vesper.embarko.app`).

Instead of treating an image as static media or wrapping a fragile third-party AI API, Vesper treats every photograph as an acoustic score. As a visitor scrolls through curated full-bleed photographic chapters on their phone, both the visual frame and the live four-stem procedural soundscape morph continuously in real time—culminating in a darkroom studio where the visitor uploads their own photo, mixes its four color-linked audio stems with their thumb, and publishes a permanent `vesper.embarko.app/p/{id}` link.

## 2. Challenge Alignment & Scoring Strategy
Vesper is engineered directly around the **Deploy With Embarko Student Challenge** official judging model (80% judged out of 1,000 points; 20% referrals):

| Judging Bucket | Max Points | How Vesper Wins It |
| :--- | :---: | :--- |
| **Work (Tie-Breaker #1)** | 400 | Bespoke "Nocturne Darkroom" visual craft, zero AI-slop UI, original scroll-scrubbed audio-visual narrative, and native mobile ergonomics (`390×844` first). |
| **Video (Tie-Breaker #2)** | 300 | Instant 3-second sensory hook (*"Turn any photo in your camera roll into music"*), crystal-clear 1-watch comprehension, and a natural Embarko deployment story. |
| **Reach** | 300 | Built-in sharing loop: every user creates a personal `vesper.embarko.app/p/{id}` link and downloadable 9:16 Sonic Postcard PNG ready for Instagram Stories, YouTube Shorts, and X. |

## 3. Core User Journeys

### Journey A — First-Time Visitor (Judge or Social Media Viewer on Phone)
1. Opens `vesper.embarko.app` on a mobile browser.
2. Sees a full-bleed (`100dvh`) moody photograph (*Monsoon Glass*), monumental editorial title (`VESPER`), and a single tactile audio-unlock trigger (`Tap to listen`).
3. Taps once → Web Audio unlocks cleanly with a `0.8s` fade-in; lush rain and warm Dorian chords bloom immediately.
4. Scrolls downward with their thumb through **6 curated photographic chapters**: each scroll transition crossfades the full-bleed frame while continuously morphing the live soundscape's harmony, filter cutoff, and texture density.
5. Taps any of the 4 live color swatches in the minimal bottom stem dock to mute/solo individual acoustic layers (`Sub`, `Chord`, `Air`, `Shimmer`).

### Journey B — Creator Flow (Uploading & Publishing a Personal Sonic Postcard)
1. Reaches the final scrollytelling act (or taps the persistent `+ Your Photo` button in the top bar at any time).
2. Picks any photo from their phone's camera roll (JPEG, PNG, WebP, or mobile HEIC converted by the browser).
3. Within `<300 ms`, Vesper extracts the photo's 4 dominant color swatches, luminance, warmth, and edge texture—immediately synthesizing its bespoke soundscape.
4. Optionally toggles stems to taste and enters a short poetic caption (up to 60 characters, e.g., *"Marine Drive, 7:14 PM"*).
5. Taps **Publish Postcard** → uploads compressed image + deterministic acoustic recipe to Embarko's `DATA_DIR` → receives a permanent URL (`vesper.embarko.app/p/{id}`), 1-tap Copy Link, native mobile Share Sheet (`navigator.share`), and a downloadable 9:16 **Sonic Postcard PNG**.

### Journey C — Shared Postcard Recipient
1. Taps a friend's `vesper.embarko.app/p/{id}` link from Instagram, WhatsApp, or X.
2. Lands directly on the full-bleed recipient postcard view showing the friend's photo, caption, extracted 4-color bar, and a single `Tap to hear this postcard` button.
3. Can listen, toggle the 4 stems, or tap **Make yours →** to enter Vesper's main scrollytelling experience.

## 4. Functional Requirements

| ID | Requirement | Priority |
| :--- | :--- | :---: |
| FR-01 | Bundle 6 curated 9:16 natural photographs locally so the landing experience loads instantaneously with zero external image failures. | P0 |
| FR-02 | Provide an explicit single-tap audio unlock gesture compliant with iOS Safari and Android Chrome autoplay policies. | P0 |
| FR-03 | Implement a 6-chapter full-bleed scrollytelling sequence where scroll progress (`0.0–1.0`) smoothly drives both visual transitions and live Web Audio parameter morphing. | P0 |
| FR-04 | Analyze any user-uploaded image deterministically on an offscreen `96×96` canvas to extract 4 dominant color swatches, warmth, luminance, contrast, and Sobel edge density. | P0 |
| FR-05 | Synthesize a 4-stem procedural soundscape (`Sub`, `Chord`, `Air`, `Shimmer`) using Web Audio API with algorithmic stereo reverb and zero external `.mp3`/`.wav` dependencies. | P0 |
| FR-06 | Allow real-time muting, soloing, and level adjustment of each of the 4 color-linked stems via the mobile bottom dock. | P0 |
| FR-07 | Persist published postcards to Embarko's `DATA_DIR` via `POST /api/postcards` and retrieve them via `GET /api/postcards/:id`. | P0 |
| FR-08 | Generate a client-side downloadable 9:16 Sonic Postcard PNG (photo + 4-color palette strip + caption + waveform signature + URL). | P1 |
| FR-09 | Provide a subtle non-blocking hint if the user's phone may be on hardware silent mode (iOS mute switch) while audio is playing. | P1 |
| FR-10 | Respect `prefers-reduced-motion: reduce` by replacing scroll-scrubbed spatial transforms with crisp opacity crossfades while keeping full audio interactivity. | P1 |

## 5. Non-Functional Requirements & Guardrails
- **Zero External API Fragility:** 100% deterministic client-side DSP + Embarko local disk persistence. Must survive 50,000+ viral visits with zero rate-limit failures or API bills.
- **Mobile Performance Budget:** First Contentful Paint `< 1.2s` on 4G; hero image `< 150 KB`; JS bundle `< 180 KB` gzipped; sustained `60fps` scroll on mid-range Android and iOS devices.
- **Audio Hygiene:** Zero pops, clicks, or clipping (`DynamicsCompressorNode` + `0.6s` parameter ramps); automatic pause/suspend when browser tab is backgrounded (`visibilitychange`) and clean resume on return.
- **Strict Non-Goals:** No user accounts/login walls, no public unmoderated gallery feed (prevents vandalism/NSFW risk), no third-party LLM/music-gen API calls, and no heavy 3D WebGL scenes that overheat phones.

## 6. Acceptance Criteria
1. Opening `vesper.embarko.app` on an iPhone and an Android phone renders the full-bleed hero cleanly within `100dvh` with zero horizontal overflow or overlapping text.
2. Tapping `Tap to listen` produces warm, crackle-free stereo audio within `200 ms`.
3. Scrolling from Chapter 1 (*Monsoon Glass*) to Chapter 2 (*Golden Coast*) audibly shifts both harmonic mood and texture smoothness without abrupt cuts.
4. Uploading a 12 MP camera-roll photo downscales cleanly in `< 500 ms`, updates the 4 swatches, and synthesizes a distinct soundscape.
5. Publishing a postcard returns a live `/p/{id}` URL that loads identically in an incognito mobile browser after a server restart.
