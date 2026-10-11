'use client';
import { memo, useEffect, useRef, useState } from 'react';
import { LogConsole, type LogEntry } from '@/components/LogConsole';
import { ServerLogFiles } from '@/components/ServerLogFiles';
import { nextBackoffMs } from '@/lib/ws-backoff';

/**
 * Rows kept in the console. The viewport shows a few dozen, so a longer
 * buffer only costs DOM nodes and array copies on every flush.
 */
const MAX_LOG_LINES = 500;

/**
 * Docker emits one WebSocket frame per log line, in bursts of hundreds when a
 * server loads a map. Frames wait in a ref and reach state once per interval,
 * so a burst renders the console once instead of once per line.
 */
const LOG_FLUSH_INTERVAL_MS = 250;

const MAX_AUTO_ATTEMPTS = 5;

interface LogStreamError {
  code: number | null;
  reason: string | null;
  retryInMs: number | null;
}

interface ContainerLogPanelProps {
  serverId: string;
  /** The stream is opened only while this is `true` (container exists and the viewer may read logs). */
  logsEnabled: boolean;
  /** The container exists, whether or not the viewer may read its logs. */
  containerLogsExist: boolean;
  canDownloadLogs: boolean;
  serverStatus: string;
  /** Russian caption of `serverStatus` for the empty-state text. */
  statusLabel: string;
}

/**
 * Live `docker logs` console of one server plus the log-file list below it.
 *
 * Owns the log WebSocket and the line buffer, so a frame re-renders only this
 * leaf and not the whole server page (roster, map, chat, broadcast composer).
 */
