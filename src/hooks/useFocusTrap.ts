import { useEffect } from 'react';
import type { RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement
  );
}

/**
 * Lightweight WCAG 2.2 AA modal focus trap (2.1.2, 2.4.3).
 * - Traps Tab / Shift+Tab inside `containerRef` (queried dynamically on each keypress)
 * - Calls `onClose` on Escape
 * - Restores focus to the triggering element when closed
 * - Marks background `.dk-app` inert while open (when available)
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  isOpen: boolean,
  onClose: () => void
): void {
  useEffect(() => {
    if (!isOpen) return;

    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Set inert on sibling darkroom sections without making the modal backdrop inert
    const appRoot = document.querySelector<HTMLElement>('.dk-app');
    const inerted: HTMLElement[] = [];
    if (appRoot && containerRef.current) {
      for (const child of Array.from(appRoot.children)) {
        if (
          child instanceof HTMLElement &&
          !child.contains(containerRef.current) &&
          !child.hasAttribute('inert')
        ) {
          child.setAttribute('inert', '');
          inerted.push(child);
        }
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;

      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!active || !container.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || !container.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      for (const el of inerted) {
        el.removeAttribute('inert');
      }
      prevFocused?.focus();
    };
  }, [containerRef, isOpen, onClose]);
}
