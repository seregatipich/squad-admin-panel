'use client';
import { useClock } from '@/lib/use-clock';

const TICK_MS = 1000;

/** `m:ss` or `h:mm:ss` since `startedAt`; `—` for an unparsable timestamp. */
export function formatSessionDuration(startedAt: string, nowMs: number): string {
  const startedMs = new Date(startedAt).getTime();
  if (Number.isNaN(startedMs)) return '—';
  const totalSeconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * The running «В сессии» time of one online member. The one-second tick lives
 * here, in a leaf, so it re-renders these few cells and not the whole clan page.
 */
export function SessionClock({ startedAt }: { startedAt: string }) {
  const nowMs = useClock(TICK_MS);
  return <>{formatSessionDuration(startedAt, nowMs)}</>;
}
