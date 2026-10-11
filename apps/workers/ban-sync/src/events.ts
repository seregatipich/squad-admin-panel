import { type DatabaseClient, insertEventEnvelope } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { publishEnvelopeOnce } from '@squad/worker-kit';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';

const EVENT_PERSIST_GROUP = 'worker-ban-sync:v1';

export type BansyncEventType = 'bansync.completed' | 'bansync.failed';

export interface BansyncCompletedPayload {
  source_id: string;
  added: number;
  updated: number;
  revoked: number;
  skipped: number;
  duration_ms: number;
  bytes: number;
}

export interface BansyncFailedPayload {
  source_id: string;
  error: string;
  consecutive_failures: number;
  duration_ms: number | null;
}

/** Builds a validated `bansync.*` envelope with a system actor, ready to persist and publish. */
export function buildBansyncEnvelope(
  type: BansyncEventType,
  payload: BansyncCompletedPayload | BansyncFailedPayload,
): EventEnvelope {
  return {
    event_id: uuidv7(),
    version: 1,
    type,
    server_id: null,
    ts: new Date().toISOString(),
    actor: { kind: 'system', id: 'ban-sync' },
    correlation_id: null,
    payload,
  };
}

/**
 * Persists an envelope to `events` (idempotent through the table's
 * `(event_id, occurred_at)` primary key, so a retried call is a no-op; no
 * `processed_events` row is written, see #62), then publishes it to
 * `events:global` once per event id (`publishEnvelopeOnce`: the producer-side
 * dedup key is written only after the XADD, so a failed XADD leaves nothing
 * behind and a retry of the same envelope publishes it). It is deliberately
 * not published to the `live-bus` pub/sub channel: that channel is forwarded to
 * every WebSocket viewer, while `bansync.*` payloads name ban sources and fetch
 * errors and have no consumer.
 */
export async function persistAndPublish(
  db: DatabaseClient,
  redis: Pick<Redis, 'exists' | 'xadd' | 'set'>,
  envelope: EventEnvelope,
): Promise<void> {
  await insertEventEnvelope(db, envelope);
  await publishEnvelopeOnce(redis, envelope, EVENT_PERSIST_GROUP);
}
