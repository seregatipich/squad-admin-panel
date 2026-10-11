import { useSyncExternalStore } from 'react';

interface Clock {
  subscribe: (listener: () => void) => () => void;
  read: () => number;
}

const clocks = new Map<number, Clock>();

/**
 * One timer per tick length, shared by every component that asks for it. The
 * interval runs while at least one component is mounted and each of them
 * re-renders once per tick, instead of every label owning an interval.
 */
function createClock(intervalMs: number): Clock {
  let now = Date.now();
  let timer: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<() => void>();

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        now = Date.now();
        timer = setInterval(() => {
          now = Date.now();
          for (const notify of listeners) notify();
        }, intervalMs);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
    // While nothing is mounted the timer does not run, so a value older than one
    // tick is refreshed before the first reader sees it. Repeated reads within
    // a tick return the same number, as `useSyncExternalStore` requires.
    read() {
      if (listeners.size === 0 && Date.now() - now >= intervalMs) now = Date.now();
      return now;
    },
  };
}

/**
 * The current time in milliseconds, refreshed every `intervalMs` by a timer
 * shared with every other caller of the same length.
 *
 * @param intervalMs Tick length. Use a constant: each distinct value gets its own timer.
 */
export function useClock(intervalMs: number): number {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = createClock(intervalMs);
    clocks.set(intervalMs, clock);
  }
  return useSyncExternalStore(clock.subscribe, clock.read, clock.read);
}
