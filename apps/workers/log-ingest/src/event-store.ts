import { type DatabaseClient, events } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';

export interface PersistEventResult {
  eventId: string;
  /** `false` when the envelope was already stored (a replayed log line). */
  inserted: boolean;
}

/**
 * Stores one envelope in `events`. Idempotent through the table's primary key
 * `(event_id, occurred_at)`: log-ingest derives both from the log line, so a
 * replay conflicts and is skipped. No `processed_events` row is written — it
 * duplicated that guarantee and, never pruned, grew by one row per log line
 * (#62).
 */
export async function persistEventEnvelope(
  db: DatabaseClient,
  envelope: EventEnvelope,
): Promise<PersistEventResult> {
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

  return { eventId: envelope.event_id, inserted: inserted.length > 0 };
}

/**
 * Persists the envelope and reports whether this is the first time its log
 * line was seen. Enforcement reacts to a join only when it is new: a restart
 * or an SSH reconnect replays the last log lines, and every replayed join
 * older than a handler's cooldown would otherwise be enforced again (new
 * kick, new `moderation_actions` row, grown hit counters).
 *
 * A failed insert answers `true` (fail open): a join must not escape
 * enforcement because the `events` table hiccuped, and the handlers' own
 * cooldowns still bound the repeats.
 *
 * @param db - panel database
 * @param envelope - an envelope produced by the log parser
 * @param onError - called with the insert failure; it is never rethrown
 * @returns `false` only when the envelope was already stored (a replay)
 */
export async function persistIsNewEvent(
  db: DatabaseClient,
  envelope: EventEnvelope,
  onError: (err: Error) => void,
): Promise<boolean> {
  try {
    return (await persistEventEnvelope(db, envelope)).inserted;
  } catch (err) {
    onError(err as Error);
    return true;
  }
}
