import type { DatabaseClient } from '@squad/db';
import { serverSettings, servers } from '@squad/db/schema';
import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm';

/** The ports of one server, keyed like the API fields and the `server_settings` columns. */
export interface ServerPorts {
  game_port?: number;
  query_port?: number;
  beacon_port?: number;
  rcon_port?: number;
}

/**
 * Every host port a server binds for `ports`. Squad also opens the port after its game port and
 * after its query port (`7787` and `7788`, `27165` and `27166`), so a game or query port claims two.
 */
function claimedPorts(ports: ServerPorts): number[] {
  const claimed: number[] = [];
  if (ports.game_port !== undefined) claimed.push(ports.game_port, ports.game_port + 1);
  if (ports.query_port !== undefined) claimed.push(ports.query_port, ports.query_port + 1);
  if (ports.beacon_port !== undefined) claimed.push(ports.beacon_port);
  if (ports.rcon_port !== undefined) claimed.push(ports.rcon_port);
  return claimed;
}

/**
 * Cross-server port collision check shared by server create, settings update and archive restore.
 *
 * Only active (not soft-deleted) `container` servers count: an archived
 * server holds no ports, and an external server lives on another host, so its
 * ports never collide with a container bound on this one.
 *
 * The comparison covers the ports Squad opens implicitly (game port + 1, query port + 1) on both
 * sides: the requested ports against the other servers' stored ports, and the other servers'
 * implicit ports against the requested ones. The containers share the host network, so two
 * servers whose game ports are adjacent would fight over the second port.
 *
 * @param db - database handle.
 * @param ports - ports the caller is about to bind; any of them (or the implicit port after a game
 *   or query port) matching a port another server binds is a conflict.
 * @param excludeServerId - the server being edited, whose own ports never
 *   conflict with themselves.
 * @returns whether another active container server already uses one of `ports`.
 */
export async function hasContainerPortConflict(
  db: Pick<DatabaseClient, 'select'>,
  ports: ServerPorts,
  excludeServerId?: string,
): Promise<boolean> {
  const claimed = claimedPorts(ports);
  if (claimed.length === 0) return false;
  const rows = await db
    .select({ serverId: serverSettings.serverId })
    .from(serverSettings)
    .innerJoin(servers, eq(serverSettings.serverId, servers.id))
    .where(
      and(
        excludeServerId ? ne(serverSettings.serverId, excludeServerId) : undefined,
        isNull(servers.deletedAt),
        eq(servers.runtime, 'container'),
        or(
          // A stored game or query port N also binds N + 1.
          inArray(serverSettings.gamePort, [...claimed, ...claimed.map((port) => port - 1)]),
          inArray(serverSettings.queryPort, [...claimed, ...claimed.map((port) => port - 1)]),
          inArray(serverSettings.beaconPort, claimed),
          inArray(serverSettings.rconPort, claimed),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
