import {
  type DatabaseClient,
  enqueueAdminsCfgSyncForAllServers,
  enqueueAdminsCfgSyncForServer,
} from '@squad/db';

export const ADMINS_CFG_SYNC_STREAM_PREFIX = 'events:admins-cfg-sync:';
export const ADMINS_CFG_SYNC_GROUP = 'config-sync';

// A db handle that is either the top-level client or a transaction. Drizzle's
// transaction value is not structurally a DatabaseClient (no `$client`) but has
// the same select/insert surface, so the enqueue helper can run inside the same
// transaction as the DB mutation.
export type AdminsCfgSyncDb = Pick<DatabaseClient, 'select' | 'insert'>;

export interface AdminsCfgSyncEvent {
  reason: string;
  actor_player_id: string | null;
  enqueued_at: string;
  request_id?: string;
}

/**
 * Enqueue a sync task for every active server via the durable transactional
 * outbox.
 *
 * Called inside the same transaction as the domain mutation, this inserts one
 * pending `admins_cfg_sync_outbox` row per active server. The insert commits or
 * rolls back atomically with the mutation, so a committed mutation can never
 * lack a sync task (a Redis-only queue cannot promise that). Lifecycle callers
 * pass the non-empty server-id snapshot they just validated; other callers keep
 * the active-server lookup here.
 *
 * Redis is deliberately absent: only the relay publishes committed rows, so a
 * rollback never leaks an external stream entry.
 */
export async function publishAdminsCfgSyncForAllServers(
  db: AdminsCfgSyncDb,
  event: AdminsCfgSyncEvent,
  serverIds?: readonly string[],
  correlationId?: string,
): Promise<{ enqueued: number }> {
  return enqueueAdminsCfgSyncForAllServers(db, event, serverIds, correlationId);
}

/**
 * Enqueue a sync task for a single server (used by the install flow and the
 * /admins-cfg/sync force endpoint).
 */
export async function publishAdminsCfgSyncForServer(
  db: Pick<DatabaseClient, 'insert'>,
  serverId: string,
  event: AdminsCfgSyncEvent,
): Promise<void> {
  await enqueueAdminsCfgSyncForServer(db, serverId, event);
}
