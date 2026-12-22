import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { CloseHairlineIcon } from './Icons';

const DISMISS_STORAGE_KEY = 'vesper_ios_silent_hint_dismissed';

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua)) {
    return true;
  }
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

export interface IosSilentHintProps {
  visible: boolean;
}

export function IosSilentHint({ visible }: IosSilentHintProps): JSX.Element | null {
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(DISMISS_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [isIos, setIsIos] = useState<boolean>(false);

  useEffect(() => {
    setIsIos(isIosDevice());
  }, []);

  if (!visible || !isIos || dismissed) {
    return null;
  }

  const handleDismiss = (): void => {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISS_STORAGE_KEY, '1');
    } catch {
      // Ignore storage failures in restricted contexts
    }
  };

  return (
    <div className="vesper-ios-hint" role="note">
      <span>If quiet, check side mute switch</span>
      <button
        type="button"
        className="vesper-ios-hint__close"
        onClick={handleDismiss}
        aria-label="Dismiss silent mode hint"
      >
        <CloseHairlineIcon width={12} height={12} />
      </button>
    </div>
  );
}
