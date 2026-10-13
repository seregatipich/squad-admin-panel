import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import postgres from 'postgres';
import { afterAll, expect, it, vi } from 'vitest';
import {
  describeIfDb,
  describeIfDbAndRedis,
} from '../../../../packages/db/test/helpers/describe-if.js';
import { flushBatch } from '../../src/diag-flush/index.js';

const DATABASE_URL = process.env.DATABASE_URL;
const sql = DATABASE_URL ? postgres(DATABASE_URL, { max: 1 }) : null;

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

function entry(id: string, ts: string): string[] {
  return [
    'id',
    id,
    'ts',
    ts,
    'component',
    'diag-flush-test',
    'severity',
    'info',
    'kind',
    'test.poison',
    'message',
    'integration',
  ];
}

describeIfDb('flushBatch against Postgres (#872)', () => {
  it('stores the good rows of a batch that holds a row with no partition', async () => {
    if (!sql) throw new Error('database not configured');
    const good = [randomUUID(), randomUUID()];
    const orphan = randomUUID();
    const now = new Date().toISOString();
    const xack = vi.fn().mockResolvedValue(3);
    const xdel = vi.fn().mockResolvedValue(3);

    await flushBatch({
      sql,
      redis: { xack, xdel } as never,
      group: 'g',
      stream: 'diag:queue',
      entries: [
        ['1-0', entry(good[0] as string, now)],
        // Long before any partition exists (e.g. an event buffered through a long outage).
        ['1-1', entry(orphan, '2001-01-01T00:00:00Z')],
        ['1-2', entry(good[1] as string, now)],
      ],
    });

    const rows = await sql<{ id: string }[]>`
      SELECT id FROM diagnostic_events WHERE id IN ${sql([...good, orphan])}`;
    expect(rows.map((row) => row.id).sort()).toEqual([...good].sort());
    expect(xack).toHaveBeenCalledWith('diag:queue', 'g', '1-0', '1-1', '1-2');
  });
});

describeIfDbAndRedis('flushBatch against a real Redis stream', () => {
  const redisUrl = process.env.REDIS_URL;

  it('deletes flushed entries from the stream but keeps unread ones (at-least-once preserved)', async () => {
    if (!sql || !redisUrl) throw new Error('database or redis not configured');
    const redis = new Redis(redisUrl);
    const stream = `diag:queue:test:${randomUUID()}`;
    const group = 'g';
    try {
      await redis.xgroup('CREATE', stream, group, '$', 'MKSTREAM');
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      const now = new Date().toISOString();
      for (const id of ids) await redis.xadd(stream, '*', ...entry(id, now));

      const read = (await redis.xreadgroup(
        'GROUP',
        group,
        'c',
        'COUNT',
        2,
        'STREAMS',
        stream,
        '>',
      )) as [string, [string, string[]][]][];
      const flushed = read[0]?.[1] ?? [];
      expect(flushed).toHaveLength(2);

      await flushBatch({ sql, redis, group, stream, entries: flushed });

      expect(await redis.xlen(stream)).toBe(1);
      const pending = (await redis.xpending(stream, group)) as [number, ...unknown[]];
      expect(pending[0]).toBe(0);
      const rest = (await redis.xreadgroup('GROUP', group, 'c', 'STREAMS', stream, '>')) as [
        string,
        [string, string[]][],
      ][];
      expect(rest[0]?.[1]).toHaveLength(1);
    } finally {
      await redis.del(stream);
      redis.disconnect();
    }
  });

  it('keeps the entries when the Postgres insert fails (nothing acked, nothing deleted)', async () => {
    if (!redisUrl) throw new Error('redis not configured');
    const redis = new Redis(redisUrl);
    const stream = `diag:queue:test:${randomUUID()}`;
    const group = 'g';
    const brokenSql = { unsafe: vi.fn().mockRejectedValue(new Error('connection refused')) };
    try {
      await redis.xgroup('CREATE', stream, group, '$', 'MKSTREAM');
      await redis.xadd(stream, '*', ...entry(randomUUID(), new Date().toISOString()));
      const read = (await redis.xreadgroup('GROUP', group, 'c', 'STREAMS', stream, '>')) as [
        string,
        [string, string[]][],
      ][];

      await expect(
        flushBatch({ sql: brokenSql as never, redis, group, stream, entries: read[0]?.[1] ?? [] }),
      ).rejects.toThrow('connection refused');

      expect(await redis.xlen(stream)).toBe(1);
      const pending = (await redis.xpending(stream, group)) as [number, ...unknown[]];
      expect(pending[0]).toBe(1);
    } finally {
      await redis.del(stream);
      redis.disconnect();
    }
  });
});
