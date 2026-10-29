import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { servers } from './servers.js';

/**
 * Where worker-log-ingest resumes the container log of a panel-hosted server after a restart or a
 * redial: the Docker timestamp of the last line it processed, passed to the bridge as `since`.
 * `last_line_at` stays text so Docker's nanosecond RFC 3339 value round-trips exactly.
 */
export const containerLogCursors = pgTable('container_log_cursors', {
  serverId: uuid('server_id')
    .primaryKey()
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  lastLineAt: text('last_line_at').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export type ContainerLogCursorRow = typeof containerLogCursors.$inferSelect;
