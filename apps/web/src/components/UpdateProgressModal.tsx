'use client';

import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Modal } from '@/components/ui';
import { isRecord } from '@/lib/json-guards';
import { LogConsole, type LogEntry } from './LogConsole';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** Path of the progress WebSocket to connect to, e.g. /api/v1/depot/progress/ws. */
  wsUrl: string;
  title: string;
  /** Called once with the terminal outcome, right before the socket closes. */
  onDone?: (final: 'done' | 'error', error?: string) => void;
}

type Status = 'connecting' | 'running' | 'done' | 'error';

/**
 * Client-side cap on buffered progress lines. The backend replays up to 500
 * lines of backfill and then streams SteamCMD output for the whole run; the
 * console only needs the tail, and an unbounded buffer grew memory and the
 * per-frame copy/render cost for as long as the update lasted.
 */
const MAX_PROGRESS_LINES = 2000;

/** LogConsole builds its keys from `message`, so a frame without one would crash the render. */
function isLogEntry(value: unknown): value is LogEntry {
  return isRecord(value) && typeof value.message === 'string';
}

const STATUS_TEXT: Record<Status, string> = {
  connecting: 'Подключение…',
  running: 'Обновление…',
  done: 'Готово',
  error: 'Ошибка обновления',
};

const STATUS_TONE = {
  connecting: 'neutral',
  running: 'accent',
  done: 'good',
  error: 'crit',
} as const;

/**
 * Watches a depot-update progress WebSocket (see apps/api/src/routes/depot.ts)
 * and streams its lines into a LogConsole until the terminal {done,final}
 * frame arrives. Reconnecting (e.g. reopening after a close) simply replays
 * the backend's buffered history, so this never needs to track state across
 * mounts itself.
 *
 * Пока обновление идёт, окно не закрывается ни Escape, ни кликом по подложке
 * (`dismissible={false}`): случайный промах мимо панели прятал бы от оператора
 * единственное место, где видно, чем кончилась операция. Явный выход остаётся —
 * крестик работает всегда, а по завершении в подвале появляется «Готово».
 */
export function UpdateProgressModal({ open, onOpenChange, wsUrl, title, onDone }: Props) {
  const [lines, setLines] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<Status>('connecting');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  // The socket outlives the render it was opened in, so `onDone` is read from a
  // ref: a closure captured at open time would call the parent's stale callback.
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  useEffect(() => {
    if (!open) return;
    setLines([]);
    setStatus('connecting');
    setConnectionError(null);
    let backfillComplete = false;
    let settled = false;

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}${wsUrl}`);
    wsRef.current = ws;

    ws.onopen = () => setStatus('running');
    ws.onmessage = (ev) => {
      try {
        const frame: unknown = JSON.parse(ev.data as string);
        if (!isRecord(frame)) return;
        if (frame.backfill_complete) {
          backfillComplete = true;
          return;
        }
        if (frame.done) {
          // A 'done' seen before backfill finished replaying history belongs
          // to a prior, already-finished run — not the one being watched now.
          if (!backfillComplete) return;
          settled = true;
          const final: 'done' | 'error' = frame.final === 'done' ? 'done' : 'error';
          setStatus(final);
          setConnectionError(null);
          onDoneRef.current?.(final, typeof frame.error === 'string' ? frame.error : undefined);
          ws.close();
          return;
        }
        if (!isLogEntry(frame)) return;
        setLines((prev) => {
          const next = [...prev, frame];
          return next.length > MAX_PROGRESS_LINES ? next.slice(-MAX_PROGRESS_LINES) : next;
        });
      } catch {
        // ignore malformed frame
      }
    };
    ws.onerror = () => {
      if (!settled) setConnectionError('Потеряно соединение с сервером обновления');
    };
    ws.onclose = () => {
      if (!settled) setConnectionError((prev) => prev ?? 'Соединение закрыто неожиданно');
    };

    return () => {
      wsRef.current = null;
      ws.close();
    };
  }, [open, wsUrl]);

  const finished = status === 'done' || status === 'error';

  return (
    <Modal
      open={open}
      onClose={() => onOpenChange(false)}
      title={title}
      size="lg"
      closeLabel="Закрыть"
      dismissible={finished}
      footer={
        finished ? (
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            Готово
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-3">
        <p>
          <Badge tone={STATUS_TONE[status]}>{STATUS_TEXT[status]}</Badge>
        </p>
        <LogConsole
          lines={lines}
          height="20rem"
          live={status === 'running' || status === 'connecting'}
          emptyText="Ожидание первого сообщения…"
          errorBanner={connectionError ? { code: null, reason: connectionError } : null}
        />
      </div>
    </Modal>
  );
}
