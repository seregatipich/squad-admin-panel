import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';

/** The two lists the panel serves to game servers, see `routes/remote-lists.ts`. */
export const REMOTE_LIST_KINDS = ['admins', 'bans'] as const;
export type RemoteListKind = (typeof REMOTE_LIST_KINDS)[number];

/**
 * Read credentials for the remote lists a Squad server pulls from the panel
 * (`RemoteAdminListHosts.cfg` / `RemoteBanListHosts.cfg`). The raw token is the
 * `?token=` of the list URL, shown once at creation; only its sha-256 is stored.
 * A token opens exactly one `kind`, so leaking an admin-list URL does not expose
 * the ban list. Revoking sets `revoked_at`; the row stays for the audit trail.
 */
export const remoteListTokens = pgTable(
  'remote_list_tokens',
  {
    id: uuid('id').primaryKey().notNull(),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdByPlayerId: uuid('created_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    check('remote_list_tokens_kind_check', sql`${table.kind} IN ('admins', 'bans')`),
    uniqueIndex('remote_list_tokens_token_hash_key').on(table.tokenHash),
    index('remote_list_tokens_created_at_idx').on(table.createdAt),
  ],
);

export type RemoteListTokenRow = typeof remoteListTokens.$inferSelect;
export type NewRemoteListToken = typeof remoteListTokens.$inferInsert;
