import type { EventEnvelope } from '@squad/shared-types';
import { publishEnvelopeOnce } from '@squad/worker-kit';
import type Redis from 'ioredis';

/** Producer group naming log-ingest's `dedup:<group>:<event_id>` keys. */
const PRODUCER_GROUP = 'log-ingest:v1';

/**
 * Publishes one parsed log envelope to its event stream with producer-side
 * dedup (see `publishEnvelopeOnce` in `@squad/worker-kit`: the key is written
 * after the XADD, never before). The real idempotency happens at the
 * consumers, which check `dedup:<group>:<event_id>` before processing.
 */
export async function publish(redis: Redis, envelope: EventEnvelope): Promise<void> {
  await publishEnvelopeOnce(redis, envelope, PRODUCER_GROUP);
}
