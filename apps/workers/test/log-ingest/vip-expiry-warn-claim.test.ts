import type { EventEnvelope } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { handleVipExpiryWarnConnect } from '../../src/log-ingest/vip-expiry/warn.js';

/**
 * The pending rows are claimed with one `UPDATE … RETURNING` before the warning
 * is sent. The race itself (two connects, one warning) is covered against a
 * real database in vip-expiry-warn.test.ts; these tests pin the claim/release
 * sequence without one.
 */

const SERVER_ID = '00000000-0000-7000-8000-000000002701';
const PLAYER_ID = '00000000-0000-7000-8000-000000002702';

function connectEvent(): EventEnvelope {
  return {
    event_id: '00000000-0000-7000-8000-000000002703',
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: null,
    correlation_id: null,
    payload: { steam_id64: '76561198100027001', eos_id: null, name: 'Vip', ip: null },
  };
}

/** A query builder whose steps return itself and which resolves to `rows` when awaited. */
function query(rows: unknown[]) {
  const builder = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
  for (const step of ['from', 'where', 'limit', 'orderBy']) builder[step] = () => builder;
  return builder;
}

function makeDb(options: {
  claimed: Array<{ id: string; windowDays: number }>;
  warnEnabled?: boolean;
}) {
  const reads = [[{ id: PLAYER_ID }], [{ enabled: options.warnEnabled ?? true }]];
  const updates: Array<Record<string, unknown>> = [];
  const db = {
    select: () => query(reads.shift() ?? []),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updates.push(values);
        const where = Promise.resolve<unknown[]>([]) as Promise<unknown[]> &
          Record<string, unknown>;
        where.returning = () => Promise.resolve(options.claimed);
        return { where: () => where };
      },
    }),
  };
  return { db: db as never, updates };
}

describe('handleVipExpiryWarnConnect claim', () => {
  it('warns with the smallest claimed window and stamps every claimed row', async () => {
    const { db, updates } = makeDb({
      claimed: [
        { id: 'a', windowDays: 7 },
        { id: 'b', windowDays: 1 },
      ],
    });
    const redis = { xadd: vi.fn().mockResolvedValue('1-0') };

    const result = await handleVipExpiryWarnConnect(db, redis as never, {
      serverId: SERVER_ID,
      event: connectEvent(),
    });

    expect(result).toEqual({ outcome: 'warned', windowDays: 1, stamped: 2 });
    expect(redis.xadd).toHaveBeenCalledTimes(1);
    expect(redis.xadd.mock.calls[0]?.join(' ')).toContain('VIP истекает через 1 дн.');
    expect(updates).toEqual([{ queuedAt: expect.any(Date) }]);
  });

  it('sends nothing when another connect already claimed the rows', async () => {
    const { db } = makeDb({ claimed: [] });
    const redis = { xadd: vi.fn() };

    const result = await handleVipExpiryWarnConnect(db, redis as never, {
      serverId: SERVER_ID,
      event: connectEvent(),
    });

    expect(result).toEqual({ outcome: 'no_pending' });
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('stamps without warning when in-game warnings are disabled', async () => {
    const { db } = makeDb({ claimed: [{ id: 'a', windowDays: 3 }], warnEnabled: false });
    const redis = { xadd: vi.fn() };

    const result = await handleVipExpiryWarnConnect(db, redis as never, {
      serverId: SERVER_ID,
      event: connectEvent(),
    });

    expect(result).toEqual({ outcome: 'warn_disabled', stamped: 1 });
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('gives the rows back when the warning could not be queued, so the next connect retries', async () => {
    const { db, updates } = makeDb({ claimed: [{ id: 'a', windowDays: 3 }] });
    const redis = { xadd: vi.fn().mockRejectedValue(new Error('redis down')) };

    await expect(
      handleVipExpiryWarnConnect(db, redis as never, {
        serverId: SERVER_ID,
        event: connectEvent(),
      }),
    ).rejects.toThrow('not delivered to the game: enqueue_failed');

    expect(updates).toEqual([{ queuedAt: expect.any(Date) }, { queuedAt: null }]);
  });
});
