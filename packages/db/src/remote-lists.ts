import { isBanInForce } from '@squad/shared-config';
import { and, count, eq, isNull, lte, max, sql } from 'drizzle-orm';
import type { DatabaseClient } from './client.js';
import { matches } from './schema/matches.js';
import { moderationActions } from './schema/moderation-actions.js';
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
 * How long after a match start the panel waits for the game's list fetch before it counts the
 * fetch as missed. Measured on the Training server (issue #196, S3 and S6): the game fetches the
 * list in the same second it starts the match, and a failed fetch is logged in that second too,
 * so a healthy fetch reaches the panel within seconds. The rest is the panel learning of the match
 * start from the game's log a little late.
 */
export const BAN_LIST_FETCH_GRACE_MS = 5 * 60_000;

/**
 * How much earlier than the recorded match start a fetch may have happened and still belong to
 * that start. The game reads its config files, the list among them, while the next map loads
 * (about 30 seconds on Training), and `matches.started_at` is the later `Bringing World ... up for
 * play` log line.
 */
export const BAN_LIST_FETCH_SLACK_MS = 5 * 60_000;

/**
 * Why {@link loadBanListFetchStaleness} cannot judge a server's fetches: `no_match_data` (the
 * panel has no match start for the server, as with most external servers without a log source) or
 * `match_start_too_old` (the newest start is older than {@link BAN_LIST_PULL_WINDOW_MS}: the
 * server was stopped or is updating).
 */
export type BanListUnassessableReason = 'no_match_data' | 'match_start_too_old';

/** What the last fetch of an online server's ban list says about its latest match start. */
export interface BanListFetchStaleness {
  /** The fetch is overdue and at least one in-force ban lives only in the published list. */
  stale: boolean;
  /** The newest match start has passed {@link BAN_LIST_FETCH_GRACE_MS} without a fetch for it. */
  overdue: boolean;
  /**
   * The panel can tell whether a fetch is due. `false` means `stale: false` and `overdue: false`
   * say nothing about the server: it is not known to be healthy, and
   * {@link unassessableReason} names why.
   */
  assessable: boolean;
  /** Why the server is not assessable; `null` when it is. */
  unassessableReason: BanListUnassessableReason | null;
  /** The newest fetch of a token bound to the server. */
  lastFetchedAt: Date;
  /** Age of {@link lastFetchedAt} at the reference time. */
  ageMs: number;
  /** The server's newest match start, `null` when the panel has no match data for it. */
  latestMatchStartedAt: Date | null;
  /** In-force panel bans of the server that live only in the published list. */
  listOnlyBans: number;
}

/**
 * Detects a server whose game missed a ban-list fetch (issue #196, S6). The game fetches the list
 * at every match start, and a start whose fetch fails makes it load no bans, which lifts every ban
 * that lives only in the list for that whole match. Detection only: nothing about how bans are
 * delivered changes.
 *
 * The fetch is judged against the server's newest match start, not against a cadence: it is
 * `overdue` when it is older than the start by more than {@link BAN_LIST_FETCH_SLACK_MS} and the
 * start is already more than {@link BAN_LIST_FETCH_GRACE_MS} old. So one failed fetch is flagged a
 * few minutes into the match it affects, however long the matches are, and a persistent outage no
 * later than one match after the last good fetch. A server that starts no match has no fetch due:
 * a newest start older than {@link BAN_LIST_PULL_WINDOW_MS} (the server was stopped or updating;
 * past that window it no longer counts as pulling either, see {@link resolveBanEnforcement}) and a
 * server without any match data (no log source, so the panel cannot know when a fetch is due)
 * are never overdue. They are also not known to be healthy: the verdict reports
 * `assessable: false` with the reason, so a consumer can tell "no verdict possible" from "fetched
 * in time".
 *
 * The verdict `stale` also needs a ban that depends on the list: an in-force ledger ban with
 * `context.enforced_via = 'remote_list'`. A server whose bans are all in `Bans.cfg` loses nothing
 * to a failed fetch.
 *
 * Applies to a server that is not deleted and is `running`, with an active bound `bans` token that
 * the game has fetched at least once; a server that never fetched keeps its bans in `Bans.cfg`
 * (`resolveBanEnforcement`), so there is nothing to lose.
 *
 * @param db - Database client or transaction.
 * @param serverId - The server.
 * @param now - Reference time.
 * @returns `null` when the check does not apply to the server, the verdict otherwise.
 */
export async function loadBanListFetchStaleness(
  db: ReadDb,
  serverId: string,
  now: Date,
): Promise<BanListFetchStaleness | null> {
  const [server] = await db
    .select({ status: servers.status, deletedAt: servers.deletedAt })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1);
  if (!server || server.deletedAt !== null || server.status !== 'running') return null;

  const { lastFetchedAt } = await loadRemoteListPullState(db, serverId, 'bans', now);
  if (lastFetchedAt === null) return null;

  const [latest] = await db
    .select({ startedAt: max(matches.startedAt) })
    .from(matches)
    .where(and(eq(matches.serverId, serverId), lte(matches.startedAt, now)));
  const latestMatchStartedAt = latest?.startedAt ?? null;

  const nowMs = now.getTime();
  const startAgeMs = latestMatchStartedAt === null ? 0 : nowMs - latestMatchStartedAt.getTime();
  const unassessableReason: BanListUnassessableReason | null =
    latestMatchStartedAt === null
      ? 'no_match_data'
      : startAgeMs > BAN_LIST_PULL_WINDOW_MS
        ? 'match_start_too_old'
        : null;
  const overdue =
    latestMatchStartedAt !== null &&
    unassessableReason === null &&
    startAgeMs > BAN_LIST_FETCH_GRACE_MS &&
    lastFetchedAt.getTime() < latestMatchStartedAt.getTime() - BAN_LIST_FETCH_SLACK_MS;

  const listOnlyBans = await countListOnlyBans(db, serverId, now);
  return {
    stale: overdue && listOnlyBans > 0,
    overdue,
    assessable: unassessableReason === null,
    unassessableReason,
    lastFetchedAt,
    ageMs: Math.max(0, nowMs - lastFetchedAt.getTime()),
    latestMatchStartedAt,
    listOnlyBans,
  };
}

/**
 * In-force panel bans of one server that live only in the published list
 * (`context.enforced_via = 'remote_list'`, not reverted, permanent or not yet expired). The rule
 * for "in force" is the shared {@link isBanInForce}, the same one the published list uses.
 */
async function countListOnlyBans(db: ReadDb, serverId: string, now: Date): Promise<number> {
  const rows = await db
    .select({ context: moderationActions.context, createdAt: moderationActions.createdAt })
    .from(moderationActions)
    .where(
      and(
        eq(moderationActions.serverId, serverId),
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
        sql`${moderationActions.context} ->> 'enforced_via' = 'remote_list'`,
      ),
    );
  return rows.filter((row) =>
    isBanInForce((row.context ?? {}) as Record<string, unknown>, row.createdAt, now.getTime()),
  ).length;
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
