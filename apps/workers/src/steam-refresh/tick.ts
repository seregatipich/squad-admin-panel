import type { DatabaseClient } from '@squad/db';
import { players } from '@squad/db/schema';
import type { Diag } from '@squad/diag';
import {
  fetchSteamBans,
  fetchSteamOwnedGames,
  fetchSteamProfiles,
  STEAM_BATCH_SIZE,
  type SteamBanInfo,
  type SteamOwnedGames,
  type SteamProfile,
} from '@squad/steam-api';
import { and, eq, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type Redis from 'ioredis';

export const STEAM_REFRESH_STALE_MS = 7 * 24 * 60 * 60 * 1000;
export const STEAM_REFRESH_BATCH_SIZE = STEAM_BATCH_SIZE;
/**
 * How long a player whose owned-games lookup failed (a 429, an outage, a bad
 * response) waits before the next attempt, instead of the full
 * {@link STEAM_REFRESH_STALE_MS}.
 */
export const STEAM_REFRESH_RETRY_MS = 60 * 60 * 1000;
/**
 * Batches one tick refreshes at most. One batch costs about 102 Steam Web API calls (two batch
 * requests plus an owned-games lookup per player), so ten batches an hour stay near 25,000 calls
 * a day against the key's 100,000 and clear the stale backlog 10x faster than one batch an hour.
 */
export const STEAM_REFRESH_MAX_BATCHES_PER_TICK = 10;
/** No new batch starts once a tick has run this long; kept well under the tick timeout. */
export const STEAM_REFRESH_TICK_BUDGET_MS = 5 * 60 * 1000;
const OWNED_GAMES_CONCURRENCY = 4;

export interface SteamRefreshCandidate {
  playerId: string;
  steamId64: bigint;
}

export interface SteamRefreshSnapshot {
  avatarUrl: string | null;
  personaName: string | null;
  profileVisibility: number | null;
  steamAccountCreatedAt: Date | null;
  vacBanned: boolean;
  vacBanCount: number;
  gameBanCount: number;
  daysSinceLastBan: number | null;
  ownsSquad: boolean | null;
  steamPlaytimeMinutes: number | null;
  steamCheckedAt: Date;
}

export interface SteamRefreshTickDeps {
  apiKey: string;
  now?: Date;
  /** Clock for the tick's time budget; defaults to `Date.now`. */
  clock?: () => number;
  /** Overrides {@link STEAM_REFRESH_MAX_BATCHES_PER_TICK}. */
  maxBatchesPerTick?: number;
  /** Overrides {@link STEAM_REFRESH_TICK_BUDGET_MS}. */
  tickBudgetMs?: number;
  findCandidates(staleBefore: Date, limit: number): Promise<SteamRefreshCandidate[]>;
  fetchProfiles(ids: readonly bigint[]): Promise<Map<string, SteamProfile> | null>;
  fetchBans(ids: readonly bigint[]): Promise<Map<string, SteamBanInfo> | null>;
  fetchOwnedGames(id: bigint): Promise<SteamOwnedGames | null>;
  saveSnapshot(playerId: string, snapshot: SteamRefreshSnapshot): Promise<void>;
  /**
   * Touches `steamCheckedAt` for a candidate that failed this tick, without
   * changing any profile data (#1026). `findCandidates` orders by
   * `steamCheckedAt ASC NULLS FIRST`, so a permanently-unresolvable SteamID
   * (deleted/nonexistent account — `GetPlayerSummaries` silently omits it)
   * would otherwise sort first in every batch forever, starving the refresh
   * of every other stale player once ~100 such records accumulate. The same
   * holds for a row the database rejects on `saveSnapshot`.
   */
  markAttempted(playerId: string, attemptedAt: Date): Promise<void>;
  diag: Pick<Diag, 'emit'>;
}

export interface SteamRefreshTickResult {
  disabled: boolean;
  selected: number;
  updated: number;
  failed: number;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        const item = items[index];
        if (item !== undefined) results[index] = await fn(item);
      }
    }),
  );
  return results;
}

