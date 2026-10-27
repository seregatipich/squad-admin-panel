import type { DatabaseClient } from '@squad/db';
import type { SteamBanInfo, SteamOwnedGames, SteamProfile } from '@squad/steam-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSteamRefreshDeps,
  runSteamRefreshTick,
  STEAM_REFRESH_BATCH_SIZE,
  STEAM_REFRESH_MAX_BATCHES_PER_TICK,
  STEAM_REFRESH_RETRY_MS,
  STEAM_REFRESH_STALE_MS,
  type SteamRefreshCandidate,
  type SteamRefreshSnapshot,
  type SteamRefreshTickDeps,
} from '../../src/steam-refresh/tick.js';

const NOW = new Date('2026-07-28T00:00:00.000Z');
const candidateA: SteamRefreshCandidate = {
  playerId: 'player-a',
  steamId64: 76561198000000001n,
};
const candidateB: SteamRefreshCandidate = {
  playerId: 'player-b',
  steamId64: 76561198000000002n,
};
const candidates = [candidateA, candidateB];
/** Stamp that makes a player due again after {@link STEAM_REFRESH_RETRY_MS}. */
const RETRY_STAMP = new Date(NOW.getTime() - STEAM_REFRESH_STALE_MS + STEAM_REFRESH_RETRY_MS);

function profile(name: string): SteamProfile {
  return {
    persona: name,
    avatarUrl: `https://cdn.example/${name}.jpg`,
    visibility: 3,
    createdAt: 1_500_000_000,
  };
}

function ban(id: bigint): SteamBanInfo {
  return {
    steamId64: String(id),
    communityBanned: false,
    vacBanned: false,
    vacBanCount: 0,
    gameBanCount: 0,
    daysSinceLastBan: 0,
    economyBan: 'none',
  };
}

function owned(playtimeMinutes: number): SteamOwnedGames {
  return { ownsSquad: true, playtimeMinutes };
}

