import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { servers } from './servers.js';

/**
 * Where worker-log-ingest resumes the container log of a panel-hosted server after a restart or a
 * redial: the Docker timestamp of the last line it processed, passed to the bridge as `since`.
 * `last_line_at` stays text so Docker's nanosecond RFC 3339 value round-trips exactly; it is stored
 * padded to 9 fraction digits so text order is time order. `container_started_at` is the
 * container's `State.StartedAt` when the cursor was written: a different value means a new run of
 * the container, whose log the cursor no longer describes.
 */
export const containerLogCursors = pgTable('container_log_cursors', {
  serverId: uuid('server_id')
    .primaryKey()
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  lastLineAt: text('last_line_at').notNull(),
  containerStartedAt: text('container_started_at').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export type ContainerLogCursorRow = typeof containerLogCursors.$inferSelect;
