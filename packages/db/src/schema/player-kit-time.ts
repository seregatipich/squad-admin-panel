import { sql } from 'drizzle-orm';
import { bigint, check, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { servers } from './servers.js';

/** Per-player, per-kit, per-server accrued playtime. */
export const playerKitTime = pgTable(
  'player_kit_time',
  {
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    kit: text('kit').notNull(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    seconds: bigint('seconds', { mode: 'number' }).notNull().default(0),
    lastPlayedAt: timestamp('last_played_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    primaryKey({ columns: [table.playerId, table.kit, table.serverId] }),
    check('player_kit_time_seconds_chk', sql`seconds >= 0`),
  ],
);

export type PlayerKitTimeRow = typeof playerKitTime.$inferSelect;
export type NewPlayerKitTime = typeof playerKitTime.$inferInsert;
