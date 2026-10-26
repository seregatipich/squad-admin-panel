import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { servers } from './servers.js';

export const matches = pgTable(
  'matches',
  {
    id: uuid('id').primaryKey().notNull().default(sql`gen_random_uuid()`),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    layer: text('layer'),
    map: text('map'),
    gameMode: text('game_mode'),
    team1Faction: text('team1_faction'),
    team2Faction: text('team2_faction'),
    team1Tickets: integer('team1_tickets'),
    team2Tickets: integer('team2_tickets'),
    winner: text('winner'),
    isSeed: boolean('is_seed').notNull().default(false),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true, mode: 'date' }),
    durationSeconds: integer('duration_seconds'),
    endReason: text('end_reason'),
  },
  (table) => [
    uniqueIndex('matches_server_started_key').on(table.serverId, table.startedAt),
    index('matches_started_idx').on(table.startedAt.desc()),
    index('matches_layer_idx').on(table.layer),
    // The matches list layer filter is an ILIKE '%q%' (migration 0148).
    index('matches_layer_trgm_idx').using('gin', sql`${table.layer} gin_trgm_ops`),
    index('matches_open_idx')
      .on(table.serverId, table.startedAt.desc())
      .where(sql`ended_at IS NULL`),
    // At most one live round per server (#186): a round whose end was lost can no longer stay open
    // next to its successor.
    uniqueIndex('matches_one_open_per_server_key')
      .on(table.serverId)
      .where(sql`ended_at IS NULL`),
    check('matches_winner_enum', sql`winner IN ('team1','team2','draw')`),
    check(
      'matches_end_reason_enum',
      sql`end_reason IN ('ended','server_crashed','server_restarted','log_lost')`,
    ),
  ],
);

export type MatchRow = typeof matches.$inferSelect;
export type NewMatch = typeof matches.$inferInsert;
