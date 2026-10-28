import type { DatabaseClient } from '@squad/db';
import { rconCommandJournal } from '@squad/db/schema';
import {
  journalRecordFromFields,
  RCON_JOURNAL_STREAM,
  type RconJournalRecord,
} from '@squad/shared-types';
import { runStreamConsumer } from '@squad/worker-kit';
import type Redis from 'ioredis';
import type { Logger } from 'pino';

/** Consumer group of the flusher; one `worker-rcon` process owns the stream. */
export const JOURNAL_FLUSH_GROUP = 'rcon-journal-flush:v1';

export interface JournalFlushDeps {
  /** A connection of its own: the consumer's `XREADGROUP` blocks it. */
  redis: Redis;
  db: DatabaseClient;
  log: Pick<Logger, 'warn' | 'error'>;
  consumer: string;
  shouldStop: () => boolean;
  /** Called at the start of every loop iteration; feeds the heartbeat progress gate. */
  onIteration?: () => void;
  blockMs?: number;
}

/**
 * Inserts one journal row. `ON CONFLICT DO NOTHING` makes a redelivery after a crash between the
 * insert and the `XACK` harmless: the row id is generated once, when the event is built.
 */
export async function insertJournalRecord(
  db: DatabaseClient,
  record: RconJournalRecord,
): Promise<void> {
  await db
    .insert(rconCommandJournal)
    .values({
      id: record.id,
      ts: new Date(record.ts),
      serverId: record.server_id,
      requestId: record.request_id,
      source: record.source,
      actorPlayerId: record.actor_player_id,
      phase: record.phase,
      verb: record.verb,
      argsRedacted: record.args_redacted,
      reason: record.reason,
      replyRedacted: record.reply_redacted,
      replyBytes: record.reply_bytes,
      replyVerdict: record.reply_verdict,
      durationMs: record.duration_ms,
      connectionId: record.connection_id,
      pollCount: record.poll_count,
      pollErrors: record.poll_errors,
      durationMaxMs: record.duration_max_ms,
    })
    .onConflictDoNothing();
}

/**
 * Moves the journal stream into `rcon_command_journal` until `shouldStop`. A row the database
 * rejects stays pending and is retried by the shared reclaim sweep, which dead-letters it after
 * ten deliveries; a malformed entry is acknowledged without a row. Delivered entries are removed
 * from the stream (the table holds the history), so the stream's cap only matters during a
 * database outage.
 */
export async function runJournalFlush(deps: JournalFlushDeps): Promise<void> {
  await runStreamConsumer<RconJournalRecord>({
    redis: deps.redis,
    log: deps.log,
    group: JOURNAL_FLUSH_GROUP,
    consumer: deps.consumer,
    discoverStreams: async () => [RCON_JOURNAL_STREAM],
    bootStartId: '0',
    parse: (_stream, fields) => journalRecordFromFields(fields),
    handle: async (record, stream, id) => {
      await insertJournalRecord(deps.db, record);
      await deps.redis.xdel(stream, id);
    },
    shouldStop: deps.shouldStop,
    ...(deps.onIteration ? { onIteration: deps.onIteration } : {}),
    ...(deps.blockMs === undefined ? {} : { blockMs: deps.blockMs }),
  });
}