export const ContainerLogPanel = memo(function ContainerLogPanel({
  serverId,
  logsEnabled,
  containerLogsExist,
  canDownloadLogs,
  serverStatus,
  statusLabel,
}: ContainerLogPanelProps) {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsLive, setLogsLive] = useState(false);
  const [logsError, setLogsError] = useState<LogStreamError | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectNowRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!logsEnabled) {
      setLogsLive(false);
      setLogsError(null);
      reconnectNowRef.current = null;
      return;
    }
    let cancelled = false;
    let attempts = 0;
    let backoffTimer: ReturnType<typeof setTimeout> | null = null;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingFrames: LogEntry[] = [];

    function flushFrames() {
      flushTimer = null;
      if (pendingFrames.length === 0) return;
      const frames = pendingFrames;
      pendingFrames = [];
      setLogs((prev) => [...prev, ...frames].slice(-MAX_LOG_LINES));
    }

    function queueFrame(frame: LogEntry) {
      pendingFrames.push(frame);
      flushTimer ??= setTimeout(flushFrames, LOG_FLUSH_INTERVAL_MS);
    }

    function dropQueuedFrames() {
      pendingFrames = [];
      if (flushTimer != null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    }

    function clearBackoff() {
      if (backoffTimer != null) {
        clearTimeout(backoffTimer);
        backoffTimer = null;
      }
    }

    function scheduleReconnect() {
      if (cancelled) return;
      if (attempts >= MAX_AUTO_ATTEMPTS) {
        setLogsError((prev) => (prev ? { ...prev, retryInMs: null } : prev));
        return;
      }
      const delay = nextBackoffMs(attempts);
      attempts++;
      clearBackoff();
      backoffTimer = setTimeout(() => {
        backoffTimer = null;
        open();
      }, delay);
    }

    function reconnectNow() {
      if (cancelled) return;
      clearBackoff();
      attempts = 0;
      const ws = wsRef.current;
      // CLOSING falls through deliberately: a socket mid-close still has its
      // own onclose pending, and letting `open()` replace `wsRef.current`
      // right now would orphan that old socket — its onclose would still
      // fire, see `wsRef.current !== ws` below, and no longer re-schedule a
      // reconnect for it, but only because every handler checks identity
      // first (#632).
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      open();
    }

    function open() {
      if (cancelled) return;
      // Never leave the previous socket's handlers live once a new one
      // takes over `wsRef.current`: without this a CLOSING socket's onclose
      // would still fire after a replacement is already connected, scheduling
      // a spurious extra reconnect and leaving two sockets appending frames
      // (#632).
      const previous = wsRef.current;
      if (previous) {
        previous.onopen = null;
        previous.onmessage = null;
        previous.onclose = null;
        previous.onerror = null;
        previous.close();
      }
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(
        `${proto}://${window.location.host}/api/v1/servers/${serverId}/logs/ws?lines=200`,
      );
      wsRef.current = ws;
      ws.onopen = () => {
        if (cancelled || wsRef.current !== ws) return;
        attempts = 0;
        clearBackoff();
        setLogsLive(true);
        setLogsError(null);
        // The server always backfills the last 200 lines on connect
        // (#631) — starting from an empty buffer keeps a reconnect (backoff,
        // visibilitychange, `online`, or a manual retry) from re-appending
        // up to 200 lines the operator already saw, out of order with
        // whatever arrived since. Frames still queued belong to the old
        // connection and go with it.
        dropQueuedFrames();
        setLogs([]);
      };
      ws.onmessage = (ev) => {
        if (cancelled || wsRef.current !== ws) return;
        try {
          const frame = JSON.parse(ev.data as string) as LogEntry & {
            error?: string;
            done?: boolean;
            heartbeat?: boolean;
          };
          if (frame.heartbeat) return;
          if (frame.error) {
            queueFrame({
              ts: new Date().toISOString(),
              stream: 'stderr',
              message: `[log-stream] ${frame.error}`,
            });
            return;
          }
          if (frame.done) return;
          queueFrame(frame);
        } catch {
          // ignore malformed frame
        }
      };
      ws.onclose = (ev) => {
        if (cancelled || wsRef.current !== ws) return;
        setLogsLive(false);
        const willRetry = attempts < MAX_AUTO_ATTEMPTS;
        const nextDelay = willRetry ? nextBackoffMs(attempts) : null;
        const code = typeof ev.code === 'number' ? ev.code : null;
        const reason =
          (ev.reason && ev.reason.length > 0 ? ev.reason : null) ??
          (ev.wasClean === false ? 'abnormal_closure' : null);
        setLogsError((prev) => {
          if (
            prev &&
            prev.code === code &&
            prev.reason === reason &&
            prev.retryInMs === nextDelay
          ) {
            return prev;
          }
          return { code, reason, retryInMs: nextDelay };
        });
        scheduleReconnect();
      };
      ws.onerror = () => {
        if (cancelled || wsRef.current !== ws) return;
        setLogsLive(false);
      };
    }

    reconnectNowRef.current = reconnectNow;

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        reconnectNow();
      }
    };
    const onOnline = () => reconnectNow();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    open();

    return () => {
      cancelled = true;
      clearBackoff();
      dropQueuedFrames();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      reconnectNowRef.current = null;
      wsRef.current?.close();
    };
  }, [serverId, logsEnabled]);

  return (
    <>
      <LogConsole
        lines={logs}
        height="32rem"
        title="Лог контейнера (docker logs)"
        live={logsLive}
        errorBanner={
          logsError && logsEnabled
            ? {
                code: logsError.code,
                reason: logsError.reason,
                retryInMs: logsError.retryInMs,
                onRetry: () => reconnectNowRef.current?.(),
              }
            : null
        }
        emptyText={
          containerLogsExist && !canDownloadLogs
            ? 'Лог контейнера доступен только с правом на логи сервера.'
            : !logsEnabled
              ? `Сервер в состоянии «${statusLabel}» — контейнер ещё не создан. Запустите установку, чтобы журнал появился.`
              : serverStatus === 'running' || serverStatus === 'starting'
                ? 'Подключение к логу контейнера…'
                : 'Сервер остановлен — здесь будут последние 200 строк после запуска.'
        }
      />

      <ServerLogFiles serverId={serverId} canDownload={canDownloadLogs} />
    </>
  );
});
