'use client';
import { useSyncExternalStore } from 'react';
import { DateTime, type RelativeLabels } from '@/components/ui';
import { useIntlLocale } from '@/i18n/LocaleProvider';

const RELATIVE_LABELS: RelativeLabels = {
  justNow: 'только что',
  secondsAgo: (n) => `${n} с назад`,
  minutesAgo: (n) => `${n} мин назад`,
  hoursAgo: (n) => `${n} ч назад`,
  daysAgo: (n) => `${n} д назад`,
};

const TICK_MS = 5000;

/**
 * One clock for every `RelativeTime` on the page: a card per server used to
 * start its own interval. The interval runs while at least one label is
 * mounted and every label re-renders once per tick.
 */
let clockMs = Date.now();
let clockTimer: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();

function subscribeToClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (clockListeners.size === 1) {
    clockMs = Date.now();
    clockTimer = setInterval(() => {
      clockMs = Date.now();
      for (const notify of clockListeners) notify();
    }, TICK_MS);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}

/**
 * While no label is mounted the clock does not run, so a value older than one
 * tick is refreshed before the first label reads it. Repeated reads within a
 * tick return the same number, as `useSyncExternalStore` requires.
 */
function readClock(): number {
  if (clockListeners.size === 0 && Date.now() - clockMs >= TICK_MS) clockMs = Date.now();
  return clockMs;
}

/** Относительное время, которое пересчитывается раз в пять секунд общим таймером. */
export function RelativeTime({ ts }: { ts: string }) {
  const locale = useIntlLocale();
  const now = useSyncExternalStore(subscribeToClock, readClock, readClock);
  return (
    <DateTime
      value={ts}
      locale={locale}
      mode="relative"
      now={now}
      relativeLabels={RELATIVE_LABELS}
      fallback="—"
    />
  );
}
