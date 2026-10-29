import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { matches } from './matches.js';
import { players } from './players.js';
import { servers } from './servers.js';

export const COMBAT_EVENT_TYPES = [
  'death',
  'damage',
  'wound',
  'revive',
  'vehicle_destroyed',
] as const;
export type CombatEventType = (typeof COMBAT_EVENT_TYPES)[number];

export const combatEvents = pgTable(
  'combat_events',
  {
    id: bigint('id', { mode: 'bigint' }).notNull().generatedAlwaysAsIdentity(),
    eventType: text('event_type').notNull(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    /**
     * @deprecated Never written: matches are keyed by uuid, so this bigint
     * column can hold no match (issue #50). Use `matchUuid`; the column is
     * dropped once no deployed release reads it.
     */
    matchId: bigint('match_id', { mode: 'bigint' }),
    /** The match the event happened in (migration 0131); NULL for older rows. */
    matchUuid: uuid('match_uuid').references(() => matches.id, { onDelete: 'set null' }),
    attackerPlayerId: uuid('attacker_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    victimPlayerId: uuid('victim_player_id').references(() => players.id, {
      onDelete: 'cascade',
    }),
    victimVehicle: text('victim_vehicle'),
    attackerVehicle: text('attacker_vehicle'),
    weapon: text('weapon'),
    damage: numeric('damage'),
    attackerKit: text('attacker_kit'),
    victimKit: text('victim_kit'),
    isTeamkill: boolean('is_teamkill').notNull().default(false),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.occurredAt] }),
    index('combat_events_server_occurred_idx').on(table.serverId, table.occurredAt.desc()),
    index('combat_events_attacker_occurred_idx').on(
      table.attackerPlayerId,
      table.occurredAt.desc(),
    ),
    index('combat_events_victim_occurred_idx').on(table.victimPlayerId, table.occurredAt.desc()),
    index('combat_events_teamkill_victim_idx')
      .on(table.victimPlayerId, table.occurredAt.desc())
      .where(sql`is_teamkill`),
    index('combat_events_teamkill_attacker_idx')
      .on(table.attackerPlayerId, table.occurredAt.desc())
      .where(sql`is_teamkill`),
    index('combat_events_match_uuid_occurred_idx')
      .on(table.matchUuid, table.occurredAt.desc())
      .where(sql`match_uuid IS NOT NULL`),
    // Unfiltered log, newest first (`ORDER BY occurred_at DESC, id DESC`, migration 0147).
    index('combat_events_occurred_at_id_idx').on(
      table.occurredAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    // `sort=damage` over events that carry a damage value (migration 0147).
    index('combat_events_damage_idx')
      .on(table.damage.desc().nullsFirst(), table.id.desc().nullsFirst())
      .where(sql`damage IS NOT NULL`),
    // The same ordering within one server (`serverId` filter, migration 0149).
    index('combat_events_server_damage_idx')
      .on(table.serverId, table.damage.desc().nullsFirst(), table.id.desc().nullsFirst())
      .where(sql`damage IS NOT NULL`),
    // Substring search on the weapon filter (`ILIKE '%x%'`, migration 0147).
    index('combat_events_weapon_trgm_idx').using('gin', sql`${table.weapon} gin_trgm_ops`),
    index('combat_events_occurred_at_brin_idx')
      .using('brin', table.occurredAt)
      .with({ pages_per_range: 32 }),
    check(
      'combat_events_event_type_chk',
      sql`event_type IN ('death','damage','wound','revive','vehicle_destroyed')`,
    ),
  ],
);

export type CombatEventRow = typeof combatEvents.$inferSelect;
export type NewCombatEvent = typeof combatEvents.$inferInsert;
