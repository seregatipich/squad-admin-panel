import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BACKED_MONTHLY_TABLES,
  ensureDefaultBackedMonthlyPartitions,
  ensureDiagPartitions,
  ensureMonthlyPartitions,
  ensurePlayerSessionPartitions,
  utcDayBound,
} from '../../src/event-partition/index.js';

/** A `postgres.Sql` stand-in that records every statement the worker sends. */
function recordingSql() {
  const statements: string[] = [];
  const sql = Object.assign(
    ((strings: TemplateStringsArray) => {
      statements.push(strings.join('?'));
      return Promise.resolve([]);
    }) as never,
    {
      unsafe: vi.fn(async (text: string) => {
        statements.push(text);
        return [];
      }),
    },
  ) as never;
  return { sql, statements };
}

/** Every `'<literal>'` that follows `FROM (` or `TO (` in a partition DDL statement. */
function partitionBounds(statements: string[]): string[] {
  return statements.flatMap((text) =>
    [...text.matchAll(/(?:FROM|TO) \('([^']+)'\)/g)].map((match) => match[1] as string),
  );
}

describe('partition bounds are explicit UTC timestamps', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 23:30 UTC on the last day of a month: a session in UTC+3 would already be
    // on the next day, and a bare date would resolve to a bound 3 hours off.
    vi.setSystemTime(new Date('2026-07-31T23:30:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('utcDayBound pins the UTC calendar day with a Z offset', () => {
    expect(utcDayBound(new Date('2026-07-31T23:30:00Z'))).toBe('2026-07-31T00:00:00Z');
    expect(utcDayBound(new Date('2026-08-01T00:00:00Z'))).toBe('2026-08-01T00:00:00Z');
  });

  it('daily diagnostic_events partitions', async () => {
    const { sql, statements } = recordingSql();

    await ensureDiagPartitions(sql);

    expect(partitionBounds(statements)).toEqual([
      '2026-07-30T00:00:00Z',
      '2026-07-31T00:00:00Z',
      '2026-07-31T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-08-02T00:00:00Z',
      '2026-08-02T00:00:00Z',
      '2026-08-03T00:00:00Z',
    ]);
  });

  it('monthly events partitions', async () => {
    const { sql, statements } = recordingSql();

    await ensureMonthlyPartitions(sql);

    expect(partitionBounds(statements)).toEqual([
      '2026-07-01T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-09-01T00:00:00Z',
      '2026-09-01T00:00:00Z',
      '2026-10-01T00:00:00Z',
      '2026-10-01T00:00:00Z',
      '2026-11-01T00:00:00Z',
    ]);
  });

  it('monthly player_sessions partitions', async () => {
    const { sql, statements } = recordingSql();

    await ensurePlayerSessionPartitions(sql);

    expect(partitionBounds(statements)).toEqual([
      '2026-07-01T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-09-01T00:00:00Z',
      '2026-09-01T00:00:00Z',
      '2026-10-01T00:00:00Z',
      '2026-10-01T00:00:00Z',
      '2026-11-01T00:00:00Z',
    ]);
  });

  it('default-backed monthly partitions, in both the move and the attach', async () => {
    const { sql, statements } = recordingSql();
    const table = DEFAULT_BACKED_MONTHLY_TABLES[0];
    if (!table) throw new Error('no default-backed table configured');

    await ensureDefaultBackedMonthlyPartitions(sql, table);

    const moveRanges = statements.flatMap((text) =>
      [...text.matchAll(/>= '([^']+)' AND \S+ < '([^']+)'/g)].map((m) => [m[1], m[2]]),
    );
    expect(moveRanges).toEqual([
      ['2026-07-01T00:00:00Z', '2026-08-01T00:00:00Z'],
      ['2026-08-01T00:00:00Z', '2026-09-01T00:00:00Z'],
      ['2026-09-01T00:00:00Z', '2026-10-01T00:00:00Z'],
      ['2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'],
    ]);
    expect(partitionBounds(statements)).toEqual([
      '2026-07-01T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-08-01T00:00:00Z',
      '2026-09-01T00:00:00Z',
      '2026-09-01T00:00:00Z',
      '2026-10-01T00:00:00Z',
      '2026-10-01T00:00:00Z',
      '2026-11-01T00:00:00Z',
    ]);
  });
});
