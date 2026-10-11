import { events, playerReports } from '@squad/db';
import { describe, expect, it, vi } from 'vitest';
import type { ParsedReport } from '../src/parser/report.js';
import { handleReport } from '../src/report/store.js';

/**
 * Atomicity of a new report's row and its `player_report` event. The fake
 * database mimics what matters here: writes made through `transaction` are
 * discarded when the callback throws, writes made outside it are final.
 */

const SERVER_ID = '00000000-0000-7000-8000-000000002601';

const report: ParsedReport = {
  ts: '2026-07-07T19:00:00.000Z',
  tick: 100,
  channel: 'ChatAll',
  reporterEos: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  reporterSteam: null,
  reporterName: 'Reporter One',
  targetRaw: 'BadGuy',
  body: 'is team killing at main',
};

type Table = typeof events | typeof playerReports;

function fakeDatabase(options: { failEventsInsert: () => boolean }) {
  const committed: Array<{ table: Table; row: Record<string, unknown> }> = [];

  const writer = (sink: typeof committed) => ({
    insert: (table: Table) => ({
      values: async (row: Record<string, unknown>) => {
        if (table === events && options.failEventsInsert()) throw new Error('events insert failed');
        sink.push({ table, row });
      },
    }),
  });

  /** Every lookup finds nothing: a first sighting of the line with unresolved players. */
  const select = () => {
    const query = Promise.resolve<unknown[]>([]) as Promise<unknown[]> & Record<string, unknown>;
    for (const step of ['from', 'where', 'orderBy', 'limit']) query[step] = () => query;
    return query;
  };

  const db = {
    ...writer(committed),
    select,
    transaction: async <T>(callback: (tx: ReturnType<typeof writer>) => Promise<T>): Promise<T> => {
      const buffered: typeof committed = [];
      const result = await callback(writer(buffered));
      committed.push(...buffered);
      return result;
    },
  };
  return { db: db as never, committed };
}

const rowsIn = (committed: ReturnType<typeof fakeDatabase>['committed'], table: Table) =>
  committed.filter((write) => write.table === table);

describe('handleReport atomicity', () => {
  // Regression: the report row and its event were two separate writes. A crash
  // between them left the row without an event, and the replay guard (row
  // exists) then skipped the line, so the event was never written.
  it('leaves neither the row nor the event behind when the event write fails', async () => {
    const { db, committed } = fakeDatabase({ failEventsInsert: () => true });

    await expect(handleReport(db, null, { serverId: SERVER_ID, report })).rejects.toThrow(
      'events insert failed',
    );

    expect(committed).toEqual([]);
  });

  it('writes the row and the event together, and the replay of the failed line then succeeds', async () => {
    let failing = true;
    const { db, committed } = fakeDatabase({ failEventsInsert: () => failing });
    const redis = { publish: vi.fn().mockResolvedValue(1), xadd: vi.fn().mockResolvedValue('1-0') };

    await expect(handleReport(db, redis, { serverId: SERVER_ID, report })).rejects.toThrow();
    failing = false;
    const result = await handleReport(db, redis, { serverId: SERVER_ID, report });

    expect(result.deduped).toBe(false);
    expect(rowsIn(committed, playerReports)).toHaveLength(1);
    expect(rowsIn(committed, events)).toHaveLength(1);
    expect(rowsIn(committed, events)[0]?.row).toMatchObject({
      kind: 'player_report',
      correlationId: result.reportId,
    });
  });
});
