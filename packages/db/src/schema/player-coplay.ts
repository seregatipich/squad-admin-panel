import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  uuid,
} from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { servers } from './servers.js';

/**
 * Co-play graph: per (pair, server, UTC day) rollup of how long two players were connected to the
 * same server at the same time.
 */
export const playerCoplay = pgTable(
  'player_coplay',
  {
    playerAId: uuid('player_a_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    playerBId: uuid('player_b_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    windowStart: date('window_start', { mode: 'string' }).notNull(),
    overlapSeconds: bigint('overlap_seconds', { mode: 'number' }).notNull().default(0),
    sharedSessionCount: integer('shared_session_count').notNull().default(0),
  },
  (table) => [
    primaryKey({
      columns: [table.playerAId, table.playerBId, table.serverId, table.windowStart],
    }),
    index('player_coplay_player_a_idx').on(table.playerAId, table.windowStart),
    index('player_coplay_player_b_idx').on(table.playerBId, table.windowStart),
    // The hourly rebuild deletes a window by day and the retention prune deletes everything older
    // than the read window; neither fits a pair-first key (0148).
    index('player_coplay_window_start_idx').on(table.windowStart),
    check('player_coplay_order_chk', sql`player_a_id < player_b_id`),
    check('player_coplay_nonneg_chk', sql`overlap_seconds >= 0 AND shared_session_count >= 0`),
  ],
);

export type PlayerCoplayRow = typeof playerCoplay.$inferSelect;
export type NewPlayerCoplay = typeof playerCoplay.$inferInsert;
