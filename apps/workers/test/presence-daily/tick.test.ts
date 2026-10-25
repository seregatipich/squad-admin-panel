import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  recomputeDailyPresence,
  recentPresenceWindow,
  recomputeCoplayWindow,
  recentCoplayWindow,
  recomputeCoplayForAllSessions,
  recomputeServerDailyStats,
} = vi.hoisted(() => ({
  recomputeDailyPresence: vi.fn(),
  recentPresenceWindow: vi.fn(() => ({ fromDay: '2026-07-04', toDay: '2026-07-05' })),
  recomputeCoplayWindow: vi.fn(),
  recentCoplayWindow: vi.fn(() => ({ fromDay: '2026-07-04', toDay: '2026-07-05' })),
  recomputeCoplayForAllSessions: vi.fn(),
  recomputeServerDailyStats: vi.fn(),
}));

vi.mock('@squad/db', () => ({
  recomputeDailyPresence,
  recentPresenceWindow,
  recomputeCoplayWindow,
  recentCoplayWindow,
  recomputeCoplayForAllSessions,
  recomputeServerDailyStats,
}));
vi.mock('pino', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() };
  return { default: vi.fn(() => logger) };
});

import { runCoplayFullRebuild, runPresenceDailyTick } from '../../src/presence-daily/index.js';

describe('runPresenceDailyTick', () => {
  beforeEach(() => {
    recomputeDailyPresence.mockReset();
    recentPresenceWindow.mockClear();
    recomputeCoplayWindow.mockReset();
    recomputeCoplayWindow.mockResolvedValue(0);
    recentCoplayWindow.mockClear();
    recomputeCoplayForAllSessions.mockReset();
    recomputeServerDailyStats.mockReset();
    recomputeServerDailyStats.mockResolvedValue(0);
  });

  it('recomputes the recent window and emits run_ok', async () => {
    recomputeDailyPresence.mockResolvedValue(3);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-07-05T02:00:00.000Z');
    const sql = {} as never;

    await runPresenceDailyTick({ sql, diag, now });

    expect(recentPresenceWindow).toHaveBeenCalledWith(now);
    expect(recomputeDailyPresence).toHaveBeenCalledWith(sql, {
      fromDay: '2026-07-04',
      toDay: '2026-07-05',
      now,
    });
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'presence_daily.run_ok', severity: 'info' }),
    );
  });

  it('also recomputes the recent co-play window and emits coplay.run_ok', async () => {
    recomputeDailyPresence.mockResolvedValue(3);
    recomputeCoplayWindow.mockResolvedValue(7);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-07-05T02:00:00.000Z');
    const sql = {} as never;

    await runPresenceDailyTick({ sql, diag, now });

    expect(recentCoplayWindow).toHaveBeenCalledWith(now);
    expect(recomputeCoplayWindow).toHaveBeenCalledWith(sql, {
      fromDay: '2026-07-04',
      toDay: '2026-07-05',
      now,
    });
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'coplay.run_ok', severity: 'info' }),
    );
  });

  it('rolls up server_daily_stats over the same window and emits server_daily_stats.run_ok', async () => {
    recomputeDailyPresence.mockResolvedValue(3);
    recomputeServerDailyStats.mockResolvedValue(12);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-07-05T02:00:00.000Z');
    const sql = {} as never;

    await runPresenceDailyTick({ sql, diag, now });

    expect(recomputeServerDailyStats).toHaveBeenCalledWith(sql, {
      fromDay: '2026-07-04',
      toDay: '2026-07-05',
      now,
    });
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'server_daily_stats.run_ok',
        severity: 'info',
        payload: expect.objectContaining({ rows: 12 }),
      }),
    );
  });

  it('emits server_daily_stats.run_failed and still recomputes co-play when the rollup throws', async () => {
    recomputeDailyPresence.mockResolvedValue(0);
    recomputeServerDailyStats.mockRejectedValue(new Error('rollup boom'));
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    await runPresenceDailyTick({
      sql: {} as never,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'server_daily_stats.run_failed', severity: 'error' }),
    );
    expect(recomputeCoplayWindow).toHaveBeenCalled();
  });

  it('emits run_failed when the recompute throws', async () => {
    recomputeDailyPresence.mockRejectedValue(new Error('boom'));
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    await runPresenceDailyTick({
      sql: {} as never,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'presence_daily.run_failed', severity: 'error' }),
    );
  });

  it('emits coplay.run_failed when the co-play recompute throws', async () => {
    recomputeDailyPresence.mockResolvedValue(0);
    recomputeCoplayWindow.mockRejectedValue(new Error('coplay boom'));
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    await runPresenceDailyTick({
      sql: {} as never,
      diag,
      now: new Date('2026-07-05T02:00:00.000Z'),
    });

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'coplay.run_failed', severity: 'error' }),
    );
  });
});

describe('runCoplayFullRebuild', () => {
  beforeEach(() => {
    recomputeCoplayForAllSessions.mockReset();
  });

  it('calls the injected rebuild fn and emits coplay.full_rebuild_ok with the row count', async () => {
    recomputeCoplayForAllSessions.mockResolvedValue(1234);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-07-05T02:00:00.000Z');
    const sql = {} as never;

    await runCoplayFullRebuild({ sql, diag, now });

    expect(recomputeCoplayForAllSessions).toHaveBeenCalledWith(sql, now);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'coplay.full_rebuild_ok',
        severity: 'info',
        payload: { rows: 1234 },
      }),
    );
  });

  it('emits coplay.full_rebuild_failed and does not throw when the rebuild fails', async () => {
    recomputeCoplayForAllSessions.mockRejectedValue(new Error('rebuild boom'));
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    await expect(
      runCoplayFullRebuild({ sql: {} as never, diag, now: new Date('2026-07-05T02:00:00.000Z') }),
    ).resolves.toBeUndefined();

    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'coplay.full_rebuild_failed', severity: 'error' }),
    );
  });
});
