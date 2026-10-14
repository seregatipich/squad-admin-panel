import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { bytea } from './_types.js';
import { servers } from './servers.js';

/**
 * Where worker-log-ingest reads `SquadGame.log` for a server the panel does not host
 * (`servers.runtime='external'`).
 */
export const serverLogSources = pgTable(
  'server_log_sources',
  {
    serverId: uuid('server_id')
      .primaryKey()
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('ssh'),
    sshHost: text('ssh_host').notNull(),
    sshPort: integer('ssh_port').notNull().default(22),
    sshUser: text('ssh_user').notNull(),
    sshPrivateKeyEncrypted: bytea('ssh_private_key_encrypted').notNull(),
    sshPublicKey: text('ssh_public_key').notNull(),
    hostKeyFingerprint: text('host_key_fingerprint'),
    logPath: text('log_path').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    keyVersion: integer('key_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [check('server_log_sources_kind_chk', sql`${table.kind} IN ('ssh')`)],
);

export type ServerLogSourceRow = typeof serverLogSources.$inferSelect;
export type NewServerLogSource = typeof serverLogSources.$inferInsert;
