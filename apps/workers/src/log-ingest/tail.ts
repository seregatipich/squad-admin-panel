import type { BridgeClient } from '@squad/bridge-client';
import { splitDockerTimestamp } from '@squad/bridge-client/docker-log-line';
import type { Logger } from 'pino';
import { createLineSplitter } from './line-splitter.js';

export type TailStopReason = 'aborted' | 'stream-end' | 'stream-error';

/**
 * How far before the cursor a resumed dial starts. The lines of this window were processed by the
 * previous dial; they are replayed only to rebuild the parser's in-memory state (pending logins,
 * wounds, vehicle seats, the open match), see `createResumeFilter`.
 */
const RESUME_CONTEXT_MS = 10 * 60_000;

/**
 * Lines a stale cursor may replay: bounds the history a `since` dial asks the bridge for, the
 * context window included (the bridge clamps `tail` to the same 5000, `LogsFollowMaxTail`).
 */
const RESUME_TAIL_LINES = 5000;

/** Lines replayed when there is no cursor yet (a first dial or an unreadable cursor). */
const FIRST_DIAL_TAIL_LINES = 100;

/**
 * Pads a UTC Docker timestamp to nanoseconds. Docker trims trailing zeros of the fraction, so only
 * padded timestamps order correctly as text.
 */
export function padDockerTimestamp(ts: string): string {
  const [seconds = '', fraction = ''] = ts.slice(0, -1).split('.');
  return `${seconds}.${fraction.padEnd(9, '0')}Z`;
}

/** How far ahead of the clock the bridge accepts `since` (`validate.LogSince`). */
const CURSOR_MAX_AHEAD_MS = 60_000;

/**
 * True when a stored cursor can be resumed from: a UTC timestamp that parses and is at most a
 * minute ahead of `nowMs`. A cursor ahead of the clock (the host clock was stepped back) would turn
 * every new line into context until the clock caught up, so it is refused like an unreadable one.
 */
export function isResumableCursor(cursor: string, nowMs: number = Date.now()): boolean {
  const seconds = padDockerTimestamp(cursor).split('.')[0] ?? '';
  const at = Date.parse(`${seconds}Z`);
  return Number.isFinite(at) && at <= nowMs + CURSOR_MAX_AHEAD_MS;
}

/** The padded RFC 3339 UTC timestamp {@link RESUME_CONTEXT_MS} before `cursor`, nanoseconds kept. */
function contextSince(cursor: string): string {
  const [seconds = '', fraction = ''] = padDockerTimestamp(cursor).slice(0, -1).split('.');
  const shifted = new Date(Date.parse(`${seconds}Z`) - RESUME_CONTEXT_MS).toISOString();
  return `${shifted.slice(0, 19)}.${fraction}Z`;
}

/**
 * Sorts the timestamped lines of a stream resumed from `cursor` (dialled with `contextSince`):
 * `context` for the lines of the window up to and including the first line equal to the cursor
 * (already processed: they only rebuild the parser's state), `deliver` after it, and `skip` for
 * lines older than the window, which a bridge that ignores `since` replays from the start of the
 * log. A first line later than the cursor means lines were lost, so `onGap` is called once, unless
 * an older line came first: then nothing was lost.
 *
 * @returns a function that takes a line's UTC timestamp and answers what to do with the line.
 */
function createResumeFilter(
  cursor: string | undefined,
  onGap?: (gap: { cursor: string; firstLineAt: string }) => void,
): (ts: string) => 'context' | 'skip' | 'deliver' {
  if (cursor === undefined) return () => 'deliver';
  const paddedCursor = padDockerTimestamp(cursor);
  const windowStart = contextSince(cursor);
  let pending = true;
  let sawOlderLine = false;
  return (ts) => {
    if (!pending) return 'deliver';
    const padded = padDockerTimestamp(ts);
    const order = padded.localeCompare(paddedCursor);
    if (order > 0) {
      pending = false;
      if (!sawOlderLine) onGap?.({ cursor, firstLineAt: ts });
      return 'deliver';
    }
    sawOlderLine = true;
    if (order === 0) pending = false;
    return padded < windowStart ? 'skip' : 'context';
  };
}

