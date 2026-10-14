import { type LogSource, redisSinkStream } from '@squad/shared-config';
import type { Redis } from 'ioredis';
import pino, { type Logger, multistream } from 'pino';

/**
 * Creates a worker's JSON logger: level from `LOG_LEVEL` (default `info`) and
 * every line tagged with `service: "worker-<name>"`.
 *
 * @param name - The worker name without the `worker-` prefix, e.g. `role-expirer`.
 * @param sink - When given, every line is also copied into the panel log stream
 *   (`panel:logs`) through `sink.redis`, under `sink.source` unless the line carries its own.
 * @returns A pino logger.
 */
export function createWorkerLog(name: string, sink?: { redis: Redis; source: LogSource }): Logger {
  const options = { level: process.env.LOG_LEVEL ?? 'info', base: { service: `worker-${name}` } };
  if (!sink) return pino(options);
  return pino(
    options,
    multistream([
      { stream: process.stdout },
      { stream: redisSinkStream({ redis: sink.redis, defaultSource: sink.source }) },
    ]),
  );
}
