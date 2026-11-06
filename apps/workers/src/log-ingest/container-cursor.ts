import type { BridgeClient } from '@squad/bridge-client';
import { containerLogCursors, type DatabaseClient } from '@squad/db';
import type { Diag } from '@squad/diag';
import { eq, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { isResumableCursor, padDockerTimestamp, tailContainerLogs } from './tail.js';

/** How often the latest cursor of a tail is written while lines flow. */
const CURSOR_FLUSH_INTERVAL_MS = 5_000;

/**
 * The cursor writes in flight. A replacement tail (the manager aborts a tail and dials its
 * successor in one reconcile) waits for them before it reads the cursor, so it resumes from the
 * last line the stopped tail handed over instead of an older stored one. Writes never reject.
 */
const pendingWrites = new Set<Promise<void>>();

/** Bridge error codes of a bridge build that refuses `since`: the dial is retried without it. */
const SINCE_REFUSED_CODES = new Set(['forbidden', 'invalid_args']);

/** What {@link tailContainerWithCursor} needs from the worker. */
export interface ContainerCursorDeps {
  db: DatabaseClient;
  log: Logger;
  diag: Diag;
  /** Creates the tail's own client: closing it is how the bridge stops the follow. */
  openBridge: () => BridgeClient;
  /**
   * `container_inspect` of the container; its `id` (missing on a bridge build that does not send
   * it) identifies the container across restarts.
   */
  inspect: (name: string) => Promise<{ id?: string }>;
  /** Registers background work so shutdown waits for it before closing the database. */
  track: <T>(work: Promise<T>) => Promise<T>;
  /** Cursor write cadence in milliseconds; defaults to 5 s. Tests shorten it. */
  flushIntervalMs?: number;
}

/**
 * Stores a cursor. The cursor only moves forward for one container; a different non-empty
 * `containerId` replaces it, because the old value describes another log. An empty id is unknown
 * and counts as the same container, so a late write with `''` cannot move the cursor back.
 */
export async function saveContainerCursor(
  db: DatabaseClient,
  cursor: { serverId: string; lastLineAt: string; containerId: string },
): Promise<void> {
  const { lastLineAt } = cursor;
  await db
    .insert(containerLogCursors)
    .values(cursor)
    .onConflictDoUpdate({
      target: containerLogCursors.serverId,
      // An unknown ('') id keeps the stored one, so recreation is still detected next time.
      set: {
        lastLineAt,
        containerId: sql`COALESCE(NULLIF(excluded.container_id, ''), ${containerLogCursors.containerId})`,
        updatedAt: new Date(),
      },
      setWhere: sql`excluded.last_line_at > ${containerLogCursors.lastLineAt} OR (excluded.container_id <> '' AND ${containerLogCursors.containerId} <> '' AND excluded.container_id <> ${containerLogCursors.containerId})`,
    });
}

/**
 * Follows the container log of one panel-hosted server and resumes it from the last line a
 * previous tail processed: reads the stored cursor, dials with `since`, hands the replayed lines up
 * to the cursor to `onContextLine` (they never move the cursor), reports a gap, and stores the
 * newest line's Docker timestamp every 5 s while lines flow and when the tail stops.
 *
 * The cursor is the timestamp of the last line handed to `onLine`, not of the last line whose side
 * effects committed, so work in flight when the worker dies is not redone (at most once). The
 * cursor is ignored (first-dial `tail: 100`, no gap) when the container was recreated (its
 * non-empty Docker id differs from a non-empty stored one), when the cursor cannot be read, and
 * after a bridge that refuses `since`. A cursor that does not parse or lies more than a minute
 * ahead of the clock is unusable: it is deleted (the cursor only moves forward, so a future one
 * would block every write) and the tail dials without it. A `docker restart` keeps the id, so the
 * cursor survives it.
 * An empty or missing id is unknown: the stored cursor is used without the identity check and a
 * stored id is kept (`''` only when none was known). A database error is logged and never stops the tail.
 *
 * @param params.onContextLine receives the lines of a resume's context window, which a previous
 *   tail already handed to `onLine`: they may rebuild state but must cause no side effect. Without
 *   it they are dropped.
 * @param params.onDead called when the stream ended on its own, so the next reconcile redials.
 * @returns a stop function; it also stores the cursor.
 */
export function tailContainerWithCursor(
  deps: ContainerCursorDeps,
  params: {
    serverId: string;
    onLine: (line: string) => void;
    onContextLine?: (line: string) => void;
    onDead: () => void;
  },
): () => void {
  const { db, log, diag, openBridge, inspect, track, flushIntervalMs } = deps;
  const { serverId, onLine, onContextLine, onDead } = params;
  const container = `squad-${serverId}`;
  const emit = (
    kind: string,
    severity: 'info' | 'warn',
    message: string,
    payload: Record<string, unknown>,
  ) =>
    void diag.emit({ component: 'worker-log-ingest', kind, severity, serverId, message, payload });
  let containerId = '';
  let latestLineAt: string | undefined;
  let storedLineAt: string | undefined;
  let stopTail: (() => void) | undefined;
  let aborted = false;

  const flush = () => {
    const lastLineAt = latestLineAt;
    if (lastLineAt === undefined || lastLineAt === storedLineAt) return;
    storedLineAt = lastLineAt;
    const write = saveContainerCursor(db, { serverId, lastLineAt, containerId })
      .catch((err: Error) => {
        storedLineAt = undefined;
        log.warn({ err: err.message, serverId }, 'container log cursor write failed');
      })
      .finally(() => pendingWrites.delete(write));
    pendingWrites.add(write);
    void track(write);
  };
  const flushTimer = setInterval(flush, flushIntervalMs ?? CURSOR_FLUSH_INTERVAL_MS);

  const forgetCursor = () =>
    db
      .delete(containerLogCursors)
      .where(eq(containerLogCursors.serverId, serverId))
      .catch((err: Error) =>
        log.warn({ err: err.message, serverId }, 'container log cursor delete failed'),
      );

  /** The stored cursor, or `undefined` when there is none, it is unreadable or the container was recreated. */
  async function resolveCursor(): Promise<string | undefined> {
    try {
      containerId = (await inspect(container)).id ?? '';
    } catch (err) {
      log.warn({ err: (err as Error).message, serverId }, 'container inspect failed; id unknown');
    }
    try {
      await Promise.all(pendingWrites);
      const [row] = await db
        .select()
        .from(containerLogCursors)
        .where(eq(containerLogCursors.serverId, serverId));
      if (!row) return undefined;
      const recreated =
        containerId !== '' && row.containerId !== '' && row.containerId !== containerId;
      if (recreated) return undefined;
      if (isResumableCursor(row.lastLineAt)) return row.lastLineAt;
      log.warn({ serverId, cursor: row.lastLineAt }, 'container log cursor unusable; forgotten');
      void track(forgetCursor());
      return undefined;
    } catch (err) {
      log.warn(
        { err: (err as Error).message, serverId },
        'container log cursor unavailable; tail starts without since',
      );
      return undefined;
    }
  }

  function dial(since: string | undefined) {
    storedLineAt = since;
    stopTail = tailContainerLogs({
      openBridge,
      log,
      name: container,
      since,
      onContextLine,
      onLine: (line, dockerTs) => {
        onLine(line);
        if (dockerTs) latestLineAt = padDockerTimestamp(dockerTs);
      },
      onGap: ({ cursor, firstLineAt }) =>
        emit(
          'log_ingest.gap',
          'warn',
          `log lines lost for ${container}: resumed at ${firstLineAt}, cursor was ${cursor}`,
          { container, cursor, first_line_at: firstLineAt },
        ),
      onStarted: () => emit('tail.started', 'info', `tail started for ${container}`, { container }),
      onStopped: ({ reason, error, code }) => {
        if (since !== undefined && SINCE_REFUSED_CODES.has(code ?? '')) {
          log.warn({ serverId, code }, 'bridge refused since; dialling without the stored cursor');
          emit('tail.stopped', 'info', `tail stopped for ${container} (since_refused)`, {
            container,
            reason: 'since_refused',
            code,
          });
          void track(forgetCursor());
          dial(undefined);
          return;
        }
        clearInterval(flushTimer);
        flush();
        if (reason !== 'aborted') onDead();
        emit('tail.stopped', 'info', `tail stopped for ${container} (${reason})`, {
          container,
          reason,
          ...(error ? { error } : {}),
        });
      },
    });
  }

  void track(
    resolveCursor().then((since) => {
      if (!aborted) dial(since);
    }),
  );

  return () => {
    aborted = true;
    clearInterval(flushTimer);
    stopTail?.();
    flush();
  };
}
