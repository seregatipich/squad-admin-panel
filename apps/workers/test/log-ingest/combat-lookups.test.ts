import { describe, expect, it, vi } from 'vitest';
import { CombatLookups } from '../../src/log-ingest/combat/lookups.js';

const SERVER = '018f0000-0000-7000-8000-000000000001';

function rosterRedis(players: unknown[] | null) {
  return {
    get: vi.fn(async () => (players === null ? null : JSON.stringify({ players }))),
  };
}

/** A drizzle-shaped db whose match query resolves to `rows` and counts its executions. */
function matchDb(rows: Array<{ id: string; startedAt: Date; endedAt: Date | null }>) {
  const limit = vi.fn(async () => rows);
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit,
  };
  return { db: { select: () => chain } as never, queries: limit };
}

describe('CombatLookups.roster', () => {
  it('reads the roster once per ttl window and parses it once', async () => {
    let now = 1_000;
    const lookups = new CombatLookups({ rosterTtlMs: 1_500, now: () => now });
    const redis = rosterRedis([{ eos_id: 'a', name: 'Alice', team_id: 1 }]);

    const first = await lookups.roster(redis, SERVER);
    now += 1_499;
    const second = await lookups.roster(redis, SERVER);
    now += 1;
    await lookups.roster(redis, SERVER);

    expect(redis.get).toHaveBeenCalledTimes(2);
    expect(second).toBe(first);
    expect(first.members).toHaveLength(1);
    expect(first.teamIndex.byEos.get('a')).toBe(1);
  });

  it('keeps servers apart', async () => {
    const lookups = new CombatLookups();
    const redis = rosterRedis([]);

    await lookups.roster(redis, SERVER);
    await lookups.roster(redis, '018f0000-0000-7000-8000-000000000002');

    expect(redis.get).toHaveBeenCalledTimes(2);
  });

  it('serves an empty roster when the snapshot is missing, and caches that too', async () => {
    const lookups = new CombatLookups();
    const redis = rosterRedis(null);

    expect((await lookups.roster(redis, SERVER)).members).toEqual([]);
    await lookups.roster(redis, SERVER);

    expect(redis.get).toHaveBeenCalledTimes(1);
  });

  it('does not cache an unreadable roster, so the next line retries', async () => {
    const lookups = new CombatLookups();
    const redis = { get: vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(null) };

    expect((await lookups.roster(redis, SERVER)).members).toEqual([]);
    await lookups.roster(redis, SERVER);

    expect(redis.get).toHaveBeenCalledTimes(2);
  });

  it('reads every time with a zero ttl and works without Redis', async () => {
    const lookups = new CombatLookups({ rosterTtlMs: 0 });
    const redis = rosterRedis([]);

    await lookups.roster(redis, SERVER);
    await lookups.roster(redis, SERVER);
    expect(redis.get).toHaveBeenCalledTimes(2);
    expect((await lookups.roster(null, SERVER)).members).toEqual([]);
  });
});

describe('CombatLookups.matchId', () => {
  const startedAt = new Date('2026-07-05T11:00:00.000Z');
  const at = (seconds: number) => new Date(startedAt.getTime() + seconds * 1000);

  it('queries once for an open match and serves later lines from the cache', async () => {
    const { db, queries } = matchDb([{ id: 'm1', startedAt, endedAt: null }]);
    const lookups = new CombatLookups();

    expect(await lookups.matchId(db, SERVER, at(10))).toBe('m1');
    expect(await lookups.matchId(db, SERVER, at(20))).toBe('m1');

    expect(queries).toHaveBeenCalledTimes(1);
  });

  it('asks again for a line older than the cached match started', async () => {
    const { db, queries } = matchDb([{ id: 'm1', startedAt, endedAt: null }]);
    const lookups = new CombatLookups();
    await lookups.matchId(db, SERVER, at(10));

    await lookups.matchId(db, SERVER, at(-60));

    expect(queries).toHaveBeenCalledTimes(2);
  });

  it('never caches a match that already ended', async () => {
    const { db, queries } = matchDb([{ id: 'm0', startedAt, endedAt: at(100) }]);
    const lookups = new CombatLookups();

    expect(await lookups.matchId(db, SERVER, at(10))).toBe('m0');
    await lookups.matchId(db, SERVER, at(20));

    expect(queries).toHaveBeenCalledTimes(2);
  });

  it('caches the absence of a match for lines that are not older than the one that found none', async () => {
    const { db, queries } = matchDb([]);
    const lookups = new CombatLookups();

    expect(await lookups.matchId(db, SERVER, at(10))).toBeNull();
    expect(await lookups.matchId(db, SERVER, at(20))).toBeNull();
    expect(queries).toHaveBeenCalledTimes(1);
    await lookups.matchId(db, SERVER, at(5));

    expect(queries).toHaveBeenCalledTimes(2);
  });

  it('forgets the cached match when it is invalidated and when its ttl runs out', async () => {
    let now = 0;
    const { db, queries } = matchDb([{ id: 'm1', startedAt, endedAt: null }]);
    const lookups = new CombatLookups({ matchTtlMs: 5_000, now: () => now });
    await lookups.matchId(db, SERVER, at(10));

    lookups.invalidateMatch(SERVER);
    await lookups.matchId(db, SERVER, at(11));
    expect(queries).toHaveBeenCalledTimes(2);

    now += 5_000;
    await lookups.matchId(db, SERVER, at(12));
    expect(queries).toHaveBeenCalledTimes(3);
  });
});
