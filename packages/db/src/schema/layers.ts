import { boolean, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Squad's built-in rotation gamemodes. Kept as a plain string column (not a DB enum) so a
 * depot-sync job can ingest gamemodes Squad adds in future updates without a migration.
 */
export const LAYER_GAMEMODES = [
  'RAAS',
  'AAS',
  'Invasion',
  'TerritoryControl',
  'Skirmish',
  'Destruction',
  'Insurgency',
  'Seed',
] as const;
export type LayerGamemode = (typeof LAYER_GAMEMODES)[number];

/** One side's faction/unit loadout for a layer, when extractable from the layer table. */
export interface LayerTeamInfo {
  faction: string;
  unit?: string;
  tickets?: number;
}

/** Both sides' faction/unit loadout for a layer. Empty object when not (yet) extracted. */
export interface LayerTeams {
  team1?: LayerTeamInfo;
  team2?: LayerTeamInfo;
}

/**
 * layers: catalog of RCON-addressable Squad layers used by the current/next-map widget and
 * the manual «set next map» / «change map» actions.
 */
export const layers = pgTable('layers', {
  id: uuid('id').primaryKey().notNull(),
  /** Display name for humans, e.g. `Kohat Toi RAAS v2`. Never sent to the game: use `layerId`. */
  name: text('name').notNull().unique(),
  /**
   * The Squad layer id the game prints and accepts in `AdminChangeLayer` / `AdminSetNextLayer`
   * and `LayerRotation.cfg`, e.g. `Kohat_RAAS_v2`. `null` only on legacy catalog rows that name
   * no layer of the game (they are `deprecated` and cannot be picked).
   */
  layerId: text('layer_id').unique(),
  map: text('map').notNull(),
  gamemode: text('gamemode').notNull(),
  version: text('version').notNull(),
  isSeed: boolean('is_seed').notNull().default(false),
  teams: jsonb('teams').notNull().default({}).$type<LayerTeams>(),
  depotVersion: text('depot_version'),
  deprecated: boolean('deprecated').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export type LayerRow = typeof layers.$inferSelect;
export type NewLayer = typeof layers.$inferInsert;
