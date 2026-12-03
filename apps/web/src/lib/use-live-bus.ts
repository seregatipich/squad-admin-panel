import type { WsServerFrame, WsSubscription } from '@squad/api-client';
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

/**
 * Subscribes to a garnison-backend `/api/v1/ws` channel while the component is
 * mounted. The latest `handler` is called without resubscribing (a resubscribe
 * would tell the server to catch up from `last_event_id` again).
 *
 * @param target Channel and, for server channels, `server_id`. `null` keeps
 *   the tab unsubscribed.
 * @param handler Receives every frame of the socket (filter by `type` / ids).
 * @param enabled `false` keeps the tab unsubscribed. Defaults to `true`.
 */
export function useLiveChannel(
  target: WsSubscription | null,
  handler: (frame: WsServerFrame) => void,
  enabled = true,
): void {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  const channel = target?.channel ?? null;
  const serverId = target?.server_id ?? null;
  const playerId = target?.player_id ?? null;
  useEffect(() => {
    if (!enabled || channel === null) return;
    const subscription: WsSubscription = {
      channel,
      ...(serverId ? { server_id: serverId } : {}),
      ...(playerId != null ? { player_id: playerId } : {}),
    };
    return getLiveBus().subscribeChannel(subscription, (frame) => {
      handlerRef.current(frame);
    });
  }, [channel, serverId, playerId, enabled]);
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
