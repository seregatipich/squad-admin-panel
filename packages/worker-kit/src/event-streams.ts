/**
 * Reading the domain event streams (`events:global`, `events:server:<id>`) as a Redis consumer
 * group: the helpers every stream consumer needs, kept in one place so a fix reaches all of them
 * (the sidecar shadow stream bug, #16, once had to be fixed in several copies).
 */
import { type EventEnvelope, eventEnvelope, STREAM_NAME } from '@squad/shared-types';
import type { Redis } from 'ioredis';

/**
 * A live per-server stream is exactly `events:server:<id>`. The SCAN pattern `events:server:*`
 * also matches the RNSquadJS sidecar's shadow copy `events:server:<id>:shadow`, which must never
 * be consumed: it duplicates events the live stream already carries under different `event_id`s
 * (#16).
 */
export const LIVE_SERVER_STREAM = /^events:server:[^:]+$/;

/**
 * Parses the `envelope` field out of a raw XREADGROUP field array (as produced by
 * `apps/workers/log-ingest/src/publish.ts`'s `['envelope', json]` XADD) and validates it against
 * the shared `eventEnvelope` schema.
 *
 * @param fields - The flat `[name, value, ...]` field list of one stream entry.
 * @returns The envelope, or `null` for a malformed or missing field instead of throwing, so one
 *   bad entry never aborts the consumer loop.
 */
export function parseStreamEnvelope(fields: string[]): EventEnvelope | null {
  const idx = fields.indexOf('envelope');
  const raw = idx >= 0 ? fields[idx + 1] : undefined;
  if (!raw) return null;
  try {
    const parsed = eventEnvelope.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Creates the consumer group for `stream` if it doesn't already exist (idempotent).
 *
 * @param startId - Where a newly created group starts reading: `'$'` (default) skips the entries
 *   already in the stream, `'0'` delivers all of them.
 */
export async function ensureConsumerGroup(
  redis: Redis,
  stream: string,
  group: string,
  startId: '$' | '0' = '$',
): Promise<void> {
  await redis.xgroup('CREATE', stream, group, startId, 'MKSTREAM').catch((err: Error) => {
    if (!String(err.message).includes('BUSYGROUP')) throw err;
  });
}

/**
 * Discovers every event stream a consumer might care about: the shared `events:global` stream plus
 * every per-server `events:server:<id>` stream currently present in Redis (via `SCAN`, not a DB
 * query, so a consumer needs no database for it). Consumers call it every few seconds, so a newly
 * started game server's stream is picked up without a restart. Sidecar shadow streams are skipped
 * (see {@link LIVE_SERVER_STREAM}).
 */
export async function discoverEventStreams(redis: Redis): Promise<string[]> {
  const streams = new Set<string>([STREAM_NAME.eventsGlobal()]);
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'events:server:*', 'COUNT', 100);
    for (const key of keys) {
      if (LIVE_SERVER_STREAM.test(key)) streams.add(key);
    }
    cursor = next;
  } while (cursor !== '0');
  return [...streams];
}
