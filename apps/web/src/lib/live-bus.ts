import {
  isWsServerFrame,
  WS_CLOSE,
  type WsClientMessage,
  type WsServerFrame,
  type WsSubscription,
} from '@squad/api-client';
import type { LiveEvent } from '@squad/shared-types';
import { apiResult } from './api';
import { notifyAuthFailure } from './auth-failure';
import { jitteredBackoffMs } from './ws-backoff';

export type { LiveEvent } from '@squad/shared-types';

/** Event kinds log-ingest stores when a match starts or ends. */
const MATCH_BOUNDARY_KINDS: readonly string[] = ['match.started', 'match.ended'];

/**
 * Whether a `server.events.appended` batch announces a match start or end.
 *
 * The API publishes no dedicated match frame: log-ingest stores the boundary
 * in `events`, and the events feed announces it with its kind.
 *
 * @param batch `data` of the `server.events.appended` frame.
 * @param serverId When given, the batch must also belong to this server.
 */
export function announcesMatchBoundary(
  batch: { server_id: string | null; kinds: string[] },
  serverId?: string,
): boolean {
  if (serverId !== undefined && batch.server_id !== serverId) return false;
  return batch.kinds.some((kind) => MATCH_BOUNDARY_KINDS.includes(kind));
}

export type {
  ChatChannel,
  ChatMessageLiveView as ChatMessage,
  PlayerNoteLiveView as PlayerNote,
} from '@squad/shared-types';

type LiveBusState = 'connecting' | 'open' | 'closed';

export interface LiveBusHandle {
  /**
   * Legacy (Fastify panel) event stream. garnison-backend sends no such frames,
   * so these callbacks are not called; they keep the connection alive and their
   * consumers keep their HTTP data. Each consumer moves to {@link subscribeChannel}
   * with its feature's phase.
   */
  subscribe(cb: (event: LiveEvent) => void, eventType?: LiveEvent['type']): () => void;
  /**
   * Subscribe to a channel of `GET /api/v1/ws` and receive its frames
   * (`event`, `alert`, `job`, `resync_required`; filter by `server_id`). The
   * subscription is reference-counted per target and re-sent after every reconnect.
   */
  subscribeChannel(target: WsSubscription, cb: (frame: WsServerFrame) => void): () => void;
  state(): LiveBusState;
  onStateChange(cb: (state: LiveBusState) => void): () => void;
  /** Force the singleton's WS connection to be opened (or kept alive)
   *  while the caller is mounted, even with no subscribers. Returns a
   *  release function — call it in the cleanup of useEffect to allow
   *  idle-close. Calling the release function more than once is harmless. */
  retain(): () => void;
  /** Tear down the current socket and reopen at once, bypassing backoff (ConnectionBanner's manual button). */
  forceReconnect(): void;
}

const IDLE_CLOSE_DELAY_MS = 5_000;
/** Failed reconnects in a row after which the session is probed before the next try. */
const SESSION_PROBE_AFTER_ATTEMPTS = 3;

let singleton: LiveBusHandle | null = null;

