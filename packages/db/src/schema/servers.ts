import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { configVersions } from './config-versions.js';
import { players } from './players.js';

export const servers = pgTable(
  'servers',
  {
    id: uuid('id').primaryKey().notNull(),
    displayName: text('display_name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    status: text('status').notNull().default('pending'),
    /**
     * `container` — hosted by the panel (bridge-managed Docker container on this host); `external`
     * — hosted elsewhere, reached only over RCON/A2S via `server_credentials.rcon_host`.
     */
    runtime: text('runtime').notNull().default('container'),
    containerId: text('container_id'),
    tags: text('tags').array().notNull().default([]),
    timezone: text('timezone').notNull().default('UTC'),
    isCanary: boolean('is_canary').notNull().default(false),
    /**
     * Discord channel whose name `apps/workers/src/discord` rewrites into this server's live status.
     * `null` — not configured, and the status-channel tick skips the server entirely.
     */
    statusChannelId: text('status_channel_id'),
    /**
     * Opt-in (default off): the server pulls the panel's admin list (`RemoteAdminListHosts.cfg`),
     * so config-sync stops writing the managed `Admins.cfg` segment while a token bound to this
     * server has been fetched recently. See docs/operations/remote-lists.md.
     */
    adminsViaRemoteList: boolean('admins_via_remote_list').notNull().default(false),
    /**
     * Opt-in (default off): the server pulls the panel's ban list (`RemoteBanListHosts.cfg`), so a
     * panel ban kicks and publishes instead of sending `AdminBan` (which writes `Bans.cfg`) while a
     * token bound to this server has been fetched recently. A match start whose fetch fails lifts
     * every ban that lives only in the list (issue #196, S6). See docs/operations/remote-lists.md.
     */
    bansViaRemoteList: boolean('bans_via_remote_list').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
    deletingAt: timestamp('deleting_at', { withTimezone: true, mode: 'date' }),
    deletedByPlayerId: uuid('deleted_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    deletionBackupMarkerId: uuid('deletion_backup_marker_id').references(
      (): AnyPgColumn => configVersions.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('servers_slug_active_key').on(table.slug).where(sql`deleted_at IS NULL`),
    index('servers_status_idx').on(table.status),
    index('servers_deleted_at_idx').on(table.deletedAt),
    check(
      'servers_status_check',
      sql`status IN ('pending','installing','ready','starting','running','stopping','stopped','failed')`,
    ),
    check(
      'servers_deleted_not_live_chk',
      sql`deleted_at IS NULL OR status NOT IN ('starting','running','stopping','installing')`,
    ),
    check('servers_runtime_enum', sql`runtime IN ('container','external')`),
  ],
);

export type ServerRow = typeof servers.$inferSelect;
export type NewServer = typeof servers.$inferInsert;
