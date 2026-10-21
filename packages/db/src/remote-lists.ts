import { and, count, desc, eq, gte, isNull, lte, max } from 'drizzle-orm';
import type { DatabaseClient } from './client.js';
import { matches } from './schema/matches.js';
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
 * Slack added to the fetch cadence of the ban list: the game fetches the list at a match start,
 * and the panel learns of both the fetch and the match start a little later than they happened.
 * A match that started less than this long ago is never reported as a missed fetch.
 */
export const BAN_LIST_FETCH_GRACE_MS = 10 * 60_000;

/** Shortest stale window, so a run of very short matches cannot make the warning twitchy. */
export const BAN_LIST_STALE_MIN_WINDOW_MS = 30 * 60_000;

/** Matches older than this are not used to measure the match-start cadence. */
const CADENCE_LOOKBACK_MS = 14 * 86_400_000;

/** Most match starts read to measure the cadence. */
const CADENCE_SAMPLE_SIZE = 21;

/** Fewest gaps between match starts that count as a measured cadence. */
const CADENCE_MIN_GAPS = 5;

/**
 * Longest gap between two match starts that is part of the cadence. A longer one is the server
 * having been down, not a match, and would stretch the window.
 */
const CADENCE_MAX_GAP_MS = BAN_LIST_PULL_WINDOW_MS;

/** Where the stale window of a server came from. */
export type BanListStaleWindowSource = 'matches' | 'fixed';

export interface BanListStaleWindow {
  windowMs: number;
  source: BanListStaleWindowSource;
}

/**
 * Chooses how old the last ban-list fetch may be before the server is reported as having missed a
 * match-start fetch. The game fetches the ban list at every match start, so the expected age of
 * the last fetch is one match length. The window is twice the median gap between the server's
 * recent match starts plus {@link BAN_LIST_FETCH_GRACE_MS}, kept between
 * {@link BAN_LIST_STALE_MIN_WINDOW_MS} and {@link BAN_LIST_PULL_WINDOW_MS}: a long match or one
 * late start does not raise the warning, two missed starts in a row always do. Gaps longer than
 * {@link BAN_LIST_PULL_WINDOW_MS} (the server was down) are ignored. Without enough usable gaps
 * the window is the fixed {@link BAN_LIST_PULL_WINDOW_MS}.
 *
 * @param matchStarts - Start times of the server's recent matches, newest first.
 */
export function resolveBanListStaleWindow(matchStarts: readonly Date[]): BanListStaleWindow {
  const gaps: number[] = [];
  for (let index = 1; index < matchStarts.length; index++) {
    const gap = (matchStarts[index - 1] as Date).getTime() - (matchStarts[index] as Date).getTime();
    if (gap > 0 && gap <= CADENCE_MAX_GAP_MS) gaps.push(gap);
  }
  if (gaps.length < CADENCE_MIN_GAPS) {
    return { windowMs: BAN_LIST_PULL_WINDOW_MS, source: 'fixed' };
  }
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)] as number;
  const windowMs = Math.min(
    BAN_LIST_PULL_WINDOW_MS,
    Math.max(BAN_LIST_STALE_MIN_WINDOW_MS, 2 * median + BAN_LIST_FETCH_GRACE_MS),
  );
  return { windowMs, source: 'matches' };
}

/** What the last fetch of an online server's ban list says about the next match start. */
export interface BanListFetchStaleness {
  /** The last fetch is older than {@link windowMs} and no match has just started. */
  stale: boolean;
  /** The newest fetch of a token bound to the server. */
  lastFetchedAt: Date;
  /** Age of {@link lastFetchedAt} at the reference time. */
  ageMs: number;
  windowMs: number;
  windowSource: BanListStaleWindowSource;
}

/**
 * Detects a server that stopped fetching its ban list (issue #196, S6). A match start whose fetch
 * fails makes the game load no bans, which lifts every ban that lives only in the list for that
 * match, so an overdue fetch means list-only bans may not be enforced. Detection only: nothing
 * about how bans are delivered changes.
 *
 * Applies to a server that is not deleted and is `running`, with an active bound `bans` token that
 * the game has fetched at least once; a server that never fetched keeps its bans in `Bans.cfg`
 * (`resolveBanEnforcement`), so there is nothing to lose. A match that started within
 * {@link BAN_LIST_FETCH_GRACE_MS} defers the verdict, which also covers a server that has just
 * come back from a long stop. The window comes from {@link resolveBanListStaleWindow}.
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

  const recentStarts = await db
    .select({ startedAt: matches.startedAt })
    .from(matches)
    .where(
      and(
        eq(matches.serverId, serverId),
        gte(matches.startedAt, new Date(now.getTime() - CADENCE_LOOKBACK_MS)),
        lte(matches.startedAt, now),
      ),
    )
    .orderBy(desc(matches.startedAt))
    .limit(CADENCE_SAMPLE_SIZE);
  const matchStarts = recentStarts.map((row) => row.startedAt);
  const { windowMs, source } = resolveBanListStaleWindow(matchStarts);

  const ageMs = Math.max(0, now.getTime() - lastFetchedAt.getTime());
  const latestStart = matchStarts[0];
  const matchJustStarted =
    latestStart !== undefined && now.getTime() - latestStart.getTime() < BAN_LIST_FETCH_GRACE_MS;
  return {
    stale: ageMs > windowMs && !matchJustStarted,
    lastFetchedAt,
    ageMs,
    windowMs,
    windowSource: source,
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
