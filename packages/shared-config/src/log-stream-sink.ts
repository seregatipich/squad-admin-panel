import { Writable } from 'node:stream';
import { redactDiscordSecrets, redactUrlCredentials } from './discord-redaction.js';
import {
  encodeLogEntry,
  LOG_SOURCES,
  type LogLevel,
  type LogSource,
  PANEL_LOGS_MAXLEN,
  PANEL_LOGS_STREAM,
} from './log-stream.js';

interface RedisLike {
  xadd(...args: unknown[]): Promise<string | null>;
}

export interface RedisSinkOptions {
  redis: RedisLike;
  defaultSource: LogSource;
  minLevel?: LogLevel;
}

const PINO_TO_LEVEL: Array<[number, LogLevel]> = [
  [60, 'error'],
  [50, 'error'],
  [40, 'warn'],
  [30, 'info'],
  [20, 'debug'],
];

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function pinoLevelToLog(n: number): LogLevel {
  for (const [k, v] of PINO_TO_LEVEL) if (n >= k) return v;
  return 'debug';
}

function isLogSource(s: unknown): s is LogSource {
  return (LOG_SOURCES as readonly unknown[]).includes(s);
}

const PINO_META_KEYS = new Set([
  'level',
  'msg',
  'time',
  'pid',
  'hostname',
  'src',
  'serverId',
  'service',
  'v',
  'name',
  'reqId',
  'req',
  'res',
  'responseTime',
]);

/**
 * Longest unterminated line the sink holds while waiting for its newline. A
 * writer that never sends one (or a runaway log line) would otherwise grow the
 * buffer without bound; past this the partial line is dropped — it could not
 * be parsed as a whole JSON record anyway — together with the rest of that
 * line up to its newline.
 */
export const LOG_SINK_MAX_PENDING_CHARS = 1024 * 1024;

const REDACTED_VALUE = '[redacted]';

/** Normalised key fragments whose value is treated as a secret wherever they appear. */
const SECRET_KEY_FRAGMENTS = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'authorization',
  'cookie',
  'credential',
];

/** Normalised key suffixes naming a secret key (but not `cacheKey`, `streamKey`, …). */
const SECRET_KEY_SUFFIXES = [
  'apikey',
  'privatekey',
  'encryptionkey',
  'licensekey',
  'accesskey',
  'sessionkey',
  'signingkey',
  'secretkey',
];

function isSecretKey(key: string): boolean {
  const normalised = key.toLowerCase().replace(/[_-]/g, '');
  return (
    normalised === 'key' ||
    SECRET_KEY_FRAGMENTS.some((fragment) => normalised.includes(fragment)) ||
    SECRET_KEY_SUFFIXES.some((suffix) => normalised.endsWith(suffix))
  );
}

/**
 * Copies a log context with the value of every secret-looking key (password,
 * token, secret, authorization, cookie, credential, `*ApiKey`, `key`, …)
 * replaced by `[redacted]`, at any depth. The panel log stream is readable
 * from the web UI, a far wider audience than the host's container logs, and
 * the workers' pino instances have no `redact` paths of their own.
 */
function redactContext(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactContext);
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = isSecretKey(key) ? REDACTED_VALUE : redactContext(inner);
  }
  return out;
}

/**
 * Pino destination that copies every log line into the `panel:logs` Redis
 * stream. Context fields are forwarded with secret-looking keys redacted and
 * Discord webhook tokens masked; unterminated input is bounded by
 * {@link LOG_SINK_MAX_PENDING_CHARS}.
 *
 * @param opts - Redis client, fallback source and minimum level.
 * @returns A `Writable` to pass to `pino.multistream`.
 */
export function redisSinkStream(opts: RedisSinkOptions): Writable {
  const { redis, defaultSource, minLevel = 'debug' } = opts;
  const minRank = LEVEL_RANK[minLevel];
  let warned = false;
  let buffer = '';
  let discardingOversizedLine = false;

  const writeLine = async (line: string): Promise<void> => {
    if (line.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(redactUrlCredentials(redactDiscordSecrets(line)));
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    const obj = parsed as Record<string, unknown>;
    const level = pinoLevelToLog(typeof obj.level === 'number' ? obj.level : 30);
    if (LEVEL_RANK[level] < minRank) return;
    const source = isLogSource(obj.src) ? obj.src : defaultSource;
    const msg = typeof obj.msg === 'string' ? obj.msg : '';
    const serverId = typeof obj.serverId === 'string' ? obj.serverId : undefined;
    const ctx: Record<string, unknown> = {};
    for (const k of Object.keys(obj)) {
      if (PINO_META_KEYS.has(k)) continue;
      ctx[k] = isSecretKey(k) ? REDACTED_VALUE : redactContext(obj[k]);
    }
    const fields = encodeLogEntry({
      source,
      level,
      serverId,
      msg,
      ctx: Object.keys(ctx).length ? ctx : undefined,
    });
    const args: unknown[] = [PANEL_LOGS_STREAM, 'MAXLEN', '~', String(PANEL_LOGS_MAXLEN), '*'];
    for (const [k, v] of Object.entries(fields)) args.push(k, v);
    try {
      await redis.xadd(...args);
    } catch (err) {
      if (!warned) {
        warned = true;
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[log-stream-sink] redis xadd failed: ${message}\n`);
      }
    }
  };

  return new Writable({
    write(chunk, _enc, cb) {
      let text = String(chunk);
      if (discardingOversizedLine) {
        const newline = text.indexOf('\n');
        if (newline === -1) {
          cb();
          return;
        }
        discardingOversizedLine = false;
        text = text.slice(newline + 1);
      }
      buffer += text;
      const lines = buffer.split('\n');
      buffer = lines.pop() as string;
      if (buffer.length > LOG_SINK_MAX_PENDING_CHARS) {
        buffer = '';
        discardingOversizedLine = true;
      }
      Promise.all(lines.map((line) => writeLine(line))).then(
        () => cb(),
        () => cb(),
      );
    },
    final(cb) {
      if (buffer.length > 0) {
        writeLine(buffer).then(
          () => cb(),
          () => cb(),
        );
        buffer = '';
        return;
      }
      cb();
    },
  });
}