function deps(overrides: Partial<SteamRefreshTickDeps> = {}): SteamRefreshTickDeps {
  return {
    apiKey: 'test-key',
    now: NOW,
    findCandidates: vi.fn().mockResolvedValue(candidates),
    fetchProfiles: vi.fn().mockResolvedValue(
      new Map([
        [String(candidateA.steamId64), profile('Alpha')],
        [String(candidateB.steamId64), profile('Bravo')],
      ]),
    ),
    fetchBans: vi.fn().mockResolvedValue(
      new Map([
        [String(candidateA.steamId64), ban(candidateA.steamId64)],
        [String(candidateB.steamId64), ban(candidateB.steamId64)],
      ]),
    ),
    fetchOwnedGames: vi.fn().mockResolvedValueOnce(owned(600)).mockResolvedValueOnce(owned(1200)),
    saveSnapshot: vi.fn().mockResolvedValue(undefined),
    markAttempted: vi.fn().mockResolvedValue(undefined),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

describe('runSteamRefreshTick', () => {
  it('does not query players or Steam when the API key is absent', async () => {
    const testDeps = deps({ apiKey: '' });

    await expect(runSteamRefreshTick(testDeps)).resolves.toEqual({
      disabled: true,
      selected: 0,
      updated: 0,
      failed: 0,
    });
    expect(testDeps.findCandidates).not.toHaveBeenCalled();
    expect(testDeps.fetchProfiles).not.toHaveBeenCalled();
  });

  it('selects the oldest batch, batches shared reads and persists complete snapshots', async () => {
    const testDeps = deps();

    await expect(runSteamRefreshTick(testDeps)).resolves.toEqual({
      disabled: false,
      selected: 2,
      updated: 2,
      failed: 0,
    });
    expect(testDeps.findCandidates).toHaveBeenCalledWith(
      new Date(NOW.getTime() - STEAM_REFRESH_STALE_MS),
      STEAM_REFRESH_BATCH_SIZE,
    );
    expect(testDeps.fetchProfiles).toHaveBeenCalledOnce();
    expect(testDeps.fetchProfiles).toHaveBeenCalledWith(candidates.map((item) => item.steamId64));
    expect(testDeps.fetchBans).toHaveBeenCalledOnce();
    expect(testDeps.fetchOwnedGames).toHaveBeenCalledTimes(2);
    expect(testDeps.saveSnapshot).toHaveBeenCalledTimes(2);

    const firstSnapshot = vi.mocked(testDeps.saveSnapshot).mock.calls[0]?.[1] as
      | SteamRefreshSnapshot
      | undefined;
    expect(firstSnapshot).toMatchObject({
      personaName: 'Alpha',
      vacBanned: false,
      daysSinceLastBan: null,
      ownsSquad: true,
      steamPlaytimeMinutes: 600,
      steamCheckedAt: NOW,
    });
  });

  it('does not save a profile snapshot for an incomplete player, but does mark it attempted (#1026)', async () => {
    const testDeps = deps({
      fetchOwnedGames: vi.fn().mockResolvedValueOnce(owned(600)).mockResolvedValueOnce(null),
    });

    await expect(runSteamRefreshTick(testDeps)).resolves.toEqual({
      disabled: false,
      selected: 2,
      updated: 1,
      failed: 1,
    });
    expect(testDeps.saveSnapshot).toHaveBeenCalledOnce();
    expect(testDeps.saveSnapshot).toHaveBeenCalledWith('player-a', expect.any(Object));
    // player-b failed (missing owned games) — its steamCheckedAt is still
    // touched so it does not permanently sort first in every future batch
    // (findCandidates orders by steamCheckedAt ASC NULLS FIRST). The failure is
    // transient, so it is due again after the short retry delay, not in a week.
    expect(testDeps.markAttempted).toHaveBeenCalledExactlyOnceWith('player-b', RETRY_STAMP);
  });

  it('does not turn an omitted ban response into a false clean record, and marks the omitted player attempted', async () => {
    const testDeps = deps({
      fetchBans: vi
        .fn()
        .mockResolvedValue(new Map([[String(candidateA.steamId64), ban(candidateA.steamId64)]])),
    });

    await expect(runSteamRefreshTick(testDeps)).resolves.toEqual({
      disabled: false,
      selected: 2,
      updated: 1,
      failed: 1,
    });
    expect(testDeps.saveSnapshot).toHaveBeenCalledOnce();
    expect(testDeps.saveSnapshot).toHaveBeenCalledWith('player-a', expect.any(Object));
    expect(testDeps.markAttempted).toHaveBeenCalledExactlyOnceWith('player-b', NOW);
  });

  it('does not reject the whole batch when a single fetchOwnedGames call throws (#1027)', async () => {
    const testDeps = deps({
      fetchOwnedGames: vi
        .fn()
        .mockResolvedValueOnce(owned(600))
        .mockRejectedValueOnce(new Error('ECONNRESET')),
    });

    await expect(runSteamRefreshTick(testDeps)).resolves.toEqual({
      disabled: false,
      selected: 2,
      updated: 1,
      failed: 1,
    });
    expect(testDeps.saveSnapshot).toHaveBeenCalledOnce();
    expect(testDeps.saveSnapshot).toHaveBeenCalledWith('player-a', expect.any(Object));
    expect(testDeps.markAttempted).toHaveBeenCalledExactlyOnceWith('player-b', RETRY_STAMP);
  });

  it('isolates a row the database rejects: the other players are saved and the bad row is stamped', async () => {
    const testDeps = deps({
      fetchOwnedGames: vi.fn().mockResolvedValue(owned(600)),
      saveSnapshot: vi
        .fn()
        .mockRejectedValueOnce(new Error('invalid input syntax'))
        .mockResolvedValue(undefined),
    });

    await expect(runSteamRefreshTick(testDeps)).resolves.toEqual({
      disabled: false,
      selected: 2,
      updated: 1,
      failed: 1,
    });
    expect(testDeps.saveSnapshot).toHaveBeenCalledTimes(2);
    expect(testDeps.saveSnapshot).toHaveBeenLastCalledWith('player-b', expect.any(Object));
    expect(testDeps.markAttempted).toHaveBeenCalledExactlyOnceWith('player-a', NOW);
    expect(testDeps.diag.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'steam_refresh.run_partial' }),
    );
  });

  it('survives markAttempted failing for a failed row', async () => {
    const testDeps = deps({
      fetchOwnedGames: vi.fn().mockResolvedValue(owned(600)),
      saveSnapshot: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined),
      markAttempted: vi.fn().mockRejectedValue(new Error('db down')),
    });

    await expect(runSteamRefreshTick(testDeps)).resolves.toMatchObject({ updated: 1, failed: 1 });
  });

  it('stores a null account creation date when Steam sends an out-of-range timestamp', async () => {
    const testDeps = deps({
      fetchOwnedGames: vi.fn().mockResolvedValue(owned(600)),
      fetchProfiles: vi.fn().mockResolvedValue(
        new Map([
          [String(candidateA.steamId64), { ...profile('Alpha'), createdAt: 9e15 }],
          [String(candidateB.steamId64), profile('Bravo')],
        ]),
      ),
    });

    await expect(runSteamRefreshTick(testDeps)).resolves.toMatchObject({ updated: 2, failed: 0 });
    expect(testDeps.saveSnapshot).toHaveBeenCalledWith(
      'player-a',
      expect.objectContaining({ steamAccountCreatedAt: null }),
    );
  });

  it('fails the tick without writes when a shared batch request fails', async () => {
    const testDeps = deps({ fetchProfiles: vi.fn().mockResolvedValue(null) });

    await expect(runSteamRefreshTick(testDeps)).rejects.toThrow('Steam batch request failed');
    expect(testDeps.saveSnapshot).not.toHaveBeenCalled();
    expect(testDeps.fetchOwnedGames).not.toHaveBeenCalled();
    expect(testDeps.diag.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'steam_refresh.run_failed', severity: 'error' }),
    );
  });

  describe('draining the stale backlog within one tick', () => {
    /** A pool of stale players served `limit` at a time, like the real ordered query. */
    function backlog(total: number) {
      const pending: SteamRefreshCandidate[] = Array.from({ length: total }, (_, index) => ({
        playerId: `player-${index}`,
        steamId64: 76561198100000000n + BigInt(index),
      }));
      return {
        findCandidates: vi.fn(async (_staleBefore: Date, limit: number) =>
          pending.splice(0, limit),
        ),
        fetchProfiles: vi.fn(
          async (ids: readonly bigint[]) =>
            new Map(ids.map((id) => [String(id), profile(`p${id}`)])),
        ),
        fetchBans: vi.fn(
          async (ids: readonly bigint[]) => new Map(ids.map((id) => [String(id), ban(id)])),
        ),
        fetchOwnedGames: vi.fn(async () => owned(60)),
        remaining: () => pending.length,
      };
    }

    it('keeps taking batches until no stale player is left instead of stopping after one', async () => {
      const source = backlog(STEAM_REFRESH_BATCH_SIZE * 3 + 7);
      const testDeps = deps({ ...source });

      const result = await runSteamRefreshTick(testDeps);

      expect(result).toEqual({
        disabled: false,
        selected: STEAM_REFRESH_BATCH_SIZE * 3 + 7,
        updated: STEAM_REFRESH_BATCH_SIZE * 3 + 7,
        failed: 0,
      });
      expect(source.remaining()).toBe(0);
      expect(testDeps.saveSnapshot).toHaveBeenCalledTimes(STEAM_REFRESH_BATCH_SIZE * 3 + 7);
      expect(testDeps.diag.emit).toHaveBeenCalledTimes(1);
    });

    it('caps the batches of one tick', async () => {
      const source = backlog(STEAM_REFRESH_BATCH_SIZE * (STEAM_REFRESH_MAX_BATCHES_PER_TICK + 5));
      const testDeps = deps({ ...source });

      const result = await runSteamRefreshTick(testDeps);

      expect(result.selected).toBe(STEAM_REFRESH_BATCH_SIZE * STEAM_REFRESH_MAX_BATCHES_PER_TICK);
      expect(source.remaining()).toBe(STEAM_REFRESH_BATCH_SIZE * 5);
    });

    it('starts no new batch once the time budget is used', async () => {
      const source = backlog(STEAM_REFRESH_BATCH_SIZE * 5);
      let elapsedMs = 0;
      const testDeps = deps({
        ...source,
        tickBudgetMs: 1_000,
        clock: () => {
          elapsedMs += 600;
          return elapsedMs;
        },
      });

      const result = await runSteamRefreshTick(testDeps);

      expect(result.selected).toBe(STEAM_REFRESH_BATCH_SIZE * 2);
    });

    it('stops after a batch that mostly failed, as a Steam outage or rate limit would cause', async () => {
      const source = backlog(STEAM_REFRESH_BATCH_SIZE * 3);
      const testDeps = deps({ ...source, fetchOwnedGames: vi.fn(async () => null) });

      const result = await runSteamRefreshTick(testDeps);

      expect(result).toMatchObject({
        selected: STEAM_REFRESH_BATCH_SIZE,
        updated: 0,
        failed: STEAM_REFRESH_BATCH_SIZE,
      });
      expect(source.remaining()).toBe(STEAM_REFRESH_BATCH_SIZE * 2);
      expect(testDeps.diag.emit).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'steam_refresh.run_partial' }),
      );
    });

    it('keeps going when a few players of a batch fail', async () => {
      const source = backlog(STEAM_REFRESH_BATCH_SIZE * 2);
      let calls = 0;
      const testDeps = deps({
        ...source,
        fetchOwnedGames: vi.fn(async () => (calls++ % 10 === 0 ? null : owned(60))),
      });

      const result = await runSteamRefreshTick(testDeps);

      expect(result.selected).toBe(STEAM_REFRESH_BATCH_SIZE * 2);
      expect(result.failed).toBe(STEAM_REFRESH_BATCH_SIZE * 2 * 0.1);
    });

    it('fails the tick on a shared request failure in a later batch and keeps the earlier batches', async () => {
      const source = backlog(STEAM_REFRESH_BATCH_SIZE * 2);
      let batches = 0;
      const fetchProfiles = vi.fn(async (ids: readonly bigint[]) => {
        batches += 1;
        return batches === 1 ? source.fetchProfiles(ids) : null;
      });
      const testDeps = deps({ ...source, fetchProfiles });

      await expect(runSteamRefreshTick(testDeps)).rejects.toThrow('Steam batch request failed');

      expect(testDeps.saveSnapshot).toHaveBeenCalledTimes(STEAM_REFRESH_BATCH_SIZE);
      expect(testDeps.diag.emit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'steam_refresh.run_failed',
          payload: { selected: STEAM_REFRESH_BATCH_SIZE * 2, error: 'Steam batch request failed' },
        }),
      );
    });
  });
});

