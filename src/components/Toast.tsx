import type { JSX } from 'react';

export interface ToastProps {
  message: string | null | undefined;
}

/**
 * Strictly returns null when empty so no stray dark pill ever overlaps
 * the footer or mobile instrument dock.
 */
export function Toast({ message }: ToastProps): JSX.Element | null {
  const text = message?.trim() ?? '';
  if (!text) {
    return null;
  }

  return (
    <div className="vesper-toast is-visible" role="status" aria-live="polite">
      {text}
    </div>
  );
}
