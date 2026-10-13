import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  backfillMonths,
  loadActiveSeasonTarget,
  periodsToRecompute,
  recomputeBonusAccruals,
  recomputeLeaderboardPeriods,
} = vi.hoisted(() => ({
  backfillMonths: vi.fn(),
  loadActiveSeasonTarget: vi.fn(),
  periodsToRecompute: vi.fn(() => [
    { periodType: 'day', periodStart: '2026-07-05' },
    { periodType: 'week', periodStart: '2026-06-29' },
  ]),
  recomputeBonusAccruals: vi.fn(),
  recomputeLeaderboardPeriods: vi.fn(),
}));

vi.mock('@squad/db', () => ({
  backfillMonths,
  loadActiveSeasonTarget,
  periodsToRecompute,
  recomputeBonusAccruals,
  recomputeLeaderboardPeriods,
}));
vi.mock('ioredis', () => ({ default: vi.fn(() => ({ on: vi.fn(), quit: vi.fn() })) }));
vi.mock('@squad/shared-config', () => ({ startHeartbeat: vi.fn(() => vi.fn()) }));
vi.mock('@squad/diag', () => ({ createDiag: vi.fn(() => ({ emit: vi.fn() })) }));
vi.mock('postgres', () => ({ default: vi.fn(() => ({})) }));
vi.mock('pino', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() };
  return { default: vi.fn(() => logger) };
});

import {
  invalidateLeaderboardCache,
  resolveBackfillMonths,
  resolveTickIntervalMs,
  runLeaderboardAggregatorTick,
  runStartupBackfill,
} from '../../src/leaderboard-aggregator/index.js';

