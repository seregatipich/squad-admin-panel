import { type DatabaseClient, serverSettings, servers } from '@squad/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { TailWanted } from './manager.js';

/**
 * Panel-hosted servers whose container log should be tailed through the bridge.
 *
 * A server is wanted only while it is live (`running`/`starting`) and not
 * soft-deleted. The `deleted_at` condition matters on its own: deleting a
 * server removes its container but historically left `status` untouched, and a
 * tail against a container that no longer exists ends at once and is redialled
 * on every reconcile.
 *
 * @param db - Database client.
 * @returns One container-sourced tail target per live, non-deleted container server.
 */
export async function listContainerTailTargets(db: DatabaseClient): Promise<TailWanted[]> {
  const rows = await db
    .select({ id: servers.id, beaconPort: serverSettings.beaconPort })
    .from(servers)
    .innerJoin(serverSettings, eq(servers.id, serverSettings.serverId))
    .where(
      and(
        eq(servers.runtime, 'container'),
        isNull(servers.deletedAt),
        inArray(servers.status, ['running', 'starting']),
      ),
    );
  return rows.map((r) => ({
    serverId: r.id,
    beaconPort: r.beaconPort,
    source: { kind: 'container' },
  }));
}
