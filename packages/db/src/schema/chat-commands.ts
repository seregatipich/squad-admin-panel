import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { servers } from './servers.js';

/** In-game chat commands recognized from live chat. */
export const CHAT_COMMAND_NAMES = ['stats', 'rules', 'report'] as const;
export type ChatCommandName = (typeof CHAT_COMMAND_NAMES)[number];

/**
 * How AUTO-4 answered an invocation. `rcon_warn` = an `AdminWarn` to the requesting player that
 * the game can have seen (answered, still in flight or of unknown result); `none` = recognized but
 * not answered (no Redis, a reply worker-rcon dropped before the game, one the game rejected or
 * one that could not be queued).
 */
export const CHAT_COMMAND_RESPONSE_SOURCES = ['rcon_warn', 'none'] as const;
export type ChatCommandResponseSource = (typeof CHAT_COMMAND_RESPONSE_SOURCES)[number];

/**
 * chat_command_invocations: append-only history of in-game chat commands (`!stats`, `!rules`,
 * `!report`) recognized by `worker-log-ingest`
 * (`apps/workers/src/log-ingest/chat/commands.ts`) and answered over RCON.
 */
export const chatCommandInvocations = pgTable(
  'chat_command_invocations',
  {
    id: uuid('id').primaryKey().notNull().defaultRandom(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    /** Resolved sender, or null when the sender could not be matched to a player. */
    playerId: uuid('player_id').references(() => players.id, { onDelete: 'set null' }),
    command: text('command').$type<ChatCommandName>().notNull(),
    /** Raw arguments after the command token (e.g. the `!report` target + body). */
    args: text('args').notNull().default(''),
    /** Whether AUTO-4 sent an in-game response for this invocation. */
    responded: boolean('responded').notNull().default(false),
    responseSource: text('response_source').$type<ChatCommandResponseSource>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('chat_command_invocations_server_created_idx').on(table.serverId, table.createdAt),
    check('chat_command_invocations_command_check', sql`command IN ('stats','rules','report')`),
    // Retention prune by age, across servers (worker-event-partition, migration 0151).
    index('chat_command_invocations_created_at_idx').on(table.createdAt),
    check(
      'chat_command_invocations_response_source_chk',
      sql`${table.responseSource} IS NULL OR ${table.responseSource} IN (${sql.raw(CHAT_COMMAND_RESPONSE_SOURCES.map((source) => `'${source}'`).join(','))})`,
    ),
  ],
);

export type ChatCommandInvocationRow = typeof chatCommandInvocations.$inferSelect;
export type NewChatCommandInvocation = typeof chatCommandInvocations.$inferInsert;
