import { randomUUID } from 'node:crypto';
import { createDatabaseClient, players } from '@squad/db';
import { eq, inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createSteamRefreshDeps,
  STEAM_REFRESH_STALE_MS,
  type SteamRefreshSnapshot,
} from '../../src/steam-refresh/tick.js';

const db = createDatabaseClient(process.env.DATABASE_URL ?? 'postgres://unused/unused');
const redis = { get: async () => null, set: async () => 'OK' } as unknown as Pick<
  Redis,
  'get' | 'set'
>;

const NOW = new Date('2026-07-28T00:00:00.000Z');
const STALE_BEFORE = new Date(NOW.getTime() - STEAM_REFRESH_STALE_MS);
const DAY_MS = 24 * 60 * 60 * 1000;

function testPlayer(steamId64: bigint | null, steamCheckedAt: Date | null) {
  return {
    id: randomUUID(),
    steamId64,
    steamCheckedAt,
    canonicalName: `steam-refresh-${steamId64}`,
    canonicalNameNormalized: `steam-refresh-${steamId64}`,
  };
}

const NEVER_CHECKED = testPlayer(76561198920001001n, null);
const OLDEST = testPlayer(76561198920001002n, new Date(STALE_BEFORE.getTime() - 30 * DAY_MS));
const STALE = testPlayer(76561198920001003n, new Date(STALE_BEFORE.getTime() - DAY_MS));
const FRESH = testPlayer(76561198920001004n, new Date(STALE_BEFORE.getTime() + DAY_MS));
const NO_STEAM_ID = testPlayer(null, null);
const ALL = [NEVER_CHECKED, OLDEST, STALE, FRESH, NO_STEAM_ID];
const MINE = new Set<string>(ALL.map((row) => row.id));

beforeAll(async () => {
  await db.insert(players).values(ALL);
});

afterAll(async () => {
  await db.delete(players).where(
    inArray(
      players.id,
      ALL.map((row) => row.id),
    ),
  );
  await db.$client.end();
});

describeIfDb('createSteamRefreshDeps against Postgres', () => {
  const deps = createSteamRefreshDeps(db, redis, 'test-key');

  /** The rows of this suite among the candidates, in the order the query returned them. */
  async function myCandidates(limit: number): Promise<string[]> {
    const candidates = await deps.findCandidates(STALE_BEFORE, limit);
    return candidates.map((candidate) => candidate.playerId).filter((id) => MINE.has(id));
  }

  it('selects never-checked and stale players, never-checked first and then oldest first', async () => {
    expect(await myCandidates(100_000)).toEqual([NEVER_CHECKED.id, OLDEST.id, STALE.id]);
  });

  it('excludes a player checked after the cutoff and one without a Steam id', async () => {
    const mine = await myCandidates(100_000);
    expect(mine).not.toContain(FRESH.id);
    expect(mine).not.toContain(NO_STEAM_ID.id);
  });

  it('returns the steam id as a bigint', async () => {
    const candidates = await deps.findCandidates(STALE_BEFORE, 100_000);
    const stale = candidates.find((candidate) => candidate.playerId === STALE.id);
    expect(stale?.steamId64).toBe(STALE.steamId64);
  });

  it('applies the limit to the ordered result', async () => {
    const all = await deps.findCandidates(STALE_BEFORE, 100_000);
    const limited = await deps.findCandidates(STALE_BEFORE, 2);
    expect(limited).toHaveLength(2);
    expect(limited).toEqual(all.slice(0, 2));
  });

  it('saveSnapshot writes the profile columns and steamCheckedAt of that player only', async () => {
    const snapshot: SteamRefreshSnapshot = {
      avatarUrl: 'https://cdn.example/a.jpg',
      personaName: 'Alpha',
      profileVisibility: 3,
      steamAccountCreatedAt: new Date('2015-01-01T00:00:00.000Z'),
      vacBanned: true,
      vacBanCount: 1,
      gameBanCount: 2,
      daysSinceLastBan: 40,
      ownsSquad: true,
      steamPlaytimeMinutes: 600,
      steamCheckedAt: NOW,
    };

    await deps.saveSnapshot(OLDEST.id, snapshot);

    const [saved] = await db.select().from(players).where(eq(players.id, OLDEST.id));
    expect(saved).toMatchObject(snapshot);
    const [untouched] = await db.select().from(players).where(eq(players.id, STALE.id));
    expect(untouched?.steamCheckedAt).toEqual(STALE.steamCheckedAt);
    expect(untouched?.personaName).toBeNull();
    expect(await myCandidates(100_000)).toEqual([NEVER_CHECKED.id, STALE.id]);
  });

  it('markAttempted stamps steamCheckedAt without touching profile data, so the player stops sorting first', async () => {
    await deps.markAttempted(NEVER_CHECKED.id, NOW);

    const [stamped] = await db.select().from(players).where(eq(players.id, NEVER_CHECKED.id));
    expect(stamped?.steamCheckedAt).toEqual(NOW);
    expect(stamped?.personaName).toBeNull();
    expect(await myCandidates(100_000)).toEqual([STALE.id]);
  });
});