describe('runLeaderboardAggregatorTick', () => {
  beforeEach(() => {
    recomputeLeaderboardPeriods.mockReset();
    recomputeBonusAccruals.mockReset();
    recomputeBonusAccruals.mockResolvedValue(0);
    loadActiveSeasonTarget.mockReset();
    loadActiveSeasonTarget.mockResolvedValue(null);
    periodsToRecompute.mockClear();
  });

  it('recomputes the unbounded alltime period at most once per hour (#1108)', async () => {
    const withAlltime = () => [
      { periodType: 'day', periodStart: '2026-07-05' },
      { periodType: 'alltime', periodStart: '1970-01-01' },
    ];
    periodsToRecompute
      .mockReturnValueOnce(withAlltime())
      .mockReturnValueOnce(withAlltime())
      .mockReturnValueOnce(withAlltime());
    recomputeLeaderboardPeriods.mockResolvedValue(1);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const alltimeState = { lastRecomputedAtMs: null as number | null };
    const sql = {} as never;
    const at = (iso: string) => ({ sql, diag, alltimeState, now: new Date(iso) });

    await runLeaderboardAggregatorTick(at('2026-07-05T02:00:00.000Z'));
    await runLeaderboardAggregatorTick(at('2026-07-05T02:15:00.000Z'));
    await runLeaderboardAggregatorTick(at('2026-07-05T03:00:00.000Z'));

    const typesPerCall = recomputeLeaderboardPeriods.mock.calls.map((call) =>
      (call[1] as Array<{ periodType: string }>).map((p) => p.periodType),
    );
    expect(typesPerCall).toEqual([['day', 'alltime'], ['day'], ['day', 'alltime']]);
  });

  it('recomputes the current periods, invalidates cache and emits run_ok', async () => {
    recomputeLeaderboardPeriods.mockResolvedValue(7);
    const invalidateCache = vi.fn().mockResolvedValue(3);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-07-05T02:00:00.000Z');
    const sql = {} as never;

    await runLeaderboardAggregatorTick({ sql, diag, invalidateCache, now });

    expect(periodsToRecompute).toHaveBeenCalledWith(now);
    expect(recomputeLeaderboardPeriods).toHaveBeenCalledWith(sql, [
      { periodType: 'day', periodStart: '2026-07-05' },
      { periodType: 'week', periodStart: '2026-06-29' },
    ]);
    expect(invalidateCache).toHaveBeenCalledOnce();
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.run_ok', severity: 'info' }),
    );
  });

  it('skips cache invalidation when no invalidator is provided', async () => {
    recomputeLeaderboardPeriods.mockResolvedValue(0);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    await runLeaderboardAggregatorTick({
      sql: {} as never,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.run_ok' }),
    );
  });

  it('recomputes the bonus accrual window and folds its count into run_ok (ECON-5)', async () => {
    recomputeLeaderboardPeriods.mockResolvedValue(5);
    recomputeBonusAccruals.mockResolvedValue(11);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-07-05T02:00:00.000Z');
    const sql = {} as never;

    await runLeaderboardAggregatorTick({ sql, diag, now });

    expect(recomputeBonusAccruals).toHaveBeenCalledWith(sql, now);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'leaderboard_aggregator.run_ok',
        payload: expect.objectContaining({ bonusAccrualRows: 11 }),
      }),
    );
  });

  it('keeps the tick alive and emits run_ok when the bonus accrual recompute fails', async () => {
    recomputeLeaderboardPeriods.mockResolvedValue(5);
    recomputeBonusAccruals.mockRejectedValue(new Error('accruals boom'));
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    await runLeaderboardAggregatorTick({
      sql: {} as never,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'leaderboard_aggregator.bonus_accruals_failed',
        severity: 'error',
      }),
    );
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.run_ok', severity: 'info' }),
    );
    expect(diag.emit).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.run_failed' }),
    );
  });

  // LEAD-7 (#178). periodsToRecompute is pure and never emits a season, so the
  // tick appends the season descriptor itself after resolving the active season.
  it('appends the active season with its explicit window (LEAD-7)', async () => {
    recomputeLeaderboardPeriods.mockResolvedValue(9);
    loadActiveSeasonTarget.mockResolvedValue({
      id: 'season-1',
      name: 'Summer 2026',
      periodType: 'season',
      periodStart: '2026-06-10',
      range: { fromDay: '2026-06-10', toDay: '2026-07-20' },
    });
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-07-05T02:00:00.000Z');
    const sql = {} as never;

    await runLeaderboardAggregatorTick({ sql, diag, now });

    expect(loadActiveSeasonTarget).toHaveBeenCalledWith(sql);
    expect(recomputeLeaderboardPeriods).toHaveBeenCalledWith(sql, [
      { periodType: 'day', periodStart: '2026-07-05' },
      { periodType: 'week', periodStart: '2026-06-29' },
      {
        periodType: 'season',
        periodStart: '2026-06-10',
        range: { fromDay: '2026-06-10', toDay: '2026-07-20' },
      },
    ]);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'leaderboard_aggregator.run_ok',
        payload: expect.objectContaining({ season: 'Summer 2026' }),
      }),
    );
  });

  it('recomputes only the derived periods when no season is active', async () => {
    recomputeLeaderboardPeriods.mockResolvedValue(4);
    loadActiveSeasonTarget.mockResolvedValue(null);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const sql = {} as never;

    await runLeaderboardAggregatorTick({
      sql,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(recomputeLeaderboardPeriods).toHaveBeenCalledWith(sql, [
      { periodType: 'day', periodStart: '2026-07-05' },
      { periodType: 'week', periodStart: '2026-06-29' },
    ]);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'leaderboard_aggregator.run_ok',
        payload: expect.objectContaining({ season: null }),
      }),
    );
  });

  // A finalized or closed season is not returned by loadActiveSeasonTarget, so
  // the tick simply never recomputes it — that is what makes finalisation stick.
  it('keeps the tick alive and still recomputes when the season lookup fails', async () => {
    recomputeLeaderboardPeriods.mockResolvedValue(4);
    loadActiveSeasonTarget.mockRejectedValue(new Error('season boom'));
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const sql = {} as never;

    await runLeaderboardAggregatorTick({
      sql,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'leaderboard_aggregator.season_window_failed',
        severity: 'error',
      }),
    );
    expect(recomputeLeaderboardPeriods).toHaveBeenCalledWith(sql, [
      { periodType: 'day', periodStart: '2026-07-05' },
      { periodType: 'week', periodStart: '2026-06-29' },
    ]);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.run_ok', severity: 'info' }),
    );
    expect(diag.emit).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.run_failed' }),
    );
  });

  it('emits run_failed when the recompute throws', async () => {
    recomputeLeaderboardPeriods.mockRejectedValue(new Error('boom'));
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    await runLeaderboardAggregatorTick({
      sql: {} as never,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.run_failed', severity: 'error' }),
    );
  });
});

