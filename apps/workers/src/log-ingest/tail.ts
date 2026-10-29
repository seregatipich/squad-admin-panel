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
 * Orders two UTC Docker timestamps. Docker trims trailing zeros of the fraction, so the strings
 * are padded to nanoseconds before they are compared.
 */
function compareDockerTimestamps(a: string, b: string): number {
  const normalize = (ts: string) => {
    const [seconds = '', fraction = ''] = ts.slice(0, -1).split('.');
    return `${seconds}.${fraction.padEnd(9, '0')}`;
  };
  return normalize(a).localeCompare(normalize(b));
}

/**
 * Follows `docker logs -f` of one container through the host bridge and feeds
 * every complete, non-empty stdout line to `onLine`, without Docker's timestamp prefix. A line that
 * carried a UTC timestamp hands it over as `onLine`'s second argument.
 *
 * With `since` (the timestamp of the last line a previous dial processed) the follow resumes from
 * that line. The first stdout line with a timestamp is compared with it: the same timestamp is the
 * already processed line and is skipped, a later one means lines were lost in between and `onGap`
 * is called once.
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
  onStopped?: (info: { reason: TailStopReason; error?: string }) => void;
}): () => void {
  const { openBridge, name, log, since, onLine, onGap, onStarted, onStopped } = params;
  const bridge = openBridge();
  const closeBridge = () => {
    bridge.close().catch(() => undefined);
  };
  let aborted = false;
  let bytesThisMinute = 0;
  let linesThisMinute = 0;
  let resumeCheckPending = since !== undefined;
  const splitLines = createLineSplitter(
    (framed) => {
      const dockerTs = DOCKER_TIMESTAMP_PREFIX.exec(framed)?.[1];
      const utcTs = dockerTs?.endsWith('Z') ? dockerTs : undefined;
      if (resumeCheckPending && since !== undefined && utcTs !== undefined) {
        resumeCheckPending = false;
        const order = compareDockerTimestamps(utcTs, since);
        if (order > 0) onGap?.({ cursor: since, firstLineAt: utcTs });
        if (order === 0) return;
      }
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
      if (!aborted) {
        log.warn({ container: name, err: errorMessage }, 'tail dropped → restart');
        onStopped?.({ reason: 'stream-error', error: errorMessage });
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
