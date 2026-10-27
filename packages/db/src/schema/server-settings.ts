import { sql } from 'drizzle-orm';
import { boolean, check, inet, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { servers } from './servers.js';

export const serverSettings = pgTable(
  'server_settings',
  {
    serverId: uuid('server_id')
      .primaryKey()
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    installPath: text('install_path').notNull(),
    gamePort: integer('game_port').notNull(),
    queryPort: integer('query_port').notNull(),
    beaconPort: integer('beacon_port').notNull(),
    rconPort: integer('rcon_port').notNull(),
    /**
     * The `from` source the server's RCON TCP rule was opened for in ufw (#282); null when the rule
     * was opened before this column existed or no restricted rule was opened. Delete and an RCON
     * port change remove the rule under this source instead of recomputing it.
     */
    rconFirewallSource: text('rcon_firewall_source'),
    maxPlayers: integer('max_players').notNull().default(100),
    tickrate: integer('tickrate').notNull().default(50),
    multihome: inet('multihome'),
    extraArgs: text('extra_args').notNull().default(''),
    launchArgsOverride: text('launch_args_override'),
    cpuAffinity: text('cpu_affinity'),
    cpuWeight: integer('cpu_weight'),
    niceness: integer('niceness'),
    /**
     * Soft memory limit in MiB (`docker run --memory-reservation`); null = none. Applied on the
     * next container (re)creation.
     */
    memoryHighMb: integer('memory_high_mb'),
    /**
     * Hard memory limit in MiB (`docker run --memory`); null = unlimited. Applied on the next
     * container (re)creation.
     */
    memoryMaxMb: integer('memory_max_mb'),
    /**
     * Cap on the container's processes and threads (`docker run --pids-limit`); null = unlimited.
     * Applied on the next container (re)creation.
     */
    pidsLimit: integer('pids_limit'),
    ioWeight: integer('io_weight'),
    /** Player count at which the server is considered "live" (out of seeding). See SEED-1. */
    seedLiveAt: integer('seed_live_at').notNull().default(60),
    /** Hysteresis band (players) around seedLiveAt to avoid flapping at the boundary. See SEED-1. */
    seedHysteresis: integer('seed_hysteresis').notNull().default(5),
    /**
     * Whether AUTO-4 in-game chat commands (`!stats`/`!rules`/`!report`) are answered for this
     * server.
     */
    chatCommandsEnabled: boolean('chat_commands_enabled').notNull().default(true),
    /** Text returned in-game for the `!rules` command; null = not configured. See AUTO-4. */
    rulesText: text('rules_text'),
    /**
     * When true, a rotated `SquadGame*.log` about to be deleted by the LOG-1 10-day retention sweep
     * is first copied into the restic backup staging tree so the next snapshot archives it under
     * the existing 7d/4w/6m retention.
     */
    archiveLogsToBackup: boolean('archive_logs_to_backup').notNull().default(false),
  },
  (table) => ({
    gamePortChk: check('server_settings_game_port_chk', sql`${table.gamePort} BETWEEN 1 AND 65535`),
    queryPortChk: check(
      'server_settings_query_port_chk',
      sql`${table.queryPort} BETWEEN 1 AND 65535`,
    ),
    beaconPortChk: check(
      'server_settings_beacon_port_chk',
      sql`${table.beaconPort} BETWEEN 1 AND 65535`,
    ),
    rconPortChk: check('server_settings_rcon_port_chk', sql`${table.rconPort} BETWEEN 1 AND 65535`),
  }),
);

export type ServerSettingsRow = typeof serverSettings.$inferSelect;
export type NewServerSettings = typeof serverSettings.$inferInsert;
