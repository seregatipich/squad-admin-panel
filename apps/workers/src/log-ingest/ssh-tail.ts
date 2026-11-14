import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import {
  LOG_SOURCE_ERROR_AFTER_ATTEMPTS,
  LOG_SOURCE_ERROR_REASONS,
  type LogSourceErrorReason,
} from '@squad/shared-config';
import type { Logger } from 'pino';
import ssh2, { type ClientChannel, type Client as SshClient } from 'ssh2';
import { createLineSplitter } from './line-splitter.js';

// Same CommonJS caveat as the API route: take the default export and
// destructure, so the built worker never depends on cjs-module-lexer.
const { Client } = ssh2;

type SshTailState = 'connecting' | 'connected' | 'error';

interface SshTailStatus {
  state: SshTailState;
  /**
   * Why the session is down, one of {@link LOG_SOURCE_ERROR_REASONS} (never a raw ssh2 message,
   * which names the host); set only on `error`, that is from the
   * {@link LOG_SOURCE_ERROR_AFTER_ATTEMPTS}th consecutive failure. Null otherwise.
   */
  error: LogSourceErrorReason | null;
  /** SHA-256 fingerprint of the host key the session was (or was being) opened against. */
  hostKeyFingerprint: string | null;
}

const SQUAD_LINE_TIMESTAMP = /^\[(\d{4}\.\d{2}\.\d{2}-\d{2}\.\d{2}\.\d{2}:\d{3})\]/;

type SshTailGap = { lastLineAt: string; firstLineAt: string };

/** The Squad timestamp a log line starts with, or null for a line without one (a continuation). */
function squadLineTimestamp(line: string): string | null {
  return SQUAD_LINE_TIMESTAMP.exec(line)?.[1] ?? null;
}

/**
 * Whether the first timestamped line after a reconnect proves a loss. The timestamp format is
 * fixed-width, so string order is time order: a replay that reaches back to `lastLineAt` or earlier
 * lost nothing, one that starts later did.
 */
function findGap(lastLineAt: string | null, firstLineAt: string): SshTailGap | null {
  if (lastLineAt === null || firstLineAt <= lastLineAt) return null;
  return { lastLineAt, firstLineAt };
}

/**
 * Remembers the newest Squad timestamp delivered, across reconnects, and reports a gap for the
 * first timestamped line of every attach after the first. In memory only: a worker restart starts
 * with nothing to compare against.
 */
function createGapTracker(onGap: ((gap: SshTailGap) => void) | undefined) {
  let lastLineAt: string | null = null;
  let checkNextTimestamp = false;
  return {
    /**
     * Call when a session attached; its first timestamped line is then compared with the newest
     * one so far (on the first attach there is none, so nothing is reported).
     */
    attached(): void {
      checkNextTimestamp = true;
    },
    /** Call for every delivered line, before it is handed on. */
    observe(line: string): void {
      const timestamp = squadLineTimestamp(line);
      if (timestamp === null) return;
      if (checkNextTimestamp) {
        checkNextTimestamp = false;
        const gap = findGap(lastLineAt, timestamp);
        if (gap) onGap?.(gap);
      }
      if (lastLineAt === null || timestamp > lastLineAt) lastLineAt = timestamp;
    },
  };
}

export interface SshTailParams {
  serverId: string;
  host: string;
  port: number;
  username: string;
  /** PEM private key (RSA PKCS#1) — decrypted by the caller, never logged. */
  privateKey: string;
  logPath: string;
  /**
   * Trust-on-first-use pin. `null` accepts whatever key the host presents and
   * reports it through `onHostKey`; a non-null value refuses any other key.
   */
  expectedHostKeyFingerprint: string | null;
  log: Logger;
  onLine: (line: string) => void;
  onStatus?: (status: SshTailStatus) => void;
  /** Called once with the fingerprint pinned on first use (only when `expectedHostKeyFingerprint` is null). */
  onHostKey?: (fingerprint: string) => void;
  /**
   * Called once per reconnect when lines written during the outage were lost: the first
   * timestamped line after the reconnect is later than the last one delivered before it.
   * `lastLineAt` and `firstLineAt` are Squad timestamps (`YYYY.MM.DD-HH.MM.SS:mmm`).
   */
  onGap?: (gap: { lastLineAt: string; firstLineAt: string }) => void;
  /** Lines replayed from the end of the file on (re)connect. */
  tailLines?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  readyTimeoutMs?: number;
}

