/**
 * Bounded web-font loader for Canvas 2D exports (Story Card PNG & 9:16 Video).
 * Never waits on unbounded `document.fonts.ready`, which can hang if external
 * Google Fonts stylesheets are blocked or offline.
 */
export const VESPER_CANVAS_FONT_SPECS = [
  '400 50px "Instrument Serif"',
  '500 24px "Archivo"',
  '400 22px "IBM Plex Mono"',
] as const;

export async function ensureCanvasFonts(
  specs: readonly string[] = VESPER_CANVAS_FONT_SPECS,
  timeoutMs = 2500
): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document) || !document.fonts) {
    return;
  }
  const loadTasks = specs.map((spec) =>
    Promise.resolve()
      .then(() => document.fonts.load(spec))
      .catch(() => [])
  );
  let timerId: number | undefined;
  try {
    await Promise.race([
      Promise.allSettled(loadTasks),
      new Promise<void>((resolve) => {
        timerId = window.setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // Proceed cleanly with metric-matched fallback fonts
  } finally {
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
    }
  }
}