describe('interval and backfill configuration (DOSSIER-4)', () => {
  beforeEach(() => {
    backfillMonths.mockReset();
  });

  it('respects LEADERBOARD_AGGREGATOR_INTERVAL_MS', () => {
    expect(resolveTickIntervalMs({ LEADERBOARD_AGGREGATOR_INTERVAL_MS: '60000' })).toBe(60_000);
    expect(resolveTickIntervalMs({})).toBe(15 * 60 * 1000);
    expect(resolveTickIntervalMs({ LEADERBOARD_AGGREGATOR_INTERVAL_MS: 'not-a-number' })).toBe(
      15 * 60 * 1000,
    );
    expect(resolveTickIntervalMs({ LEADERBOARD_AGGREGATOR_INTERVAL_MS: '-5' })).toBe(
      15 * 60 * 1000,
    );
  });

  it('rejects an interval too large for a timer, which setInterval would run every millisecond', () => {
    expect(resolveTickIntervalMs({ LEADERBOARD_AGGREGATOR_INTERVAL_MS: '2147483647' })).toBe(
      2_147_483_647,
    );
    expect(resolveTickIntervalMs({ LEADERBOARD_AGGREGATOR_INTERVAL_MS: '2147483648' })).toBe(
      15 * 60 * 1000,
    );
    expect(resolveTickIntervalMs({ LEADERBOARD_AGGREGATOR_INTERVAL_MS: '1e12' })).toBe(
      15 * 60 * 1000,
    );
  });

  it('parses LEADERBOARD_BACKFILL_MONTHS with a disabled default', () => {
    expect(resolveBackfillMonths({})).toBe(0);
    expect(resolveBackfillMonths({ LEADERBOARD_BACKFILL_MONTHS: '0' })).toBe(0);
    expect(resolveBackfillMonths({ LEADERBOARD_BACKFILL_MONTHS: '6' })).toBe(6);
    expect(resolveBackfillMonths({ LEADERBOARD_BACKFILL_MONTHS: 'junk' })).toBe(0);
    expect(resolveBackfillMonths({ LEADERBOARD_BACKFILL_MONTHS: '-2' })).toBe(0);
  });

  it('runs backfill only when LEADERBOARD_BACKFILL_MONTHS > 0', async () => {
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const sql = {} as never;
    backfillMonths.mockResolvedValue(42);

    expect(await runStartupBackfill({ sql, diag }, 0)).toBe(0);
    expect(backfillMonths).not.toHaveBeenCalled();
    expect(diag.emit).not.toHaveBeenCalled();

    expect(await runStartupBackfill({ sql, diag }, 3)).toBe(42);
    expect(backfillMonths).toHaveBeenCalledWith(sql, 3);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'leaderboard_aggregator.backfill_ok', severity: 'info' }),
    );
  });

  it('emits backfill_failed without throwing when the backfill errors', async () => {
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    backfillMonths.mockRejectedValue(new Error('boom'));

    expect(await runStartupBackfill({ sql: {} as never, diag }, 2)).toBe(0);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'leaderboard_aggregator.backfill_failed',
        severity: 'error',
      }),
    );
  });
});

describe('invalidateLeaderboardCache', () => {
  it('unlinks each scanned batch as it arrives and counts every key', async () => {
    const batches = [['leaderboard:a', 'leaderboard:b'], ['leaderboard:c']];
    const unlink = vi.fn(async (...keys: string[]) => keys.length);
    const redis = {
      scanStream: vi.fn(() =>
        (async function* () {
          for (const batch of batches) yield batch;
        })(),
      ),
      unlink,
    };

    // biome-ignore lint/suspicious/noExplicitAny: stub exposes only scanStream/unlink
    const removed = await invalidateLeaderboardCache(redis as any);

    expect(removed).toBe(3);
    expect(unlink.mock.calls).toEqual([['leaderboard:a', 'leaderboard:b'], ['leaderboard:c']]);
  });

  it('does not unlink anything when no keys match', async () => {
    const unlink = vi.fn();
    const redis = {
      scanStream: vi.fn(() =>
        (async function* () {
          yield [];
        })(),
      ),
      unlink,
    };

    // biome-ignore lint/suspicious/noExplicitAny: stub exposes only scanStream/unlink
    expect(await invalidateLeaderboardCache(redis as any)).toBe(0);
    expect(unlink).not.toHaveBeenCalled();
  });
});
