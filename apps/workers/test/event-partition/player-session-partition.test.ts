import { describe, expect, it, vi } from 'vitest';

/**
 * PRES-1 partitions were created by migration through a fixed calendar month.
 * Once the RCON presence projection started writing them, an unrotated
 * `player_sessions` would begin rejecting inserts on the first day past that
 * window — and match rosters and the dossier are assembled from those rows.
 */
function fakeSql(calls: string[]) {
  return Object.assign(
    ((_strings: TemplateStringsArray, ..._vals: unknown[]) => Promise.resolve([])) as never,
    {
      unsafe: vi.fn(async (text: string) => {
        calls.push(text);
      }),
    },
  ) as never;
}

describe('ensurePlayerSessionPartitions', () => {
  it('creates the current month and three months ahead of player_sessions', async () => {
    const calls: string[] = [];
    const { ensurePlayerSessionPartitions, MONTHS_AHEAD } = await import(
      '../../src/event-partition/index.js'
    );

    await ensurePlayerSessionPartitions(fakeSql(calls));

    const attaches = calls.flatMap((s) => [
      ...s.matchAll(
        /ATTACH PARTITION (player_sessions_\d{4}_\d{2}) FOR VALUES FROM \('(\d{4}-\d{2}-01T00:00:00Z)'\) TO \('(\d{4}-\d{2}-01T00:00:00Z)'\)/g,
      ),
    ]);
    expect(attaches).toHaveLength(MONTHS_AHEAD + 1);
    expect(MONTHS_AHEAD).toBe(3);

    const now = new Date();
    attaches.forEach((attach, offset) => {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const name = `player_sessions_${month.getUTCFullYear()}_${String(month.getUTCMonth() + 1).padStart(2, '0')}`;
      expect(attach[1]).toBe(name);
    });
  });

  it('never drops a player_sessions partition — sessions are lifetime playtime history', async () => {
    const calls: string[] = [];
    const { ensurePlayerSessionPartitions } = await import('../../src/event-partition/index.js');

    await ensurePlayerSessionPartitions(fakeSql(calls));

    expect(calls.filter((s) => s.startsWith('DROP TABLE'))).toHaveLength(0);
  });

  it('is included in the partition tick, so the rotation actually runs in production', async () => {
    const calls: string[] = [];
    const { runPartitionTick } = await import('../../src/event-partition/index.js');
    const diag = { emit: vi.fn(async () => undefined) };

    await runPartitionTick({ sql: fakeSql(calls), diag: diag as never });

    expect(calls.some((s) => s.includes('ATTACH PARTITION player_sessions_'))).toBe(true);
  });
});
