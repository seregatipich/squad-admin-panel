import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  LOG_LOST_SWEEP_INTERVAL_MS,
  scheduleLogLostSweep,
} from '../../src/log-ingest/match/log-lost.js';

const CLOSED = { matchId: '019dbaa5-1234-7abc-8def-0123456789ab', serverId: 'server-1' };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it('sweeps at start and every interval, reports closed rounds and survives a failing sweep', async () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const onClosed = vi.fn();
  const sweep = vi
    .fn()
    .mockResolvedValueOnce([CLOSED])
    .mockRejectedValueOnce(new Error('db down'))
    .mockResolvedValue([]);

  const stop = scheduleLogLostSweep({ sweep, log, onClosed });
  await vi.advanceTimersByTimeAsync(0);
  expect(sweep).toHaveBeenCalledTimes(1);
  expect(onClosed).toHaveBeenCalledExactlyOnceWith([CLOSED]);
  expect(log.warn).toHaveBeenCalledExactlyOnceWith(
    { closed: 1, matches: [CLOSED] },
    expect.stringContaining('log_lost'),
  );

  await vi.advanceTimersByTimeAsync(LOG_LOST_SWEEP_INTERVAL_MS);
  expect(sweep).toHaveBeenCalledTimes(2);
  expect(log.error).toHaveBeenCalledExactlyOnceWith(
    { err: 'db down' },
    expect.stringContaining('failed'),
  );

  await vi.advanceTimersByTimeAsync(LOG_LOST_SWEEP_INTERVAL_MS);
  expect(sweep).toHaveBeenCalledTimes(3);
  expect(onClosed).toHaveBeenCalledTimes(1);

  stop();
  await vi.advanceTimersByTimeAsync(LOG_LOST_SWEEP_INTERVAL_MS * 2);
  expect(sweep).toHaveBeenCalledTimes(3);
});

it('does not start a sweep while the previous one is still running', async () => {
  let finish: (rows: []) => void = () => undefined;
  const sweep = vi.fn().mockReturnValue(
    new Promise<[]>((resolve) => {
      finish = resolve;
    }),
  );
  const stop = scheduleLogLostSweep({
    sweep,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    onClosed: vi.fn(),
  });

  await vi.advanceTimersByTimeAsync(LOG_LOST_SWEEP_INTERVAL_MS * 3);
  expect(sweep).toHaveBeenCalledTimes(1);

  finish([]);
  await vi.advanceTimersByTimeAsync(LOG_LOST_SWEEP_INTERVAL_MS);
  expect(sweep).toHaveBeenCalledTimes(2);
  stop();
});
