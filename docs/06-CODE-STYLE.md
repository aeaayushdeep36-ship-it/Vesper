# 06 — Code Style, Engineering Hygiene & QA Standards: Vesper

## 1. TypeScript & Module Discipline
- **Strict Mode Mandatory:** `"strict": true`, `"noUncheckedIndexedAccess": true`, `"noUnusedLocals": true` in `tsconfig.json`. Zero `any` casts; use `unknown` + explicit runtime type guards at API boundaries.
- **Single-Responsibility Modules:** Keep audio DSP (`src/audio/*`), scroll orchestration (`src/scroll/*`), and React presentation (`src/components/*`) strictly decoupled. React components never instantiate `AudioNode`s directly—they call methods on a singleton `SoundEngine` controller.
- **Naming Conventions:**
  - Components: `PascalCase.tsx` (`StemDock.tsx`, `SceneStage.tsx`).
  - Pure logic / DSP / hooks: `camelCase.ts` (`imageAnalyzer.ts`, `useScrollytelling.ts`).
  - Constants & musical tables: `SCREAMING_SNAKE_CASE` (`SCALES_BY_MODE`, `MAX_UPLOAD_BYTES`).

## 2. Web Audio Lifecycle & Zero-Click Rules
1. **Never create `AudioContext` on page load.** Instantiate lazily inside the user's first pointer/click handler (`Tap to listen`) so iOS Safari never permanently locks the context in `suspended`.
2. **Always ramp parameter changes:** Never assign `gain.value = 0` directly (causes audible clicks on phone speakers). Always use:
   ```ts
   gainNode.gain.cancelScheduledValues(now);
   gainNode.gain.setValueAtTime(Math.max(gainNode.gain.value, 0.0001), now);
   gainNode.gain.exponentialRampToValueAtTime(Math.max(target, 0.0001), now + 0.35);
   ```
3. **Avoid per-frame GC churn:** Pre-allocate `Float32Array` / `Uint8Array` buffers once for `AnalyserNode.getByteTimeDomainData()` inside the `requestAnimationFrame` waveform loop.
4. **Teardown on unmount:** Disconnect nodes and cancel `requestAnimationFrame` loops cleanly inside `useEffect` cleanup functions.

## 3. GSAP `ScrollTrigger` & Mobile Performance Rules
1. **Wrap every GSAP setup in `gsap.context()`:**
   ```ts
   useEffect(() => {
     const ctx = gsap.context(() => {
       // ScrollTrigger definitions
     }, containerRef);
     return () => ctx.revert();
   }, []);
   ```
2. **Never use `pin: true` on mobile touch viewports.** Use CSS `position: sticky; top: 0; height: 100dvh;` containers driven by `ScrollTrigger` `scrub: 0.6`.
3. **GPU-Composited Properties Only:** Animate only `transform`, `opacity`, and `clip-path`. Never animate `top`, `height`, `margin`, or `filter: blur()` on scroll.
4. **Lenis Configuration:** Always set `smoothTouch: false` so native iOS/Android momentum scrolling is never hijacked.
5. **Reduced Motion:** Check `window.matchMedia('(prefers-reduced-motion: reduce)').matches` before initializing scroll transforms; fall back to crisp opacity transitions.

## 4. CSS & Styling Conventions
- Define all design tokens (`--bg-void`, `--ink-primary`, `--accent-photo`, typography clamp scales) in `src/styles/tokens.css`.
- Always use `100dvh` (with `100vh` fallback declared first) for full-bleed stages.
- Always pad fixed top/bottom chrome with `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)` for iPhone notches and home indicators.
- Prevent accidental pull-to-refresh jank on interactive stem drags using `touch-action: manipulation` on stem buttons.

## 5. Local Development & Windows PowerShell Workflow
Use Windows-compatible npm scripts in `package.json`:

```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build && tsc -p tsconfig.server.json",
    "start": "node dist-server/index.js",
    "lint": "eslint src server --ext .ts,.tsx"
  }
}
```

Verification commands in Windows PowerShell:
```powershell
npm ci
npm run lint
npm run build
$env:PORT=3000; $env:DATA_DIR=".\data"; npm start
```

## 6. Pre-Submission Embarko QA Checklist
Run every check before recording the demo video and submitting to Embarko:
- [ ] `npm run build` exits `0` with zero TypeScript or bundler warnings.
- [ ] Opened live `vesper.embarko.app` on a **real smartphone** (not just Chrome DevTools) over mobile data.
- [ ] Verified 1-tap audio unlock works cleanly on iOS Safari and Android Chrome with zero clicks/pops.
- [ ] Scrolled all 6 bundled scenes smoothly at 60fps; verified both visual crossfades and live audio morphing respond forward and backward.
- [ ] Uploaded a full-resolution (>5 MB) phone camera photo; verified client downscale, instant recipe extraction, and `POST /api/postcards` persistence.
- [ ] Opened the generated `/p/{id}` link in a fresh incognito mobile tab and confirmed audio + caption + photo load cleanly.
- [ ] Tested invalid URL `/p/00000000` and confirmed graceful editorial 404 fallback.
- [ ] Claimed the Embarko deployment immediately so it does not expire after 24 hours.
