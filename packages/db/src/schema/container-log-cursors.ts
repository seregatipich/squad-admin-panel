import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { servers } from './servers.js';

/**
 * Where worker-log-ingest resumes the container log of a panel-hosted server after a restart or a
 * redial: the Docker timestamp of the last line it processed. A dial asks the bridge for `since` ten
 * minutes before it, so the parser rebuilds its context from the lines before the cursor.
 * `last_line_at` stays text so Docker's nanosecond RFC 3339 value round-trips exactly; it is stored
 * padded to 9 fraction digits so text order is time order. `container_id` is the
 * container's Docker id when the cursor was written (`''` when the bridge did not report one): a
 * different non-empty id means the container was recreated, and its log is not the one the cursor
 * describes. The id survives `docker restart`, which keeps the log.
 */
export const containerLogCursors = pgTable('container_log_cursors', {
  serverId: uuid('server_id')
    .primaryKey()
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  lastLineAt: text('last_line_at').notNull(),
  containerId: text('container_id').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export type ContainerLogCursorRow = typeof containerLogCursors.$inferSelect;
