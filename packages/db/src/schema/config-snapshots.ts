import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';
import { servers } from './servers.js';

/**
 * Push credentials of external servers (`runtime='external'`) for the config
 * snapshot ingest `PUT /api/v1/public/config-snapshots` (issue #212). A game
 * host sends copies of its config files with `Authorization: Bearer <token>`;
 * the panel never connects to the host. The raw token is shown once at
 * creation and only its sha-256 is stored. A token writes history for exactly
 * one server. Revoking sets `revoked_at`; the row stays for the audit trail.
 */
export const configSnapshotTokens = pgTable(
  'config_snapshot_tokens',
  {
    id: uuid('id').primaryKey().notNull(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    createdByPlayerId: uuid('created_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('config_snapshot_tokens_token_hash_key').on(table.tokenHash),
    index('config_snapshot_tokens_server_id_idx').on(table.serverId),
  ],
);

/**
 * The latest config snapshot push of one external server: when it arrived and
 * which allowlisted files it carried. The file contents themselves live in
 * `config_versions`; this row tells a file the host no longer has (absent from
 * `files`) apart from one it still has, and how old the copy is. One row per
 * server, replaced by every accepted push.
 */
export const configSnapshotState = pgTable('config_snapshot_state', {
  serverId: uuid('server_id')
    .primaryKey()
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  receivedAt: timestamp('received_at', { withTimezone: true, mode: 'date' }).notNull(),
  files: text('files').array().notNull(),
});

export type ConfigSnapshotTokenRow = typeof configSnapshotTokens.$inferSelect;
export type ConfigSnapshotStateRow = typeof configSnapshotState.$inferSelect;
