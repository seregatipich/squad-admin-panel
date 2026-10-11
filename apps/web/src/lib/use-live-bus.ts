import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getLiveBus, type LiveEvent } from './live-bus';

/**
 * Calls `handler` for every live-bus event of `type` while the component is mounted.
 *
 * @param type Event type to listen for; it also tells the server this tab wants
 *   the opt-in types (chat, combat, …) pushed.
 * @param handler Receives each matching event. The latest function is always
 *   called, so it may close over fresh props and state without being memoised;
 *   a new identity never resubscribes (a resubscribe makes the server replay
 *   its buffered tail).
 * @param enabled `false` keeps the tab unsubscribed, so the server neither
 *   pushes the type nor replays its buffered frames on subscribe. Defaults to `true`.
 */
export function useLiveSubscription<T extends LiveEvent['type']>(
  type: T,
  handler: (event: Extract<LiveEvent, { type: T }>) => void,
  enabled = true,
): void {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const bus = getLiveBus();
    // Passing `type` declares interest, so opt-in types (chat, combat, …) are
    // pushed to this tab only while a consumer is mounted.
    return bus.subscribe((event) => {
      if (event.type === type) handlerRef.current(event as Extract<LiveEvent, { type: T }>);
    }, type);
  }, [type, enabled]);
}

function subscribeToBusState(callback: () => void): () => void {
  return getLiveBus().onStateChange(callback);
}

function getBusState() {
  return getLiveBus().state();
}

/**
 * Current live-bus connection state. `subscribe` and the snapshot getters are
 * module-level so their identity is stable across renders: an inline subscribe
 * would make React unsubscribe and resubscribe on every render.
 */
export function useLiveBusState() {
  return useSyncExternalStore(subscribeToBusState, getBusState, () => 'closed' as const);
}
