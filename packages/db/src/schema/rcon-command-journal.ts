import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Append-only journal of the RCON commands the panel sends (#185). One command leaves a
 * write-ahead `sent` row before it reaches the socket and one terminal row after (`replied`,
 * `timeout`, `socket_closed`, `client_closed`); a command the queue declines before the wire leaves
 * a single `refused` row with the reason. The panel's own polls are not written one by one: each verb
 * leaves one `rollup` row per minute (count, errors, p95 and max duration), plus a full row for
 * every failed poll and for the first poll of each connection. `request_id` joins the rows of one command, and the
 * `moderation_actions.context.rcon_request_id` of the API path. Partitioned daily by `ts`
 * (`worker-event-partition` creates the partitions and drops them after
 * `RCON_COMMAND_JOURNAL_RETENTION_DAYS`, default 90); UPDATE and DELETE are refused by a trigger,
 * retention is a partition drop. Free text is redacted before it is written (see
 * `apps/workers/src/rcon/journal.ts`). `server_id` carries no foreign key: the journal outlives a
 * deleted server.
 */
export const rconCommandJournal = pgTable(
  'rcon_command_journal',
  {
    id: uuid('id').notNull(),
    ts: timestamp('ts', { withTimezone: true, mode: 'date' }).notNull(),
    serverId: uuid('server_id').notNull(),
    requestId: text('request_id'),
    /** Who sent it: `api:<route>`, `worker:<component>`, `legacy` (a producer that names no source) or `unknown`. */
    source: text('source').notNull(),
    actorPlayerId: uuid('actor_player_id'),
    phase: text('phase').notNull(),
    verb: text('verb').notNull(),
    argsRedacted: text('args_redacted'),
    /** Why a command was refused, or the error of a failed terminal row. */
    reason: text('reason'),
    replyRedacted: text('reply_redacted'),
    replyBytes: integer('reply_bytes'),
    /** `rejected` when the reply is a known game rejection text, otherwise `unknown`. */
    replyVerdict: text('reply_verdict'),
    /** The duration of the command; the p95 of the minute on a `rollup` row. */
    durationMs: integer('duration_ms'),
    /** The socket the command went out on; the `rcon.disconnected` diagnostic of that socket names the same id. */
    connectionId: uuid('connection_id'),
    /** `rollup` rows only: polls of `verb` in the minute starting at `ts`, how many failed, the slowest one. */
    pollCount: integer('poll_count'),
    pollErrors: integer('poll_errors'),
    durationMaxMs: integer('duration_max_ms'),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.ts] }),
    index('rcon_command_journal_server_ts_idx').on(table.serverId, table.ts.desc()),
    index('rcon_command_journal_request_idx').on(table.requestId),
    check(
      'rcon_command_journal_phase_chk',
      sql`phase IN ('sent','replied','timeout','socket_closed','client_closed','refused','rollup')`,
    ),
  ],
);

export type RconCommandJournalRow = typeof rconCommandJournal.$inferSelect;
export type NewRconCommandJournalRow = typeof rconCommandJournal.$inferInsert;
