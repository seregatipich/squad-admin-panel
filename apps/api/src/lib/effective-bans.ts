import {
  type DatabaseClient,
  events,
  loadBansCfgObservation,
  loadRemoteListPullState,
  moderationActions,
  players,
  resolveBanLineStatus,
  serverLogSources,
  servers,
} from '@squad/db';
import { isBanInForce, resolveBanExpiry } from '@squad/shared-config';
import { banObservedPayload } from '@squad/shared-types';
import { and, desc, eq, gte, inArray, isNull, max, sql } from 'drizzle-orm';
import {
  EXPIRY_TOLERANCE_MS,
  loadUnmanagedFileBans,
  UNMANAGED_FILE_BANS_LIMIT,
} from './unmanaged-file-bans.js';

/** How far back the game's own log lines (`ban.observed`, `ban.join_refused`) are read. */
export const EFFECTIVE_BANS_OBSERVATION_DAYS = 90;
/** Most observation events read per request; the newest win. */
const OBSERVATION_EVENT_LIMIT = 2_000;

/**
 * - `enforced`: the game applied it. A ban issued with `AdminBan` is confirmed by the game's own
 *   `ADMIN COMMAND` log line; a ban held by the published list is confirmed by a fetch of a token
 *   bound to the server after the ban was made.
 * - `ledger_only`: the ledger says banned, nothing shows the game applied it (no log line, or the
 *   server has not fetched the list since), although the panel could have seen it.
 * - `unknown`: the ledger says banned and the panel has no way to tell: the ban belongs in
 *   `Bans.cfg` and the server has no log source, so a missing log line proves nothing.
 * - `mismatch`: the game logged the ban, but with an expiry that differs from the ledger's by more
 *   than {@link EXPIRY_TOLERANCE_MS} (or one is permanent and the other is not). The ledger is not
 *   changed; the operator decides which side is right.
 * - `unmanaged`: a ban that no ledger row explains (an in-game admin, another tool, a hand edit,
 *   the game's automatic kick): the game logged it, or, on a panel-hosted server, a `Bans.cfg`
 *   line shows it. The panel did not write it and does not publish it until an operator adopts
 *   it.
 *
 * - `expired_in_file`: the ledger says the ban is in force and the file still holds the player's
 *   line, but every such line has expired, so the game no longer enforces it. Needs the
 *   `Bans.cfg` observation of a panel-hosted server.
 *
 * A ban the file once held and no longer holds (`goneAt`) is `ledger_only`: the game may keep it in
 * memory until the next match start, but nothing in the file backs it any more.
 */
export type EffectiveBanState =
  | 'enforced'
  | 'ledger_only'
  | 'unknown'
  | 'mismatch'
  | 'unmanaged'
  | 'expired_in_file';

/** One ban the game enforces or is expected to enforce on one server. */
export interface EffectiveBan {
  state: EffectiveBanState;
  /** `panel` when a ledger row explains the ban, `unmanaged` otherwise. */
  provenance: 'panel' | 'unmanaged';
  /** How the panel delivered a ledger ban; `null` for an unmanaged one. */
  enforcedVia: 'bans_cfg' | 'remote_list' | null;
  moderationActionId: string | null;
  /**
   * The `ban.observed` event of an unmanaged ban: what an operator adopts it by. `null` for a
   * ledger ban.
   */
  observationEventId: string | null;
  /**
   * The `Bans.cfg` line of an unmanaged ban that only the file shows (no log line explains it):
   * what an operator adopts it by. `null` for a ledger ban and for a ban the game logged.
   */
  fileLine: { id: string; expiryUnix: number } | null;
  /** Who the game's log names as the banning admin (`N/A` for RCON); `null` for a ledger ban. */
  observedAdminLabel: string | null;
  playerId: string | null;
  name: string;
  steamId64: string | null;
  eosId: string | null;
  reason: string | null;
  issuedAt: Date;
  /** `null` is permanent. */
  expiresAt: Date | null;
  /**
   * When the game's log showed the ban being applied; for a ban only the file shows, when the
   * panel first read the line (the real write time is not known).
   */
  observedAt: Date | null;
  /** The latest `Unable to PreLogin ... banned` line for this player's EOS id. */
  lastJoinRefusedAt: Date | null;
  /**
   * Whether a line of the player is in `Bans.cfg` as of the last observation. `null` is unknown:
   * an external server, a server not yet observed, or a ban that does not live in the file.
   */
  lineInFile: boolean | null;
  /**
   * When the first `Bans.cfg` observation after the ban was issued found the line gone, having
   * seen it before (not the moment of the edit). `null` when unknown or the line is still there.
   */
  goneAt: Date | null;
  /** The line is in the file but expired while the ledger says the ban is in force; `null` is unknown. */
  expiredInFile: boolean | null;
}

