import type { SteamBanInfo, SteamOwnedGames, SteamProfile } from '@squad/steam-api';
import { describe, expect, it, vi } from 'vitest';
import {
  runSteamRefreshTick,
  STEAM_REFRESH_BATCH_SIZE,
  STEAM_REFRESH_RETRY_MS,
  STEAM_REFRESH_STALE_MS,
  type SteamRefreshCandidate,
  type SteamRefreshSnapshot,
  type SteamRefreshTickDeps,
} from '../src/tick.js';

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
});
