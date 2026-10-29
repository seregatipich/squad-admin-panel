import type { BridgeClient } from '@squad/bridge-client';
import { containerLogCursors, type DatabaseClient } from '@squad/db';
import type { Diag } from '@squad/diag';
import { eq, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { padDockerTimestamp, tailContainerLogs } from './tail.js';

/** How often the latest cursor of a tail is written while lines flow. */
const CURSOR_FLUSH_INTERVAL_MS = 5_000;

/** Bridge error codes of a bridge build that refuses `since`: the dial is retried without it. */
const SINCE_REFUSED_CODES = new Set(['forbidden', 'invalid_args']);

/** What {@link tailContainerWithCursor} needs from the worker. */
export interface ContainerCursorDeps {
  db: DatabaseClient;
  log: Logger;
  diag: Diag;
  /** Creates the tail's own client: closing it is how the bridge stops the follow. */
  openBridge: () => BridgeClient;
  /** `container_inspect` of the container; its `started_at` identifies the container's run. */
  inspect: (name: string) => Promise<{ started_at: string }>;
  /** Registers background work so shutdown waits for it before closing the database. */
  track: <T>(work: Promise<T>) => Promise<T>;
}

/**
 * Stores a cursor. The cursor only moves forward within one run of the container; a different
 * `containerStartedAt` replaces it, because the old value describes another log.
 */
export async function saveContainerCursor(
  db: DatabaseClient,
  cursor: { serverId: string; lastLineAt: string; containerStartedAt: string },
): Promise<void> {
  const { lastLineAt, containerStartedAt } = cursor;
  await db
    .insert(containerLogCursors)
    .values(cursor)
    .onConflictDoUpdate({
      target: containerLogCursors.serverId,
      set: { lastLineAt, containerStartedAt, updatedAt: new Date() },
      setWhere: sql`excluded.last_line_at > ${containerLogCursors.lastLineAt} OR excluded.container_started_at <> ${containerLogCursors.containerStartedAt}`,
    });
}

/**
 * Follows the container log of one panel-hosted server and resumes it from the last line a
 * previous tail processed: reads the stored cursor, dials with `since`, reports a gap, and stores
 * the newest line's Docker timestamp every 5 s while lines flow and when the tail stops.
 *
 * The cursor is the timestamp of the last line handed to `onLine`, not of the last line whose side
 * effects committed, so work in flight when the worker dies is not redone (at most once). The
 * cursor is ignored (first-dial `tail: 100`, no gap) when the container's `started_at` differs
 * from the one stored, when the cursor cannot be read, and after a bridge that refuses `since`.
 * A database error is logged and never stops the tail.
 *
 * @param params.onDead called when the stream ended on its own, so the next reconcile redials.
 * @returns a stop function; it also stores the cursor.
 */
export function tailContainerWithCursor(
  deps: ContainerCursorDeps,
  params: { serverId: string; onLine: (line: string) => void; onDead: () => void },
): () => void {
  const { db, log, diag, openBridge, inspect, track } = deps;
  const { serverId, onLine, onDead } = params;
  const container = `squad-${serverId}`;
  const emit = (
    kind: string,
    severity: 'info' | 'warn',
    message: string,
    payload: Record<string, unknown>,
  ) =>
    void diag.emit({ component: 'worker-log-ingest', kind, severity, serverId, message, payload });
  let containerStartedAt = '';
  let latestLineAt: string | undefined;
  let storedLineAt: string | undefined;
  let stopTail: (() => void) | undefined;
  let aborted = false;

  const flush = () => {
    const lastLineAt = latestLineAt;
    if (lastLineAt === undefined || lastLineAt === storedLineAt || containerStartedAt === '')
      return;
    storedLineAt = lastLineAt;
    void track(
      saveContainerCursor(db, { serverId, lastLineAt, containerStartedAt }).catch((err: Error) => {
        storedLineAt = undefined;
        log.warn({ err: err.message, serverId }, 'container log cursor write failed');
      }),
    );
  };
  const flushTimer = setInterval(flush, CURSOR_FLUSH_INTERVAL_MS);

  const forgetCursor = () =>
    db
      .delete(containerLogCursors)
      .where(eq(containerLogCursors.serverId, serverId))
      .catch((err: Error) =>
        log.warn({ err: err.message, serverId }, 'container log cursor delete failed'),
      );

  /** The stored cursor, or `undefined` when there is none, it is unreadable or it is of another run. */
  async function resolveCursor(): Promise<string | undefined> {
    try {
      containerStartedAt = (await inspect(container)).started_at;
      const [row] = await db
        .select()
        .from(containerLogCursors)
        .where(eq(containerLogCursors.serverId, serverId));
      return row?.containerStartedAt === containerStartedAt ? row.lastLineAt : undefined;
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
        if (since !== undefined && !aborted && SINCE_REFUSED_CODES.has(code ?? '')) {
          log.warn({ serverId, code }, 'bridge refused since; dialling without the stored cursor');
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
