/**
 * Writing domain events to the Redis event streams (`events:global`,
 * `events:server:<id>`), the producer side of the consumer helpers in
 * `event-streams.ts`.
 */
import { DEDUP_KEY, DEDUP_TTL_SECONDS, type EventEnvelope, STREAM_NAME } from '@squad/shared-types';

/** The one Redis method {@link publishEnvelope} needs; satisfied by an ioredis client. */
export interface EnvelopeStreamWriter {
  xadd(key: string, ...args: string[]): Promise<unknown>;
}

/** The Redis methods {@link publishEnvelopeOnce} needs; satisfied by an ioredis client. */
export interface EnvelopeDedupStore extends EnvelopeStreamWriter {
  exists(key: string): Promise<number>;
  set(key: string, value: string, expiryMode: 'EX', seconds: number): Promise<unknown>;
}

/** Approximate cap (`MAXLEN ~`) on every event stream, so a stalled consumer cannot grow Redis without bound. */
export const EVENT_STREAM_MAXLEN = 10_000;

/**
 * Appends `envelope` to its event stream: `events:server:<id>` for a server
 * event, `events:global` otherwise, under the `envelope` field consumers parse
 * with `parseStreamEnvelope`.
 *
 * @param redis - Anything with the ioredis `xadd` signature.
 * @param envelope - The envelope to publish.
 * @throws Whatever `xadd` throws; callers that treat publishing as best-effort catch it.
 */
export async function publishEnvelope(
  redis: EnvelopeStreamWriter,
  envelope: EventEnvelope,
): Promise<void> {
  await redis.xadd(
    envelope.server_id ? STREAM_NAME.eventsServer(envelope.server_id) : STREAM_NAME.eventsGlobal(),
    'MAXLEN',
    '~',
    String(EVENT_STREAM_MAXLEN),
    '*',
    'envelope',
    JSON.stringify(envelope),
  );
}

/**
 * Publishes `envelope` unless this producer group already published it, using
 * a producer-side `dedup:<group>:<event_id>` key (one day TTL). The real
 * idempotency stays at the consumers, which check their own dedup keys; this
 * key only stops a re-processed source (a replayed log line, a retried call)
 * from appending the same event to the stream again.
 *
 * The key is set after the XADD, never before: a claim taken first would
 * survive a failed XADD whose release (`DEL`) fails too during a Redis blip,
 * and the retry would then be skipped for good. This way a failed XADD leaves
 * nothing behind, and the one window left (XADD succeeded, the key write
 * failed) can only publish the envelope twice, which the consumers' dedup
 * absorbs.
 *
 * @param redis - Anything with the ioredis `exists`, `xadd` and `set` signatures.
 * @param envelope - The envelope to publish.
 * @param dedupGroup - Producer group naming the dedup key, e.g. `log-ingest:v1`.
 * @throws Whatever `exists` or `xadd` throws; a failure of the final `set` is thrown too, after the publish.
 */
export async function publishEnvelopeOnce(
  redis: EnvelopeDedupStore,
  envelope: EventEnvelope,
  dedupGroup: string,
): Promise<void> {
  const key = DEDUP_KEY(dedupGroup, envelope.event_id);
  if ((await redis.exists(key)) === 1) return;

  await publishEnvelope(redis, envelope);
  await redis.set(key, '1', 'EX', DEDUP_TTL_SECONDS);
}
