import type { DatabaseClient } from '@squad/db';
import { rconCommandJournal } from '@squad/db/schema';
import { buildJournalRecord, type RconJournalEvent } from '@squad/shared-types';

/**
 * The RCON command journal sink of the API's direct connection (`rconSendOnce`, #185). The worker
 * journals what it sends through Redis and `worker-rcon`; the API's own short-lived connection
 * bypasses all of that, so it writes the row itself, built by the same `buildJournalRecord` (same
 * redaction, the connection's password never stored). A failed insert is swallowed: the journal
 * must not fail a server stop.
 *
 * @param db - The API's database client.
 * @param serverId - The server the direct command goes to.
 * @param password - The connection's RCON password, kept out of every column.
 */
export function directRconJournal(
  db: DatabaseClient,
  serverId: string,
  password: string,
): (event: RconJournalEvent) => Promise<void> {
  return async (event) => {
    const record = buildJournalRecord(serverId, event, password);
    try {
      await db.insert(rconCommandJournal).values({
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
      });
    } catch {
      // A gap in the journal, never a failed command.
    }
  };
}
