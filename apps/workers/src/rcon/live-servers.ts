import { type DatabaseClient, serverCredentials, serverSettings, servers } from '@squad/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';

/**
 * Servers the RCON supervisor should hold a session to, with the credentials
 * and settings it needs.
 *
 * A server qualifies only while it is live (`running`/`starting`) and not
 * soft-deleted. The `deleted_at` condition matters on its own: deleting a
 * server removes its container but historically left `status` untouched, and a
 * session to a server that no longer exists reconnects forever.
 *
 * @param db - Database client.
 * @returns One row per live, non-deleted server that has credentials and settings.
 */
export async function listLiveRconServers(db: DatabaseClient) {
  return db
    .select({
      serverId: servers.id,
      runtime: servers.runtime,
      host: serverCredentials.rconHost,
      port: serverCredentials.rconPort,
      queryPort: serverSettings.queryPort,
      tickrate: serverSettings.tickrate,
      seedLiveAt: serverSettings.seedLiveAt,
      seedHysteresis: serverSettings.seedHysteresis,
      blob: serverCredentials.rconPasswordEncrypted,
    })
    .from(servers)
    .innerJoin(serverCredentials, eq(servers.id, serverCredentials.serverId))
    .innerJoin(serverSettings, eq(servers.id, serverSettings.serverId))
    .where(and(isNull(servers.deletedAt), inArray(servers.status, ['running', 'starting'])));
}
