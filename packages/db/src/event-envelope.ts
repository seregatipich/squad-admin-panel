import type { DatabaseClient } from './client.js';
import { events } from './schema/events.js';

/**
 * The fields of an `EventEnvelope` (`@squad/shared-types`) that become an
 * `events` row. Declared structurally so this package does not depend on
 * shared-types; an `EventEnvelope` satisfies it.
 */
export interface EventEnvelopeRecord {
  event_id: string;
  server_id: string | null;
  ts: string;
  type: string;
  version: number;
  actor: { kind: string; id: string | null } | null;
  correlation_id: string | null;
  payload?: unknown;
}

/**
 * Stores an event envelope in `events`. Idempotent through the table's primary
 * key `(event_id, occurred_at)`: a producer that derives both from its input
 * (a log line) or retries with the same envelope conflicts and is skipped.
 *
 * @param db - Database client or an open transaction.
 * @param envelope - The envelope to store; `ts` becomes `occurred_at`, `type` becomes `kind`.
 * @returns `true` when the row was inserted, `false` when it was already stored.
 */
export async function insertEventEnvelope(
  db: Pick<DatabaseClient, 'insert'>,
  envelope: EventEnvelopeRecord,
): Promise<boolean> {
  const inserted = await db
    .insert(events)
    .values({
      eventId: envelope.event_id,
      serverId: envelope.server_id,
      occurredAt: new Date(envelope.ts),
      kind: envelope.type,
      version: envelope.version,
      actorKind: envelope.actor?.kind ?? null,
      actorId: envelope.actor?.id ?? null,
      correlationId: envelope.correlation_id,
      payload: envelope.payload,
    })
    .onConflictDoNothing({ target: [events.eventId, events.occurredAt] })
    .returning({ eventId: events.eventId });
  return inserted.length > 0;
}