/**
 * Follows `docker logs -f` of one container through the host bridge and feeds
 * every complete, non-empty stdout line to `onLine`, without Docker's timestamp prefix. A line that
 * carried a UTC timestamp hands it over as `onLine`'s second argument.
 *
 * With `since` (the timestamp of the last line a previous dial processed) the follow asks the bridge
 * for the lines from {@link RESUME_CONTEXT_MS} before it. The lines up to the cursor go to
 * `onContextLine` (dropped without it), the newer ones to `onLine`; see `createResumeFilter` for
 * how the lines are sorted and a gap found.
 *
 * The bridge only stops a follow (and kills its `docker logs -f` child) when
 * the connection carrying it closes; the protocol has no per-call cancel. The
 * tail therefore opens its own client with `openBridge` and closes it both
 * when stopped and when the stream ends, so a stopped tail leaves no pending
 * call in a shared client and no follow running on the host.
 *
 * @param params.openBridge creates the tail's dedicated, not-yet-shared client.
 * @param params.since Docker timestamp of the cursor to resume from; without it the last 100 lines are read.
 * @param params.onGap called once when the resumed stream starts later than `since`.
 * @param params.onStopped `code` is the bridge error code of a failed follow (for example `invalid_args`).
 * @returns a stop function; calling it more than once is harmless.
 */
export function tailContainerLogs(params: {
  openBridge: () => BridgeClient;
  name: string;
  log: Logger;
  since?: string | undefined;
  onLine: (line: string, dockerTs?: string) => void;
  /** Receives the already processed lines of the context window, see `createResumeFilter`. */
  onContextLine?: ((line: string) => void) | undefined;
  onGap?: (gap: { cursor: string; firstLineAt: string }) => void;
  onStarted?: () => void;
  onStopped?: (info: { reason: TailStopReason; error?: string; code?: string }) => void;
}): () => void {
  const { openBridge, name, log, since, onLine, onContextLine, onGap, onStarted, onStopped } =
    params;
  const bridge = openBridge();
  const closeBridge = () => {
    bridge.close().catch(() => undefined);
  };
  let aborted = false;
  let bytesThisMinute = 0;
  let linesThisMinute = 0;
  const sortResumed = createResumeFilter(since, onGap);
  const splitLines = createLineSplitter(
    (framed) => {
      const { timestamp: dockerTs, text: line } = splitDockerTimestamp(framed);
      const utcTs = dockerTs?.endsWith('Z') ? dockerTs : undefined;
      const verdict = utcTs === undefined ? 'deliver' : sortResumed(utcTs);
      if (verdict === 'skip' || line.length === 0) return;
      linesThisMinute++;
      if (verdict === 'context') onContextLine?.(line);
      else if (utcTs === undefined) onLine(line);
      else onLine(line, utcTs);
    },
    () => log.warn({ container: name }, 'tail line exceeded limit, discarded'),
  );

  log.info({ container: name }, `tail start container=${name}`);

  const reportTimer = setInterval(() => {
    if (aborted) return;
    log.debug(
      { container: name, bytesPerMin: bytesThisMinute, linesPerMin: linesThisMinute },
      `tail bytes/min=${bytesThisMinute} lines/min=${linesThisMinute}`,
    );
    bytesThisMinute = 0;
    linesThisMinute = 0;
  }, 60_000);

  void (async () => {
    onStarted?.();
    try {
      const dial =
        since === undefined
          ? { name, tail: FIRST_DIAL_TAIL_LINES }
          : { name, tail: RESUME_TAIL_LINES, since: contextSince(since) };
      await bridge.containerLogsFollow(dial, (frame) => {
        if (aborted) return;
        if (frame.stream !== 'stdout') return;
        const text = typeof frame.data === 'string' ? frame.data : String(frame.data ?? '');
        bytesThisMinute += text.length;
        splitLines(text);
      });
      if (!aborted) {
        log.warn({ container: name }, 'tail dropped → restart');
        onStopped?.({ reason: 'stream-end' });
      } else {
        onStopped?.({ reason: 'aborted' });
      }
    } catch (err) {
      const errorMessage = (err as Error).message;
      const code = (err as { code?: unknown }).code;
      if (!aborted) {
        log.warn({ container: name, err: errorMessage }, 'tail dropped → restart');
        onStopped?.({
          reason: 'stream-error',
          error: errorMessage,
          ...(typeof code === 'string' ? { code } : {}),
        });
      } else {
        onStopped?.({ reason: 'aborted', error: errorMessage });
      }
    } finally {
      clearInterval(reportTimer);
      closeBridge();
    }
  })();

  return () => {
    aborted = true;
    clearInterval(reportTimer);
    closeBridge();
  };
}