describe('createSteamRefreshDeps batch requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a failed Steam batch as a failure even when one player is cached', async () => {
    // One of two ids is served from Redis and Steam answers 429 for the other. A partial map
    // would let the tick stamp the missing player as unresolvable for the whole stale window.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429 }));
    const cachedProfile = JSON.stringify({
      persona: 'cached',
      avatarUrl: '',
      visibility: 3,
      createdAt: null,
    });
    const cachedBan = JSON.stringify({
      steamId64: String(candidateA.steamId64),
      communityBanned: false,
      vacBanned: false,
      vacBanCount: 0,
      gameBanCount: 0,
      daysSinceLastBan: null,
      economyBan: null,
    });
    const redis = {
      get: vi.fn(async (key: string) => {
        if (key === `steam-profile:${candidateA.steamId64}`) return cachedProfile;
        if (key === `steam-bans:${candidateA.steamId64}`) return cachedBan;
        return null;
      }),
      set: vi.fn(async () => 'OK' as const),
    };
    const deps = createSteamRefreshDeps({} as DatabaseClient, redis, 'test-key');
    const ids = [candidateA.steamId64, candidateB.steamId64];

    expect(await deps.fetchProfiles(ids)).toBeNull();
    expect(await deps.fetchBans(ids)).toBeNull();
  });
});
