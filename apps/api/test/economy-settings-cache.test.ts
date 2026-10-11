import type { DatabaseClient } from '@squad/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ECONOMY_SETTINGS_TTL_MS,
  invalidateEconomySettingsCache,
  loadEconomySettings,
} from '../src/lib/economy-settings.js';

type Rows = Promise<unknown[]>;

/** A db whose `select().from().limit()` chain runs `query` once per execution. */
function dbRunning(query: () => Rows): DatabaseClient {
  return {
    select: () => ({
      from: () => ({
        limit: () => ({
          // biome-ignore lint/suspicious/noThenProperty: mirrors drizzle's awaitable query builder.
          then: (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown) =>
            query().then(resolve, reject),
        }),
      }),
    }),
  } as unknown as DatabaseClient;
}

function fakeDb(rows: unknown[]) {
  const run = vi.fn(async () => rows);
  return { db: dbRunning(run), run };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('loadEconomySettings', () => {
  it('reads the table once for parallel and repeated calls inside the TTL', async () => {
    const { db, run } = fakeDb([{ economyEnabled: true }]);

    await Promise.all(Array.from({ length: 10 }, () => loadEconomySettings(db)));
    await loadEconomySettings(db);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reads again once the TTL has passed', async () => {
    vi.useFakeTimers();
    const { db, run } = fakeDb([{ economyEnabled: true }]);

    await loadEconomySettings(db);
    vi.advanceTimersByTime(ECONOMY_SETTINGS_TTL_MS + 1);
    await loadEconomySettings(db);

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('reads again after an invalidation', async () => {
    const { db, run } = fakeDb([{ economyEnabled: true }]);

    await loadEconomySettings(db);
    invalidateEconomySettingsCache(db);
    await loadEconomySettings(db);

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('returns null while the singleton row does not exist', async () => {
    const { db } = fakeDb([]);
    expect(await loadEconomySettings(db)).toBeNull();
  });

  it('keeps separate entries per database client', async () => {
    const first = fakeDb([{ economyEnabled: true }]);
    const second = fakeDb([{ economyEnabled: false }]);

    expect(await loadEconomySettings(first.db)).toMatchObject({ economyEnabled: true });
    expect(await loadEconomySettings(second.db)).toMatchObject({ economyEnabled: false });
  });

  it('does not serve a failed read again', async () => {
    const run = vi
      .fn<() => Rows>()
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce([]);
    const db = dbRunning(run);

    await expect(loadEconomySettings(db)).rejects.toThrow('connection reset');
    await expect(loadEconomySettings(db)).resolves.toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
