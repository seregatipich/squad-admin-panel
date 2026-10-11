import { DEDUP_KEY, DEDUP_TTL_SECONDS, type EventEnvelope, STREAM_NAME } from '@squad/shared-types';
import type Redis from 'ioredis';
import { streamFor } from './parser/ingest.js';

/**
 * Publish a single envelope to the per-server stream with client-side
 * dedup. The real idempotency happens at the consumer: they check
 * dedup:${group}:${event_id} before processing. The producer-side key only
 * suppresses re-publishing a line that was already appended to the stream.
 *
 * The key is set after the XADD, never before: a claim taken first would
 * survive a failed XADD whose release (`DEL`) fails too during a Redis blip,
 * and the replay of the line would then be skipped for good. This way a failed
 * XADD leaves nothing behind, and the one window left (XADD succeeded, the
 * key write failed) can only publish the envelope twice, which the consumers'
 * own dedup absorbs.
 */
export async function publish(redis: Redis, envelope: EventEnvelope): Promise<void> {
  const key = DEDUP_KEY('log-ingest:v1', envelope.event_id);
  if ((await redis.exists(key)) === 1) return;

  await redis.xadd(
    envelope.server_id ? streamFor(envelope.server_id) : STREAM_NAME.eventsGlobal(),
    'MAXLEN',
    '~',
    '10000',
    '*',
    'envelope',
    JSON.stringify(envelope),
  );
  await redis.set(key, '1', 'EX', DEDUP_TTL_SECONDS);
}
