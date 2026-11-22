'use client';

import { useSyncExternalStore } from 'react';
import { getFlashToasts, getServerFlashToasts, subscribeFlashToasts } from '@/lib/flash-toast';
import { CheckIcon } from './icons';

/** Подтверждения из {@link flashToast}; живёт внутри `ToastRegion`, которая и объявляет их. */
export function FlashToasts() {
  const toasts = useSyncExternalStore(subscribeFlashToasts, getFlashToasts, getServerFlashToasts);
  return (
    <>
      {toasts.map((toast) => (
        <div
          key={toast.id}
          data-slot="flash-toast"
          className="pointer-events-auto inline-flex items-center gap-2 rounded-card border border-line bg-surface px-3 py-2 text-sm text-ink shadow-lg"
        >
          <CheckIcon aria-hidden className="size-4 text-good" />
          {toast.message}
        </div>
      ))}
    </>
  );
}
