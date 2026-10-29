import type { BridgeClient } from '@squad/bridge-client';
import type { Logger } from 'pino';
import { createLineSplitter } from './line-splitter.js';

export type TailStopReason = 'aborted' | 'stream-end' | 'stream-error';

/**
 * The RFC 3339 timestamp `docker logs --timestamps` (the bridge's `container_logs_follow`) puts in
 * front of every line, and the space after it: UTC (`Z`) from the json-file driver, an offset from a
 * driver that reports local time. The Squad line parser is anchored at the line's `[`, so the
 * prefix is removed before a line reaches `onLine`.
 */
const DOCKER_TIMESTAMP_PREFIX =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) ?/;

/** Lines a stale cursor may replay: bounds the history a `since` dial asks the bridge for. */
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

/**
 * Decides which timestamped lines of a stream resumed with `since` reach `onLine`. While the first
 * line at or after the cursor is pending, lines older than the cursor are dropped and the line equal
 * to it (already processed) is skipped. A first line later than the cursor means lines were lost, so
 * `onGap` is called once, unless older lines came first: then the bridge ignored `since` (a build
 * without it replays the history) and nothing was lost.
 *
 * @returns a function that takes a line's UTC timestamp and answers whether to deliver the line.
 */
export function createResumeFilter(
  since: string | undefined,
  onGap?: (gap: { cursor: string; firstLineAt: string }) => void,
): (ts: string) => boolean {
  let pending = since !== undefined;
  let sawOlderLine = false;
  return (ts) => {
    if (!pending || since === undefined) return true;
    const order = padDockerTimestamp(ts).localeCompare(padDockerTimestamp(since));
    if (order < 0) {
      sawOlderLine = true;
      return false;
    }
    pending = false;
    if (order > 0 && !sawOlderLine) onGap?.({ cursor: since, firstLineAt: ts });
    return order > 0;
  };
}

/**
 * Follows `docker logs -f` of one container through the host bridge and feeds
 * every complete, non-empty stdout line to `onLine`, without Docker's timestamp prefix. A line that
 * carried a UTC timestamp hands it over as `onLine`'s second argument.
 *
 * With `since` (the timestamp of the last line a previous dial processed) the follow resumes from
 * that line; see {@link createResumeFilter} for how the replayed lines are dropped and a gap found.
 *
 * The bridge only stops a follow (and kills its `docker logs -f` child) when
 * the connection carrying it closes; the protocol has no per-call cancel. The
 * tail therefore opens its own client with `openBridge` and closes it both
 * when stopped and when the stream ends, so a stopped tail leaves no pending
 * call in a shared client and no follow running on the host.
 *
 * @param params.openBridge creates the tail's dedicated, not-yet-shared client.
 * @param params.since Docker timestamp to resume from; without it the last 100 lines are read.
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
  onGap?: (gap: { cursor: string; firstLineAt: string }) => void;
  onStarted?: () => void;
  onStopped?: (info: { reason: TailStopReason; error?: string; code?: string }) => void;
}): () => void {
  const { openBridge, name, log, since, onLine, onGap, onStarted, onStopped } = params;
  const bridge = openBridge();
  const closeBridge = () => {
    bridge.close().catch(() => undefined);
  };
  let aborted = false;
  let bytesThisMinute = 0;
  let linesThisMinute = 0;
  const deliverResumed = createResumeFilter(since, onGap);
  const splitLines = createLineSplitter(
    (framed) => {
      const dockerTs = DOCKER_TIMESTAMP_PREFIX.exec(framed)?.[1];
      const utcTs = dockerTs?.endsWith('Z') ? dockerTs : undefined;
      if (utcTs !== undefined && !deliverResumed(utcTs)) return;
      const line = framed.replace(DOCKER_TIMESTAMP_PREFIX, '');
      if (line.length === 0) return;
      linesThisMinute++;
      if (utcTs === undefined) onLine(line);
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
          : { name, tail: RESUME_TAIL_LINES, since };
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
