import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { players } from './players.js';

/** Per-player, per-vehicle "stats FROM the vehicle" aggregate. */
export const playerVehicleStats = pgTable(
  'player_vehicle_stats',
  {
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    vehicleAssetId: text('vehicle_asset_id').notNull(),
    kills: integer('kills').notNull().default(0),
    damage: numeric('damage'),
  },
  (table) => [
    primaryKey({ columns: [table.playerId, table.vehicleAssetId] }),
    index('player_vehicle_stats_kills_idx').on(table.playerId, table.kills.desc()),
    check('player_vehicle_stats_counts_chk', sql`kills >= 0`),
  ],
);

export type PlayerVehicleStatRow = typeof playerVehicleStats.$inferSelect;
export type NewPlayerVehicleStat = typeof playerVehicleStats.$inferInsert;