const SOCKET_CODE_REASONS: Record<string, LogSourceErrorReason> = {
  ECONNREFUSED: LOG_SOURCE_ERROR_REASONS.connectionRefused,
  EHOSTUNREACH: LOG_SOURCE_ERROR_REASONS.connectionRefused,
  ENETUNREACH: LOG_SOURCE_ERROR_REASONS.connectionRefused,
  ECONNRESET: LOG_SOURCE_ERROR_REASONS.connectionClosed,
  ENOTFOUND: LOG_SOURCE_ERROR_REASONS.hostNotFound,
  EAI_AGAIN: LOG_SOURCE_ERROR_REASONS.hostNotFound,
  ETIMEDOUT: LOG_SOURCE_ERROR_REASONS.timeout,
};

/**
 * Maps an error from the ssh2 client or its socket to a fixed reason. The message is dropped on
 * purpose: Node socket errors read "connect ECONNREFUSED 203.0.113.5:22" and "getaddrinfo ENOTFOUND
 * host", and ssh2 names the host in its DNS errors, while the status key is served to every user
 * who can see the server list.
 */
function connectionErrorReason(
  err: Error & { level?: string; code?: string },
): LogSourceErrorReason {
  if (err.level === 'client-authentication') return LOG_SOURCE_ERROR_REASONS.authFailed;
  if (err.level === 'client-timeout') return LOG_SOURCE_ERROR_REASONS.timeout;
  if (err.level === 'client-dns') return LOG_SOURCE_ERROR_REASONS.hostNotFound;
  return (err.code && SOCKET_CODE_REASONS[err.code]) || LOG_SOURCE_ERROR_REASONS.unknown;
}

/** `SHA256:<base64>` in OpenSSH's presentation, over the raw host key blob. */
export function hostKeyFingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/**
 * The exec line the game host runs. `logPath` is validated upstream
 * (`remoteLogPath` in shared-types) to a closed character set without quotes
 * or whitespace, so wrapping it in single quotes is a complete escape.
 * `-F` (not `-f`) follows the file across Squad's nightly restart, which
 * recreates `SquadGame.log` and moves the old one to `SquadGame-backup-*`.
 */
export function tailCommand(logPath: string, lines: number): string {
  if (!/^\/[A-Za-z0-9._/-]+$/.test(logPath) || logPath.split('/').includes('..')) {
    throw new Error(`refusing to tail unsafe path ${JSON.stringify(logPath)}`);
  }
  return `tail -n ${Math.max(0, Math.floor(lines))} -F -- '${logPath}'`;
}

/**
 * Keeps an SSH `tail -F` session open against a remote `SquadGame.log`,
 * splitting stdout into lines with the same splitter as the container tail and
 * reconnecting with exponential backoff whenever the session drops. Returns
 * a stop function; after it is called no further callbacks fire.
 */
