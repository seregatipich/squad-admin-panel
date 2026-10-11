import type { IssueLiveView as IssueView, LiveEvent, ReportLiveView } from '@squad/shared-types';
import { apiResult } from './api';
import { isRecord } from './json-guards';
import { jitteredBackoffMs } from './ws-backoff';

export type { LiveEvent } from '@squad/shared-types';

/** Event kinds log-ingest stores when a match starts or ends. */
const MATCH_BOUNDARY_KINDS: readonly string[] = ['match.started', 'match.ended'];

/**
 * Whether a `server.events.appended` batch announces a match start or end.
 *
 * The API publishes no dedicated match frame: log-ingest stores the boundary
 * in `events`, and the events feed announces it with its kind (#1315).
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

/** Reduced shape published over the live-bus WS for `report.created`/`report.updated`. */
export type { ReportLiveView } from '@squad/shared-types';
export type ReportStatus = ReportLiveView['status'];

/** A media file (MOD-3/VIDEO-1) attached to a report as evidence (REPORT-4). */
export interface ReportEvidenceItem {
  id: string;
  kind: 'video' | 'image' | 'external_link';
  external_url: string | null;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  title: string | null;
}

/** Full report view returned by GET /api/v1/reports (and /:id), with resolved names. */
export interface ReportListItem extends ReportLiveView {
  server_name: string | null;
  server_slug: string | null;
  reporter_name: string | null;
  target_name: string | null;
  handler_name: string | null;
  evidence: ReportEvidenceItem[];
  evidence_count: number;
  /**
   * Reporter trust / target-recidivism badges (REPORT-5, #115). Optional
   * because `report.updated` live-bus events only carry the reduced
   * {@link ReportLiveView} shape — ReportsBrowser merges those on top of the
   * already-loaded row, so these fields fall back to the prior value.
   */
  reporter_trusted?: boolean;
  reporter_spam_flagged?: boolean;
  target_report_count_90d?: number;
}

export type {
  ChatChannel,
  ChatMessageLiveView as ChatMessage,
  IssueCommentLiveView as IssueComment,
  IssueLabelRef as IssueLabel,
  IssueLiveView as IssueView,
  PlayerNoteLiveView as PlayerNote,
} from '@squad/shared-types';

export type IssueState = IssueView['state'];

type LiveBusState = 'connecting' | 'open' | 'closed';

export interface LiveBusHandle {
  /**
   * Receive every event this socket is sent. Pass `eventType` to also declare
   * interest in that type: the API pushes high-volume types (chat, combat,
   * roster snapshots) only to sockets that subscribed to them, and replays the
   * chat/combat tail on subscribe. The subscription is reference-counted and
   * re-sent after every reconnect.
   */
  subscribe(cb: (event: LiveEvent) => void, eventType?: LiveEvent['type']): () => void;
  state(): LiveBusState;
  onStateChange(cb: (state: LiveBusState) => void): () => void;
  /** Force the singleton's WS connection to be opened (or kept alive)
   *  while the caller is mounted, even with no subscribers. Returns a
   *  release function — call it in the cleanup of useEffect to allow
   *  idle-close. Calling the release function more than once is harmless. */
  retain(): () => void;
  /** Tear down the current socket and immediately reopen. Used by the
   *  ConnectionBanner's manual "Переподключить" button to bypass the
   *  exponential backoff loop after a long disconnection. */
  forceReconnect(): void;
}

const IDLE_CLOSE_DELAY_MS = 5_000;
/** Failed reconnects in a row after which the session is probed before the next try. */
const SESSION_PROBE_AFTER_ATTEMPTS = 3;

let singleton: LiveBusHandle | null = null;

function makeLiveBus(): LiveBusHandle {
  const eventSubs = new Set<(event: LiveEvent) => void>();
  const stateSubs = new Set<(state: LiveBusState) => void>();
  /** Declared interest per event type; the server is told on 0→1 and 1→0. */
  const typeRefs = new Map<string, number>();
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

  const sendFrame = (frame: { type: 'subscribe' | 'unsubscribe'; events: string[] }): void => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(frame));
    } catch (err) {
      debug(`${frame.type} send failed`, err);
    }
  };

  const addTypeRef = (eventType: string): void => {
    const next = (typeRefs.get(eventType) ?? 0) + 1;
    typeRefs.set(eventType, next);
    if (next === 1) sendFrame({ type: 'subscribe', events: [eventType] });
  };

  const releaseTypeRef = (eventType: string): void => {
    const next = (typeRefs.get(eventType) ?? 0) - 1;
    if (next > 0) {
      typeRefs.set(eventType, next);
      return;
    }
    typeRefs.delete(eventType);
    sendFrame({ type: 'unsubscribe', events: [eventType] });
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
      url = `${proto}://${window.location.host}/api/v1/ws/live`;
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
      // A new connection starts with no subscriptions: re-declare every type
      // a mounted consumer still listens to (the server replays tails then).
      if (typeRefs.size > 0) sendFrame({ type: 'subscribe', events: [...typeRefs.keys()] });
      setState('open');
    };

    ws.onmessage = (ev) => {
      let frame: Record<string, unknown> | null = null;
      try {
        frame = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)) as Record<
          string,
          unknown
        > | null;
      } catch {
        return;
      }
      if (!frame || typeof frame.type !== 'string') return;
      // Subscription acknowledgements are protocol frames, not live events.
      if (frame.type === 'subscribed' || frame.type === 'unsubscribed') return;
      if (frame.type === 'ping') {
        try {
          ws.send(JSON.stringify({ type: 'pong' }));
        } catch (err) {
          debug('pong send failed', err);
        }
        return;
      }
      // The socket is a trust boundary: a frame without the `ts`/`data`
      // envelope would hand subscribers a payload TypeScript treats as
      // guaranteed. Per-type payloads are not checked here; the API validates
      // the envelope and types every publisher (`apps/api/src/plugins/live-bus.ts`).
      if (typeof frame.ts !== 'string' || !isRecord(frame.data)) {
        debug('dropping malformed frame', frame.type);
        return;
      }
      const event = frame as unknown as LiveEvent;
      for (const cb of eventSubs) {
        try {
          cb(event);
        } catch (err) {
          debug('event-sub threw', err);
        }
      }
    };

    ws.onerror = () => {
      debug('ws error');
    };

    ws.onclose = () => {
      socket = null;
      setState('closed');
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
    return eventSubs.size + stateSubs.size + retainCount;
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
    subscribe(cb, eventType) {
      eventSubs.add(cb);
      if (eventType) addTypeRef(eventType);
      retain();
      return () => {
        eventSubs.delete(cb);
        if (eventType) releaseTypeRef(eventType);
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
      state: () => 'closed',
      onStateChange: () => () => {},
      retain: () => () => {},
      forceReconnect: () => {},
    };
  }
  if (!singleton) singleton = makeLiveBus();
  return singleton;
}
