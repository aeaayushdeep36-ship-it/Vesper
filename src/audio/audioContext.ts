/**
 * Shared singleton AudioContext provider for Vesper.
 * Prevents double-AudioContext unlock fragmentation on mobile Safari/iOS
 * and ensures consistent audioSession playback routing.
 * Note: OfflineAudioContext in wavExport.ts intentionally stays separate.
 */

let sharedCtx: AudioContext | null = null;
let didAttemptSilentUnlock = false;

export function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedCtx && sharedCtx.state === 'closed') {
    sharedCtx = null;
    didAttemptSilentUnlock = false;
  }
  if (!sharedCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    sharedCtx = new AudioCtx();
  }
  return sharedCtx;
}

/**
 * Call synchronously inside a user gesture handler (before any `await`)
 * so iOS Safari unlocks playback before async image decode/compression completes.
 */
export function unlockSharedAudioContext(): AudioContext | null {
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { audioSession?: { type: string } }) : null;
    if (nav?.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback';
    }
  } catch {
    // Unsupported or restricted audioSession
  }

  const ctx = getSharedAudioContext();
  if (!ctx) return null;

  if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
    void ctx.resume().catch(() => undefined);
  }

  if (!didAttemptSilentUnlock) {
    didAttemptSilentUnlock = true;
    try {
      const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
      src.onended = () => {
        try {
          src.disconnect();
        } catch {
          // Ignore
        }
      };
    } catch {
      // Ignore silent unlock errors on mock contexts
    }
  }

  return ctx;
}