/** Steam sends the account creation time in epoch seconds; an out-of-range value yields `null` instead of an invalid `Date` that the database rejects. */
function accountCreatedAt(epochSeconds: number | null): Date | null {
  if (epochSeconds === null) return null;
  const createdAt = new Date(epochSeconds * 1000);
  return Number.isNaN(createdAt.getTime()) ? null : createdAt;
}

function buildSnapshot(
  profile: SteamProfile,
  ban: SteamBanInfo,
  ownedGames: SteamOwnedGames,
  now: Date,
): SteamRefreshSnapshot {
  const vacBanCount = ban.vacBanCount;
  const gameBanCount = ban.gameBanCount;
  return {
    avatarUrl: profile.avatarUrl || null,
    personaName: profile.persona || null,
    profileVisibility: profile.visibility,
    steamAccountCreatedAt: accountCreatedAt(profile.createdAt),
    vacBanned: ban.vacBanned,
    vacBanCount,
    gameBanCount,
    daysSinceLastBan: vacBanCount > 0 || gameBanCount > 0 ? ban.daysSinceLastBan : null,
    ownsSquad: ownedGames.ownsSquad,
    steamPlaytimeMinutes: ownedGames.playtimeMinutes,
    steamCheckedAt: now,
  };
}

/**
 * Fetches and stores the Steam data of one batch of candidates; each candidate that cannot be
 * refreshed is stamped so it stops sorting first (see `markAttempted`).
 *
 * @throws When a shared batch request (profiles or bans) fails; nothing is written then.
 */
async function refreshBatch(
  deps: SteamRefreshTickDeps,
  candidates: readonly SteamRefreshCandidate[],
  now: Date,
): Promise<{ updated: number; failed: number }> {
  const ids = candidates.map((candidate) => candidate.steamId64);
  const [profiles, bans] = await Promise.all([deps.fetchProfiles(ids), deps.fetchBans(ids)]);
  // The per-player owned-games calls are the expensive part of the quota, so
  // they only start once both shared batch requests have succeeded.
  if (!profiles || !bans) throw new Error('Steam batch request failed');
  const ownedGames = await mapWithConcurrency(candidates, OWNED_GAMES_CONCURRENCY, (candidate) =>
    // A single candidate's network/JSON error must not reject the whole batch
    // and discard the already-fetched profiles/bans (#1027) — it is counted
    // as `failed` below instead.
    deps
      .fetchOwnedGames(candidate.steamId64)
      .catch(() => null),
  );

  let updated = 0;
  let failed = 0;
  for (const [index, candidate] of candidates.entries()) {
    const id = String(candidate.steamId64);
    const profile = profiles.get(id);
    const ban = bans.get(id);
    const owned = ownedGames[index] ?? null;
    // One candidate must never abort the tick: the row that fails sorts first
    // in `findCandidates`, so it would block every other player until fixed.
    let attemptedAt: Date;
    try {
      if (!profile || !ban) {
        attemptedAt = now;
      } else if (!owned) {
        // Transient (rate limit, outage): retry soon rather than after a week.
        attemptedAt = new Date(now.getTime() - STEAM_REFRESH_STALE_MS + STEAM_REFRESH_RETRY_MS);
      } else {
        await deps.saveSnapshot(candidate.playerId, buildSnapshot(profile, ban, owned, now));
        updated++;
        continue;
      }
    } catch {
      attemptedAt = now;
    }
    failed++;
    await deps.markAttempted(candidate.playerId, attemptedAt).catch(() => undefined);
  }
  return { updated, failed };
}

/**
 * Refreshes stale players in batches of {@link STEAM_REFRESH_BATCH_SIZE} until nobody is stale,
 * {@link STEAM_REFRESH_MAX_BATCHES_PER_TICK} batches ran, the time budget is used, or a batch
 * mostly failed (a Steam outage or rate limit: more calls would only repeat the failures).
 *
 * Every candidate of a batch is stamped (`steamCheckedAt`, see `markAttempted`), so the next
 * `findCandidates` call with the same cutoff returns different players and the loop always
 * advances. Emits one diag event for the whole tick.
 *
 * @returns Totals over all batches of the tick.
 * @throws When a shared Steam batch request fails; batches finished before it stay saved.
 */
