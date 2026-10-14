/**
 * Reading the domain event streams (`events:global`, `events:server:<id>`) as a Redis consumer
 * group: the helpers every stream consumer needs, kept in one place so a fix reaches all of them.
 */
import { type EventEnvelope, eventEnvelope, STREAM_NAME } from '@squad/shared-types';
import type { Redis } from 'ioredis';

/**
 * A live per-server stream is exactly `events:server:<id>`. The SCAN pattern `events:server:*`
 * also matches the RNSquadJS sidecar's shadow copy `events:server:<id>:shadow`, which must never
 * be consumed: it duplicates events the live stream already carries under different `event_id`s.
 */
export const LIVE_SERVER_STREAM = /^events:server:[^:]+$/;

/**
 * Parses the `envelope` field out of a raw XREADGROUP field array (as produced by
 * `apps/workers/src/log-ingest/publish.ts`'s `['envelope', json]` XADD) and validates it against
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
 * Finds every key matching `pattern` with `SCAN`, keeping those `accept` takes. Discovery is by
 * key scan, not a database query, so a stream that appears after the consumer started is picked
 * up on the next refresh.
 *
 * @param redis - The connection to scan with.
 * @param pattern - A `MATCH` glob such as `events:server:*`.
 * @param accept - Filter for keys the glob over-matches.
 * @returns The accepted keys.
 */
export async function scanStreams(
  redis: Redis,
  pattern: string,
  accept: (key: string) => boolean = () => true,
): Promise<string[]> {
  const found: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    for (const key of keys) if (accept(key)) found.push(key);
    cursor = next;
  } while (cursor !== '0');
  return found;
}

/**
 * Discovers every event stream a consumer might care about: the shared `events:global` stream plus
 * every per-server `events:server:<id>` stream currently present in Redis (via `SCAN`, not a DB
 * query, so a consumer needs no database for it). Consumers call it every few seconds, so a newly
 * started game server's stream is picked up without a restart. Sidecar shadow streams are skipped
 * (see {@link LIVE_SERVER_STREAM}).
 */
export async function discoverEventStreams(redis: Redis): Promise<string[]> {
  const serverStreams = await scanStreams(redis, 'events:server:*', (key) =>
    LIVE_SERVER_STREAM.test(key),
  );
  return [...new Set([STREAM_NAME.eventsGlobal(), ...serverStreams])];
}
