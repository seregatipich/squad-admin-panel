import { lookup } from 'node:dns/promises';
import net from 'node:net';
import type { DatabaseClient } from '@squad/db';
import { serverCredentials, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';

/**
 * Whether a remote-list fetch really came from the game server a token is bound to.
 *
 * A list URL is a bearer credential that ends up in the game's config and logs, so anyone who
 * holds it (or opens it in a browser) can fetch it. A fetch is therefore recorded as the
 * server's own pull (`remote_list_tokens.last_fetched_at` of a bound token, the evidence behind
 * `resolveBanEnforcement` and `shouldSkipAdminsCfgWrite`) only when the client address is the
 * server's:
 *
 * - `external` server: the host the panel reaches it at (`server_credentials.rcon_host`, an IP
 *   literal or a name that is resolved now). The game is expected to fetch from the address it
 *   is hosted at; a host that fetches from another address is never counted as pulling, which is
 *   the safe direction (the panel keeps writing `Bans.cfg` / `Admins.cfg`).
 * - `container` server: it runs on the panel's own host, so the fetch must come from a loopback
 *   or private address (the compose network or the docker bridge). A game container that reaches
 *   the panel through the host's public address is not recognised, again the safe direction.
 *
 * The client address is `req.ip`, which honours `X-Forwarded-For` only from the peers listed in
 * `TRUST_PROXY` (see `trust-proxy.ts`).
 */

/** Longest wait for a hostname to resolve before the fetch is not counted as the server's. */
const HOST_LOOKUP_TIMEOUT_MS = 2_000;

const LOCAL_ADDRESSES = new net.BlockList();
for (const [network, prefix] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['169.254.0.0', 16],
] as const) {
  LOCAL_ADDRESSES.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const) {
  LOCAL_ADDRESSES.addSubnet(network, prefix, 'ipv6');
}

/** Strips the `::ffff:` prefix of an IPv4-mapped IPv6 address, so both spellings compare equal. */
export function normalizeIp(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address.trim());
  return (mapped?.[1] ?? address.trim()).toLowerCase();
}

/** Whether `address` is loopback, link-local or in a private range. */
export function isLocalAddress(address: string): boolean {
  const ip = normalizeIp(address);
  const family = net.isIP(ip);
  if (family === 0) return false;
  return LOCAL_ADDRESSES.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

async function resolveHost(host: string): Promise<string[]> {
  if (net.isIP(host) !== 0) return [normalizeIp(host)];
  const timeout = new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new Error('lookup timeout')), HOST_LOOKUP_TIMEOUT_MS).unref();
  });
  try {
    const found = await Promise.race([lookup(host, { all: true }), timeout]);
    return found.map((entry) => normalizeIp(entry.address));
  } catch {
    return [];
  }
}

/**
 * Decides whether a fetch of a list token bound to `serverId` came from that server.
 *
 * @param db - Database client.
 * @param serverId - The server the token is bound to.
 * @param clientIp - The address of the fetching client (`req.ip`).
 * @returns `true` only when the address is the server's (see the module notes); `false` for any
 *   other client, an unknown server, or an external server with no resolvable host.
 */
export async function isFetchFromServer(
  db: Pick<DatabaseClient, 'select'>,
  serverId: string,
  clientIp: string,
): Promise<boolean> {
  const [server] = await db
    .select({ runtime: servers.runtime, rconHost: serverCredentials.rconHost })
    .from(servers)
    .leftJoin(serverCredentials, eq(serverCredentials.serverId, servers.id))
    .where(eq(servers.id, serverId))
    .limit(1);
  if (!server) return false;
  if (server.runtime !== 'external') return isLocalAddress(clientIp);
  const host = server.rconHost?.trim();
  if (!host) return false;
  return (await resolveHost(host)).includes(normalizeIp(clientIp));
}