function makeLiveBus(): LiveBusHandle {
  const eventSubs = new Set<(event: LiveEvent) => void>();
  const frameSubs = new Set<(frame: WsServerFrame) => void>();
  const stateSubs = new Set<(state: LiveBusState) => void>();
  /** Channel subscriptions by target key; the server is told on 0→1 and 1→0. */
  const channelRefs = new Map<string, { target: WsSubscription; count: number }>();
  let retainCount = 0;

  let socket: WebSocket | null = null;
  let connState: LiveBusState = 'closed';
  let attempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let started = false;
  /**
   * Bumped by every `open()` and `stop()`. A session probe that was started
   * under an older generation finds that a socket was opened (for example by
   * `forceReconnect`) or the bus stopped while it waited, and drops its result
   * instead of tearing that socket down and opening another.
   */
  let generation = 0;

  const debug = (...args: unknown[]): void => {
    if (typeof console !== 'undefined' && typeof console.debug === 'function') {
      console.debug('[live-bus]', ...args);
    }
  };

  const setState = (next: LiveBusState): void => {
    if (connState === next) return;
    connState = next;
    for (const cb of stateSubs) {
      try {
        cb(next);
      } catch (err) {
        debug('state-sub threw', err);
      }
    }
  };

  const sendFrame = (frame: WsClientMessage): void => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(frame));
    } catch (err) {
      debug(`${frame.type} send failed`, err);
    }
  };

  const targetKey = (target: WsSubscription): string =>
    `${target.channel}|${target.server_id ?? ''}|${target.player_id ?? ''}`;

  /** Only the fields the server accepts (`deny_unknown_fields`). */
  const targetFields = (target: WsSubscription): WsSubscription => ({
    channel: target.channel,
    ...(target.server_id ? { server_id: target.server_id } : {}),
    ...(target.player_id != null ? { player_id: target.player_id } : {}),
  });

  const addChannelRef = (target: WsSubscription): void => {
    const key = targetKey(target);
    const entry = channelRefs.get(key);
    if (entry) {
      entry.count++;
      return;
    }
    channelRefs.set(key, { target, count: 1 });
    sendFrame({ type: 'subscribe', ...targetFields(target) });
  };

  const releaseChannelRef = (target: WsSubscription): void => {
    const key = targetKey(target);
    const entry = channelRefs.get(key);
    if (!entry) return;
    entry.count--;
    if (entry.count > 0) return;
    channelRefs.delete(key);
    sendFrame({ type: 'unsubscribe', ...targetFields(target) });
  };

  const clearReconnect = (): void => {
    if (reconnectTimer != null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearIdle = (): void => {
    if (idleTimer != null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const teardownSocket = (): void => {
    if (!socket) return;
    try {
      socket.onopen = null;
      socket.onclose = null;
      socket.onmessage = null;
      socket.onerror = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
    } catch (err) {
      debug('teardown failed', err);
    }
    socket = null;
  };

  const scheduleReconnect = (): void => {
    if (refCount() === 0) return;
    clearReconnect();
    // Джиттер: после рестарта API вкладки не должны возвращаться одновременной волной.
    const delay = jitteredBackoffMs(attempts);
    attempts++;
    debug(`reconnect in ${delay}ms (attempt ${attempts})`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void reconnect();
    }, delay);
  };

  /**
   * A browser WebSocket never exposes the 401 of a rejected upgrade, so a tab
   * whose session expired would retry forever. After repeated failures the
   * session is probed over HTTP; on 401 reconnecting stops and the tab goes to
   * the login page. Any other outcome (including a network error) keeps retrying.
   */
  const reconnect = async (): Promise<void> => {
    if (attempts >= SESSION_PROBE_AFTER_ATTEMPTS) {
      const probeGeneration = generation;
      let sessionExpired = false;
      try {
        const probe = await apiResult<void>('/api/v1/me', { discardBody: true });
        sessionExpired = !probe.ok && probe.error.status === 401;
      } catch (err) {
        debug('session probe failed', err);
      }
      if (!started || probeGeneration !== generation) return;
      if (sessionExpired) {
        stop();
        window.location.href = '/login';
        return;
      }
    }
    open();
  };

  const open = (): void => {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    generation++;
    teardownSocket();
    setState('connecting');
    let url: string;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      url = `${proto}://${window.location.host}/api/v1/ws`;
    } catch (err) {
      debug('cannot derive url', err);
      scheduleReconnect();
      return;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      debug('ws ctor threw', err);
      setState('closed');
      scheduleReconnect();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      attempts = 0;
      // A new connection starts with no subscriptions: re-declare every channel
      // a mounted consumer still listens to.
      for (const { target } of channelRefs.values()) {
        sendFrame({ type: 'subscribe', ...targetFields(target) });
      }
      setState('open');
    };

    ws.onmessage = (ev) => {
      let frame: unknown;
      try {
        frame = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      // The socket is a trust boundary: only known frame types go on.
      if (!isWsServerFrame(frame)) {
        debug('dropping unknown frame');
        return;
      }
      // Acknowledgements are protocol frames; errors are logged (a refused
      // subscription leaves its consumer on its HTTP data).
      if (frame.type === 'subscribed' || frame.type === 'unsubscribed') return;
      if (frame.type === 'error') {
        debug('ws error frame', frame.code, frame.message);
        return;
      }
      for (const cb of frameSubs) {
        try {
          cb(frame);
        } catch (err) {
          debug('frame-sub threw', err);
        }
      }
    };

    ws.onerror = () => {
      debug('ws error');
    };

    ws.onclose = (ev?: CloseEvent) => {
      const code = ev?.code;
      socket = null;
      setState('closed');
      if (code === WS_CLOSE.revoked) {
        // The session or token was revoked: no point reconnecting.
        stop();
        notifyAuthFailure({ kind: 'unauthenticated' });
        return;
      }
      if (code === WS_CLOSE.rightsChanged) {
        // Permissions changed: reconnect at once so subscriptions are re-checked.
        attempts = 0;
        if (refCount() > 0) open();
        return;
      }
      scheduleReconnect();
    };
  };

  const ensureStarted = (): void => {
    if (started) return;
    if (typeof window === 'undefined') return;
    started = true;
    open();
  };

  const stop = (): void => {
    started = false;
    generation++;
    clearReconnect();
    teardownSocket();
    setState('closed');
    attempts = 0;
  };

  function refCount(): number {
    return eventSubs.size + frameSubs.size + stateSubs.size + retainCount;
  }

  const scheduleIdleClose = (): void => {
    clearIdle();
    if (refCount() > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (refCount() === 0) stop();
    }, IDLE_CLOSE_DELAY_MS);
  };

  const retain = (): void => {
    clearIdle();
    ensureStarted();
  };

  const release = (): void => {
    if (refCount() === 0) scheduleIdleClose();
  };

  const forceReconnect = (): void => {
    debug('forceReconnect requested');
    clearReconnect();
    attempts = 0;
    teardownSocket();
    setState('closed');
    if (refCount() > 0) {
      open();
    }
  };

  return {
    forceReconnect,
    retain: () => {
      retainCount++;
      retain();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        retainCount--;
        release();
      };
    },
    subscribe(cb) {
      eventSubs.add(cb);
      retain();
      return () => {
        eventSubs.delete(cb);
        release();
      };
    },
    subscribeChannel(target, cb) {
      frameSubs.add(cb);
      addChannelRef(target);
      retain();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        frameSubs.delete(cb);
        releaseChannelRef(target);
        release();
      };
    },
    state() {
      return connState;
    },
    onStateChange(cb) {
      stateSubs.add(cb);
      retain();
      return () => {
        stateSubs.delete(cb);
        release();
      };
    },
  };
}

export function getLiveBus(): LiveBusHandle {
  if (typeof window === 'undefined') {
    return {
      subscribe: () => () => {},
      subscribeChannel: () => () => {},
      state: () => 'closed',
      onStateChange: () => () => {},
      retain: () => () => {},
      forceReconnect: () => {},
    };
  }
  if (!singleton) singleton = makeLiveBus();
  return singleton;
}