/** Where the panel gets the game's log lines from; `none` means unmanaged bans stay invisible. */
export type LogObservation = 'container' | 'ssh' | 'none';

/** Where the panel gets `Bans.cfg` from; `none` (an external server) leaves the file fields unknown. */
export type FileObservation = 'container' | 'none';

export interface EffectiveBans {
  entries: EffectiveBan[];
  logObservation: LogObservation;
  fileObservation: FileObservation;
  /** When `config-sync` first read the server's `Bans.cfg`; `null` when it has not yet. */
  fileObservedSince: Date | null;
  /** Every `unmanaged` entry that only the file shows, including those cut from {@link entries}. */
  unmanagedFileTotal: number;
  /** Whether {@link entries} lacks some of those, because there are more than the limit. */
  unmanagedFileTruncated: boolean;
}

export interface LoadEffectiveBansOptions {
  /**
   * Most `Bans.cfg`-only unmanaged entries returned (the newest first read win); the response of a
   * huge hand-edited file must stay bounded. Defaults to {@link UNMANAGED_FILE_BANS_LIMIT}; a caller
   * that looks one up by its line (adopting it) passes `Infinity`.
   */
  unmanagedFileLimit?: number;
}

/**
 * Computes the effective bans of one server from what the panel already stores, without reading a
 * game file and without a table of its own:
 *
 * - the ledger: unreverted `ban` rows of the server that are still in force (`isBanInForce`);
 * - the game's own log lines kept as events: `ban.observed` (an `AdminBan`, whoever sent it) and
 *   `ban.join_refused` (a join the game refused because of a ban), read for
 *   {@link EFFECTIVE_BANS_OBSERVATION_DAYS} days;
 * - the fetches of the ban-list tokens bound to the server (`remote_list_tokens.last_fetched_at`);
 * - for a panel-hosted server, the `bans_cfg.changed` events `config-sync` stores when it reads
 *   `Bans.cfg` (`loadBansCfgObservation`): they give a `bans_cfg` ledger ban `lineInFile`,
 *   `goneAt` and `expiredInFile`. No game file is read here.
 *
 * A ledger ban is compared with the observation linked to it (`context.game_observed_event_id`):
 * a different expiry makes it `mismatch`. An observed ban is `unmanaged` unless a ledger row is
 * linked to its event, it has not lapsed, and the player was not unbanned in the panel after it;
 * an operator turns it into a ledger ban with `adoptUnmanagedBan`. For a panel-hosted server the
 * `Bans.cfg` observation also fills `lineInFile` and `goneAt` of such an entry, and a line of the
 * file that no ledger row and no logged ban explains is an `unmanaged` entry of its own
 * (`loadUnmanagedFileBans`, `fileLine` set; at most `unmanagedFileLimit` of them, with the full count in
 * `unmanagedFileTotal`). Without a file observation the log cannot show a line
 * removed from `Bans.cfg` by hand, so a logged unmanaged ban stays listed until its expiry or until
 * the event leaves the observation window; a permanent in-game ban older than the window drops out
 * of this view, which is not a statement that the game lifted it. Reading is the whole job:
 * nothing here writes to the database or to a game host.
 *
 * @param db - The database client.
 * @param serverId - The server.
 * @param now - Reference time.
 * @param options - See {@link LoadEffectiveBansOptions}.
 */