export async function runSteamRefreshTick(
  deps: SteamRefreshTickDeps,
): Promise<SteamRefreshTickResult> {
  if (!deps.apiKey) {
    const result = { disabled: true, selected: 0, updated: 0, failed: 0 };
    await deps.diag.emit({
      component: 'worker-steam-refresh',
      kind: 'steam_refresh.disabled',
      severity: 'info',
      message: 'Steam refresh is disabled because no API key is configured',
      payload: result,
    });
    return result;
  }

  const now = deps.now ?? new Date();
  const staleBefore = new Date(now.getTime() - STEAM_REFRESH_STALE_MS);
  const clock = deps.clock ?? Date.now;
  const deadline = clock() + (deps.tickBudgetMs ?? STEAM_REFRESH_TICK_BUDGET_MS);
  const maxBatches = deps.maxBatchesPerTick ?? STEAM_REFRESH_MAX_BATCHES_PER_TICK;
  let selected = 0;
  let updated = 0;
  let failed = 0;

  try {
    for (let batch = 0; batch < maxBatches; batch++) {
      const candidates = await deps.findCandidates(staleBefore, STEAM_REFRESH_BATCH_SIZE);
      if (candidates.length === 0) break;
      selected += candidates.length;
      const outcome = await refreshBatch(deps, candidates, now);
      updated += outcome.updated;
      failed += outcome.failed;
      const mostlyFailed = outcome.failed * 2 > candidates.length;
      if (candidates.length < STEAM_REFRESH_BATCH_SIZE || mostlyFailed || clock() >= deadline) {
        break;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await deps.diag.emit({
      component: 'worker-steam-refresh',
      kind: 'steam_refresh.run_failed',
      severity: 'error',
      message: `Steam refresh failed: ${message}`,
      payload: { selected, error: message },
    });
    throw error;
  }

  const result = { disabled: false, selected, updated, failed };
  await deps.diag.emit({
    component: 'worker-steam-refresh',
    kind: failed > 0 ? 'steam_refresh.run_partial' : 'steam_refresh.run_ok',
    severity: failed > 0 ? 'warn' : 'info',
    message:
      selected === 0
        ? 'Steam refresh found no stale players'
        : `Steam refresh updated ${updated} of ${selected} players`,
    payload: result,
  });
  return result;
}

export function createSteamRefreshDeps(
  db: DatabaseClient,
  redis: Pick<Redis, 'get' | 'set'>,
  apiKey: string,
): Omit<SteamRefreshTickDeps, 'now' | 'diag'> {
  // A player Steam silently omits is stamped unresolvable for a week, so a batch request that
  // failed must reject the batch rather than hand back the ids that happened to be cached.
  const apiDeps = { apiKey, redis, requireComplete: true };
  return {
    apiKey,
    findCandidates: async (staleBefore, limit) =>
      db
        .select({ playerId: players.id, steamId64: players.steamId64 })
        .from(players)
        .where(
          and(
            isNotNull(players.steamId64),
            or(isNull(players.steamCheckedAt), lte(players.steamCheckedAt, staleBefore)),
          ),
        )
        .orderBy(sql`${players.steamCheckedAt} ASC NULLS FIRST`)
        .limit(limit)
        .then((rows) =>
          rows.flatMap((row) =>
            row.steamId64 === null ? [] : [{ playerId: row.playerId, steamId64: row.steamId64 }],
          ),
        ),
    fetchProfiles: (ids) => fetchSteamProfiles(ids, apiDeps),
    fetchBans: (ids) => fetchSteamBans(ids, apiDeps),
    fetchOwnedGames: (id) => fetchSteamOwnedGames(id, apiDeps),
    saveSnapshot: async (playerId, snapshot) => {
      await db.update(players).set(snapshot).where(eq(players.id, playerId));
    },
    markAttempted: async (playerId, attemptedAt) => {
      await db.update(players).set({ steamCheckedAt: attemptedAt }).where(eq(players.id, playerId));
    },
  };
}
