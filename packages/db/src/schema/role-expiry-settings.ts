import { sql } from 'drizzle-orm';
import { boolean, check, jsonb, pgTable, smallint, timestamp, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';

/** Reminder windows (days before expiry) used while the singleton row is missing. */
export const ROLE_EXPIRY_DEFAULT_WINDOWS_DAYS: readonly number[] = [7, 3, 1];

/**
 * Singleton settings row for timed-role expiry reminders (issue #252): `windowsDays` lists the
 * days before `players.role_expires_at` at which `worker-role-expirer` sends a reminder, and
 * `warnInGame` lets `worker-log-ingest` warn the holder in game when they join. Edited through
 * `GET/PUT /api/v1/settings/role-expiry`. Migration 0163 seeded it from the two reminder
 * settings of the retired settings singleton it replaces.
 */
export const roleExpirySettings = pgTable(
  'role_expiry_settings',
  {
    id: smallint('id').primaryKey().default(1),
    windowsDays: jsonb('windows_days').$type<number[]>().notNull().default([7, 3, 1]),
    warnInGame: boolean('warn_in_game').notNull().default(true),
    updatedByPlayerId: uuid('updated_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [check('role_expiry_settings_singleton', sql`${table.id} = 1`)],
);

export type RoleExpirySettingsRow = typeof roleExpirySettings.$inferSelect;
export type NewRoleExpirySettings = typeof roleExpirySettings.$inferInsert;