export async function loadEffectiveBans(
  db: DatabaseClient,
  serverId: string,
  now: Date,
  options: LoadEffectiveBansOptions = {},
): Promise<EffectiveBans> {
  const since = new Date(now.getTime() - EFFECTIVE_BANS_OBSERVATION_DAYS * 86_400_000);

  const [
    ledgerRows,
    linkedRows,
    unbanRows,
    observationRows,
    [server],
    [logSource],
    pull,
    bansCfgObservation,
  ] = await Promise.all([
    db
      .select({
        id: moderationActions.id,
        playerId: moderationActions.playerId,
        reason: moderationActions.reason,
        context: moderationActions.context,
        createdAt: moderationActions.createdAt,
        name: players.canonicalName,
        steamId64: players.steamId64,
        eosId: players.eosId,
      })
      .from(moderationActions)
      .innerJoin(players, eq(players.id, moderationActions.playerId))
      .where(
        and(
          eq(moderationActions.serverId, serverId),
          eq(moderationActions.actionType, 'ban'),
          isNull(moderationActions.revertedAt),
        ),
      )
      .orderBy(desc(moderationActions.createdAt)),
    db
      .select({
        eventId: sql<string>`${moderationActions.context} ->> 'game_observed_event_id'`,
      })
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.serverId, serverId),
          eq(moderationActions.actionType, 'ban'),
          gte(moderationActions.createdAt, since),
          sql`${moderationActions.context} ->> 'game_observed_event_id' IS NOT NULL`,
        ),
      ),
    db
      .select({
        playerId: moderationActions.playerId,
        latest: max(moderationActions.createdAt),
      })
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.serverId, serverId),
          eq(moderationActions.actionType, 'unban'),
          gte(moderationActions.createdAt, since),
        ),
      )
      .groupBy(moderationActions.playerId),
    db
      .select({
        eventId: events.eventId,
        kind: events.kind,
        occurredAt: events.occurredAt,
        payload: events.payload,
      })
      .from(events)
      .where(
        and(
          eq(events.serverId, serverId),
          inArray(events.kind, ['ban.observed', 'ban.join_refused']),
          gte(events.occurredAt, since),
        ),
      )
      .orderBy(desc(events.occurredAt))
      .limit(OBSERVATION_EVENT_LIMIT),
    db.select({ runtime: servers.runtime }).from(servers).where(eq(servers.id, serverId)),
    db
      .select({ enabled: serverLogSources.enabled })
      .from(serverLogSources)
      .where(eq(serverLogSources.serverId, serverId)),
    loadRemoteListPullState(db, serverId, 'bans', now),
    loadBansCfgObservation(db, serverId),
  ]);

  const hosted = server?.runtime === 'container';
  const logObservation: LogObservation = hosted ? 'container' : logSource?.enabled ? 'ssh' : 'none';
  const fileObservation: FileObservation = hosted ? 'container' : 'none';
  const lastJoinRefusedByEos = new Map<string, Date>();
  const observations: {
    eventId: string;
    occurredAt: Date;
    payload: typeof banObservedPayload._output;
  }[] = [];
  for (const row of observationRows) {
    if (row.kind === 'ban.join_refused') {
      const eosId = (row.payload as { eos_id?: unknown }).eos_id;
      if (typeof eosId === 'string' && !lastJoinRefusedByEos.has(eosId)) {
        lastJoinRefusedByEos.set(eosId, row.occurredAt);
      }
      continue;
    }
    const parsed = banObservedPayload.safeParse(row.payload);
    if (parsed.success) {
      observations.push({ eventId: row.eventId, occurredAt: row.occurredAt, payload: parsed.data });
    }
  }

  const observationsByEventId = new Map(
    observations.map((observation) => [observation.eventId, observation]),
  );
  const nowMs = now.getTime();
  const entries: EffectiveBan[] = [];

  for (const row of ledgerRows) {
    const context = (row.context ?? {}) as Record<string, unknown>;
    if (!isBanInForce(context, row.createdAt, nowMs)) continue;
    const enforcedVia = context.enforced_via === 'remote_list' ? 'remote_list' : 'bans_cfg';
    const observedAtRaw = context.game_observed_at;
    const observedAt = typeof observedAtRaw === 'string' ? new Date(observedAtRaw) : null;
    const expiresAt = resolveBanExpiry(context, row.createdAt);
    const fileStatus =
      hosted && enforcedVia === 'bans_cfg'
        ? resolveBanLineStatus(
            bansCfgObservation,
            [row.steamId64?.toString(), row.eosId, context.target].filter(
              (id): id is string => typeof id === 'string' && id !== '',
            ),
            row.createdAt,
            now,
          )
        : null;
    const delivered =
      enforcedVia === 'remote_list'
        ? pull.lastFetchedAt !== null && pull.lastFetchedAt.getTime() >= row.createdAt.getTime()
        : observedAt !== null;
    const linkedEventId = context.game_observed_event_id;
    const observation =
      typeof linkedEventId === 'string' ? observationsByEventId.get(linkedEventId) : undefined;
    let state: EffectiveBanState;
    if (observation && expiriesDiffer(expiresAt, observation.payload.expires_at)) {
      state = 'mismatch';
    } else if (fileStatus?.goneAt) {
      state = 'ledger_only';
    } else if (fileStatus?.expiredInFile) {
      state = 'expired_in_file';
    } else if (delivered) {
      state = 'enforced';
    } else if (enforcedVia === 'bans_cfg' && logObservation === 'none') {
      state = 'unknown';
    } else {
      state = 'ledger_only';
    }
    entries.push({
      state,
      provenance: 'panel',
      enforcedVia,
      moderationActionId: row.id,
      observationEventId: null,
      fileLine: null,
      observedAdminLabel: null,
      playerId: row.playerId,
      name: row.name,
      steamId64: row.steamId64 === null ? null : String(row.steamId64),
      eosId: row.eosId,
      reason: row.reason,
      issuedAt: row.createdAt,
      expiresAt,
      observedAt,
      lastJoinRefusedAt: row.eosId ? (lastJoinRefusedByEos.get(row.eosId) ?? null) : null,
      lineInFile: fileStatus?.lineInFile ?? null,
      goneAt: fileStatus?.goneAt ?? null,
      expiredInFile: fileStatus ? fileStatus.expiredInFile : null,
    });
  }

  const linkedEventIds = new Set(linkedRows.map((row) => row.eventId));
  const unbannedAt = new Map(unbanRows.map((row) => [row.playerId, row.latest]));
  const seenEos = new Set<string>();
  const unmanaged = observations.filter((observation) => {
    const { eos_id: eosId, expires_at: expiresAtRaw } = observation.payload;
    if (linkedEventIds.has(observation.eventId) || seenEos.has(eosId)) return false;
    seenEos.add(eosId);
    return expiresAtRaw === null || new Date(expiresAtRaw).getTime() > nowMs;
  });
  const knownPlayers = unmanaged.length
    ? await db
        .select({ id: players.id, steamId64: players.steamId64, eosId: players.eosId })
        .from(players)
        .where(
          inArray(
            players.eosId,
            unmanaged.map((observation) => observation.payload.eos_id),
          ),
        )
    : [];
  const playerIdByEos = new Map(knownPlayers.map((player) => [player.eosId, player.id]));

  for (const { eventId, occurredAt, payload } of unmanaged) {
    const playerId = playerIdByEos.get(payload.eos_id) ?? null;
    const unbanned = playerId ? unbannedAt.get(playerId) : null;
    if (unbanned && unbanned.getTime() > occurredAt.getTime()) continue;
    const fileStatus = hosted
      ? resolveBanLineStatus(
          bansCfgObservation,
          [payload.eos_id, payload.steam_id64].filter((id): id is string => id !== null),
          occurredAt,
          now,
        )
      : null;
    entries.push({
      state: 'unmanaged',
      provenance: 'unmanaged',
      enforcedVia: null,
      moderationActionId: null,
      observationEventId: eventId,
      fileLine: null,
      observedAdminLabel: payload.admin_label,
      playerId,
      name: payload.name,
      steamId64: payload.steam_id64,
      eosId: payload.eos_id,
      reason: null,
      issuedAt: occurredAt,
      expiresAt: payload.expires_at === null ? null : new Date(payload.expires_at),
      observedAt: occurredAt,
      lastJoinRefusedAt: lastJoinRefusedByEos.get(payload.eos_id) ?? null,
      lineInFile: fileStatus?.lineInFile ?? null,
      goneAt: fileStatus?.goneAt ?? null,
      expiredInFile: fileStatus ? fileStatus.expiredInFile : null,
    });
  }

  let unmanagedFileTotal = 0;
  let unmanagedFileShown = 0;
  if (hosted) {
    const loggedIds = new Set(
      unmanaged.flatMap(({ payload }) =>
        [payload.eos_id, payload.steam_id64].filter((id): id is string => id !== null),
      ),
    );
    const fileOnly = await loadUnmanagedFileBans(db, {
      serverId,
      limit: options.unmanagedFileLimit ?? UNMANAGED_FILE_BANS_LIMIT,
      observation: bansCfgObservation,
      now,
      coveredIds: loggedIds,
    });
    unmanagedFileTotal = fileOnly.total;
    unmanagedFileShown = fileOnly.bans.length;
    for (const ban of fileOnly.bans) {
      entries.push({
        state: 'unmanaged',
        provenance: 'unmanaged',
        enforcedVia: null,
        moderationActionId: null,
        observationEventId: null,
        fileLine: ban.line,
        observedAdminLabel: null,
        playerId: ban.player?.id ?? null,
        name: ban.player?.name ?? ban.line.id,
        steamId64: ban.player?.steamId64 ?? (ban.idKind === 'steam' ? ban.line.id : null),
        eosId: ban.player?.eosId ?? (ban.idKind === 'eos' ? ban.line.id : null),
        reason: null,
        issuedAt: ban.firstSeenAt,
        expiresAt: ban.expiresAt,
        observedAt: ban.firstSeenAt,
        lastJoinRefusedAt: ban.player?.eosId
          ? (lastJoinRefusedByEos.get(ban.player.eosId) ?? null)
          : null,
        lineInFile: ban.goneAt === null,
        goneAt: ban.goneAt,
        expiredInFile: false,
      });
    }
  }

  entries.sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());
  return {
    entries,
    logObservation,
    fileObservation,
    fileObservedSince: hosted ? bansCfgObservation.baselineAt : null,
    unmanagedFileTotal,
    unmanagedFileTruncated: unmanagedFileTotal > unmanagedFileShown,
  };
}

/** Whether the ledger's expiry and the one the game logged differ beyond the tolerance. */
function expiriesDiffer(ledgerExpiry: Date | null, observedExpiry: string | null): boolean {
  if (ledgerExpiry === null || observedExpiry === null) {
    return ledgerExpiry !== null || observedExpiry !== null;
  }
  return (
    Math.abs(ledgerExpiry.getTime() - new Date(observedExpiry).getTime()) > EXPIRY_TOLERANCE_MS
  );
}
