import { and, count, eq, isNull, max } from 'drizzle-orm';
import type { DatabaseClient } from './client.js';
import { type RemoteListKind, remoteListTokens } from './schema/remote-list-tokens.js';
import { servers } from './schema/servers.js';

type ReadDb = Pick<DatabaseClient, 'select'>;

/**
 * How recently a bound admin-list token must have been fetched for the server to count as pulling
 * the list: two of the game's roughly 5-minute admin-list fetches.
 */
export const ADMIN_LIST_PULL_WINDOW_MS = 10 * 60_000;

/**
 * How recently a bound ban-list token must have been fetched for the server to count as pulling
 * the list. The game fetches the ban lists at each match start (30-55 minutes apart on the
 * production server, issue #196), so the window is a few matches wide. A server that stays in one
 * match longer falls back to the file-writing path, which is the safe direction.
 */
export const BAN_LIST_PULL_WINDOW_MS = 3 * 3_600_000;

const PULL_WINDOW_MS: Record<RemoteListKind, number> = {
  admins: ADMIN_LIST_PULL_WINDOW_MS,
  bans: BAN_LIST_PULL_WINDOW_MS,
};

/** How a panel ban reaches the game of one server. */
export type BanEnforcement = 'remote_list' | 'bans_cfg';

/** What the tokens bound to one server say about whether it pulls a list. */
export interface RemoteListPullState {
  /** Active (not revoked) tokens of this kind bound to the server. */
  tokenCount: number;
  /** The newest fetch across those tokens, `null` when none was ever fetched. */
  lastFetchedAt: Date | null;
  /** A bound token was fetched within the pull window of the kind. */
  pulling: boolean;
}

/**
 * Reads whether a server pulls the panel's list of one kind. Only tokens bound to the server
 * count: an unbound token cannot say which server fetched it. A bound token's `last_fetched_at` is
 * written only for a fetch from the server's own address, so a holder of the URL cannot fake it.
 *
 * @param db - Database client or transaction.
 * @param serverId - The server.
 * @param kind - Which list.
 * @param now - Reference time.
 */
export async function loadRemoteListPullState(
  db: ReadDb,
  serverId: string,
  kind: RemoteListKind,
  now: Date,
): Promise<RemoteListPullState> {
  const [row] = await db
    .select({ tokenCount: count(), lastFetchedAt: max(remoteListTokens.lastFetchedAt) })
    .from(remoteListTokens)
    .where(
      and(
        eq(remoteListTokens.serverId, serverId),
        eq(remoteListTokens.kind, kind),
        isNull(remoteListTokens.revokedAt),
      ),
    );
  const lastFetchedAt = row?.lastFetchedAt ?? null;
  return {
    tokenCount: row?.tokenCount ?? 0,
    lastFetchedAt,
    pulling:
      lastFetchedAt !== null && now.getTime() - lastFetchedAt.getTime() <= PULL_WINDOW_MS[kind],
  };
}

/**
 * Whether a ban on this server is delivered through the panel's published list instead of
 * `AdminBan`. True only when the operator switched the server on (`bans_via_remote_list`, default
 * off) and the server was seen pulling the list. Otherwise the ban keeps using `AdminBan` and
 * `Bans.cfg`: a server that does not pull would otherwise only kick.
 */
export async function resolveBanEnforcement(
  db: ReadDb,
  serverId: string,
  now: Date,
): Promise<BanEnforcement> {
  const [server] = await db
    .select({ enabled: servers.bansViaRemoteList })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1);
  if (!server?.enabled) return 'bans_cfg';
  const state = await loadRemoteListPullState(db, serverId, 'bans', now);
  return state.pulling ? 'remote_list' : 'bans_cfg';
}

/**
 * Whether config-sync must leave the `Admins.cfg` managed segment alone: the operator switched the
 * server on (`admins_via_remote_list`, default off) and the server was seen pulling the admin
 * list, so the game gets the same entries from the URL. While the server is not seen pulling, the
 * segment keeps being written.
 */
export async function shouldSkipAdminsCfgWrite(
  db: ReadDb,
  serverId: string,
  now: Date,
): Promise<boolean> {
  const [server] = await db
    .select({ enabled: servers.adminsViaRemoteList })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1);
  if (!server?.enabled) return false;
  return (await loadRemoteListPullState(db, serverId, 'admins', now)).pulling;
}