export function tailSshLog(params: SshTailParams): () => void {
  const {
    serverId,
    host,
    port,
    username,
    privateKey,
    logPath,
    log,
    onLine,
    onStatus,
    onHostKey,
    onGap,
  } = params;
  const tailLines = params.tailLines ?? 200;
  const initialBackoff = params.initialBackoffMs ?? 1_000;
  const maxBackoff = params.maxBackoffMs ?? 60_000;
  const readyTimeout = params.readyTimeoutMs ?? 15_000;
  const command = tailCommand(logPath, tailLines);

  let aborted = false;
  let attempt = 0;
  let conn: SshClient | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let expectedFingerprint = params.expectedHostKeyFingerprint;
  let lastFingerprint: string | null = null;
  // Why the previous attempt failed; kept across the next attempt so a persistent failure
  // (a rejected key, a wrong path) stays visible instead of flashing back to "connecting".
  let lastFailure: LogSourceErrorReason | null = null;
  const gaps = createGapTracker(onGap);

  const report = (state: SshTailState, error: LogSourceErrorReason | null) => {
    if (aborted) return;
    onStatus?.({ state, error, hostKeyFingerprint: lastFingerprint });
  };

  // `error` with the reason once the attempts since the last successful attach reach the
  // threshold; below it a blip is a plain `connecting` without a reason (the api shows
  // `connecting` with a reason as an error at once), and a persistent failure (#98: the key
  // stopped being accepted) is an error.
  const reportRetry = () => {
    if (attempt >= LOG_SOURCE_ERROR_AFTER_ATTEMPTS) report('error', lastFailure);
    else report('connecting', null);
  };

  const scheduleReconnect = (reason: LogSourceErrorReason, detail: string) => {
    if (aborted) return;
    const delay = Math.min(maxBackoff, initialBackoff * 2 ** Math.min(attempt, 10));
    attempt += 1;
    lastFailure = reason;
    log.warn({ serverId, host, port, delay, reason, detail }, 'ssh tail dropped → reconnect');
    reportRetry();
    retryTimer = setTimeout(connect, delay);
  };

  function connect(): void {
    if (aborted) return;
    retryTimer = null;
    reportRetry();
    const client = new Client();
    conn = client;
    let settled = false;
    const deliver = (line: string) => {
      gaps.observe(line);
      onLine(line);
    };
    const splitLines = createLineSplitter(deliver, () =>
      log.warn({ serverId }, 'ssh tail line exceeded limit, discarded'),
    );
    let hostKeyRejected: string | null = null;

    const fail = (reason: LogSourceErrorReason, detail: string) => {
      if (settled) return;
      settled = true;
      client.end();
      if (conn === client) conn = null;
      scheduleReconnect(reason, detail);
    };

    client.on('ready', () => {
      client.exec(command, (err: Error | undefined, stream: ClientChannel) => {
        if (err) {
          fail(LOG_SOURCE_ERROR_REASONS.tailExited, `exec failed: ${err.message}`);
          return;
        }
        attempt = 0;
        lastFailure = null;
        log.info({ serverId, host, port, logPath }, 'ssh tail attached');
        report('connected', null);
        gaps.attached();
        // A multi-byte character can straddle two network chunks; the decoder
        // holds the partial bytes back instead of turning them into U+FFFD.
        const decoder = new StringDecoder('utf8');
        stream.on('data', (chunk: Buffer) => {
          if (aborted) return;
          splitLines(decoder.write(chunk));
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          log.warn({ serverId, stderr: chunk.toString('utf-8').slice(0, 300) }, 'ssh tail stderr');
        });
        stream.on('close', (code: number | null) => {
          fail(LOG_SOURCE_ERROR_REASONS.tailExited, `tail exited (code ${code ?? 'null'})`);
        });
      });
    });
    client.on('error', (err: Error) => {
      fail(
        hostKeyRejected ? LOG_SOURCE_ERROR_REASONS.hostKeyChanged : connectionErrorReason(err),
        hostKeyRejected ?? err.message,
      );
    });
    client.on('close', () => {
      fail(LOG_SOURCE_ERROR_REASONS.connectionClosed, 'connection closed');
    });

    try {
      client.connect({
        host,
        port,
        username,
        privateKey,
        readyTimeout,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 3,
        hostVerifier: (key: Buffer) => {
          const fp = hostKeyFingerprint(key);
          lastFingerprint = fp;
          if (expectedFingerprint && expectedFingerprint !== fp) {
            hostKeyRejected = `host key changed: expected ${expectedFingerprint}, got ${fp}`;
            log.error({ serverId, host, expected: expectedFingerprint, got: fp }, hostKeyRejected);
            return false;
          }
          if (!expectedFingerprint) {
            expectedFingerprint = fp;
            onHostKey?.(fp);
          }
          return true;
        },
      });
    } catch (err) {
      fail(LOG_SOURCE_ERROR_REASONS.unknown, `connect threw: ${(err as Error).message}`);
    }
  }

  connect();

  return () => {
    aborted = true;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    conn?.end();
    conn = null;
  };
}
