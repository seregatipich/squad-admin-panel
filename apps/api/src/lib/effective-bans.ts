import {
  type DatabaseClient,
  events,
  loadRemoteListPullState,
  moderationActions,
  players,
  serverLogSources,
  servers,
} from '@squad/db';
import { isBanInForce, resolveBanExpiry } from '@squad/shared-config';
import { banObservedPayload } from '@squad/shared-types';
import { and, desc, eq, gte, inArray, isNull, max, sql } from 'drizzle-orm';

/** How far back the game's own log lines (`ban.observed`, `ban.join_refused`) are read. */
export const EFFECTIVE_BANS_OBSERVATION_DAYS = 90;
/** Most observation events read per request; the newest win. */
const OBSERVATION_EVENT_LIMIT = 2_000;

/**
 * - `enforced`: the game applied it. A ban issued with `AdminBan` is confirmed by the game's own
 *   `ADMIN COMMAND` log line; a ban held by the published list is confirmed by a fetch of a token
 *   bound to the server after the ban was made.
 * - `ledger_only`: the ledger says banned, nothing shows the game applied it (no log line, or the
 *   server has not fetched the list since).
 * - `unmanaged`: the game logged a ban that no ledger row explains (an in-game admin, another
 *   tool). The panel did not write it and does not publish it.
 */
export type EffectiveBanState = 'enforced' | 'ledger_only' | 'unmanaged';

/** One ban the game enforces or is expected to enforce on one server. */
export interface EffectiveBan {
  state: EffectiveBanState;
  /** `panel` when a ledger row explains the ban, `unmanaged` otherwise. */
  provenance: 'panel' | 'unmanaged';
  /** How the panel delivered a ledger ban; `null` for an unmanaged one. */
  enforcedVia: 'bans_cfg' | 'remote_list' | null;
  moderationActionId: string | null;
  playerId: string | null;
  name: string;
  steamId64: string | null;
  eosId: string | null;
  reason: string | null;
  issuedAt: Date;
  /** `null` is permanent. */
  expiresAt: Date | null;
  /** When the game's log showed the ban being applied. */
  observedAt: Date | null;
  /** The latest `Unable to PreLogin ... banned` line for this player's EOS id. */
  lastJoinRefusedAt: Date | null;
}

/** Where the panel gets the game's log lines from; `none` means unmanaged bans stay invisible. */
export type LogObservation = 'container' | 'ssh' | 'none';

export interface EffectiveBans {
  entries: EffectiveBan[];
  logObservation: LogObservation;
}

/**
 * Computes the effective bans of one server from what the panel already stores, without reading a
 * game file and without a table of its own:
 *
 * - the ledger: unreverted `ban` rows of the server that are still in force (`isBanInForce`);
 * - the game's own log lines kept as events: `ban.observed` (an `AdminBan`, whoever sent it) and
 *   `ban.join_refused` (a join the game refused because of a ban), read for
 *   {@link EFFECTIVE_BANS_OBSERVATION_DAYS} days;
 * - the fetches of the ban-list tokens bound to the server (`remote_list_tokens.last_fetched_at`).
 *
 * An observed ban is `unmanaged` unless a ledger row is linked to its event
 * (`context.game_observed_event_id`), it has not lapsed, and the player was not unbanned in the
 * panel after it. The log cannot show a line removed from `Bans.cfg` by hand, so an unmanaged ban
 * stays listed until its expiry or until the event leaves the observation window; a permanent
 * in-game ban older than the window drops out of this view, which is not a statement that the game
 * lifted it. Reading is the whole job: nothing here writes to the database or to a game host.
 *
 * @param db - The database client.
 * @param serverId - The server.
 * @param now - Reference time.
 */
export async function loadEffectiveBans(
  db: DatabaseClient,
  serverId: string,
  now: Date,
): Promise<EffectiveBans> {
  const since = new Date(now.getTime() - EFFECTIVE_BANS_OBSERVATION_DAYS * 86_400_000);

  const [ledgerRows, linkedRows, unbanRows, observationRows, [server], [logSource], pull] =
    await Promise.all([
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
    ]);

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

  const nowMs = now.getTime();
  const entries: EffectiveBan[] = [];

  for (const row of ledgerRows) {
    const context = (row.context ?? {}) as Record<string, unknown>;
    if (!isBanInForce(context, row.createdAt, nowMs)) continue;
    const enforcedVia = context.enforced_via === 'remote_list' ? 'remote_list' : 'bans_cfg';
    const observedAtRaw = context.game_observed_at;
    const observedAt = typeof observedAtRaw === 'string' ? new Date(observedAtRaw) : null;
    const delivered =
      enforcedVia === 'remote_list'
        ? pull.lastFetchedAt !== null && pull.lastFetchedAt.getTime() >= row.createdAt.getTime()
        : observedAt !== null;
    entries.push({
      state: delivered ? 'enforced' : 'ledger_only',
      provenance: 'panel',
      enforcedVia,
      moderationActionId: row.id,
      playerId: row.playerId,
      name: row.name,
      steamId64: row.steamId64 === null ? null : String(row.steamId64),
      eosId: row.eosId,
      reason: row.reason,
      issuedAt: row.createdAt,
      expiresAt: resolveBanExpiry(context, row.createdAt),
      observedAt,
      lastJoinRefusedAt: row.eosId ? (lastJoinRefusedByEos.get(row.eosId) ?? null) : null,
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

  for (const { occurredAt, payload } of unmanaged) {
    const playerId = playerIdByEos.get(payload.eos_id) ?? null;
    const unbanned = playerId ? unbannedAt.get(playerId) : null;
    if (unbanned && unbanned.getTime() > occurredAt.getTime()) continue;
    entries.push({
      state: 'unmanaged',
      provenance: 'unmanaged',
      enforcedVia: null,
      moderationActionId: null,
      playerId,
      name: payload.name,
      steamId64: payload.steam_id64,
      eosId: payload.eos_id,
      reason: null,
      issuedAt: occurredAt,
      expiresAt: payload.expires_at === null ? null : new Date(payload.expires_at),
      observedAt: occurredAt,
      lastJoinRefusedAt: lastJoinRefusedByEos.get(payload.eos_id) ?? null,
    });
  }

  entries.sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());
  const logObservation: LogObservation =
    server?.runtime === 'container' ? 'container' : logSource?.enabled ? 'ssh' : 'none';
  return { entries, logObservation };
}
