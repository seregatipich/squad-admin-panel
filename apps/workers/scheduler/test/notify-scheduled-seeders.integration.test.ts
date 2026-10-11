import { randomUUID } from 'node:crypto';
import { auditLog, createDatabaseClient, events, servers } from '@squad/db';
import { serverSettings } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { scheduledSeedCallClaimKey } from '../src/deps/seed-schedule.js';
import { notifyScheduledSeeders } from '../src/deps.js';
import type { SeedScheduleEntry } from '../src/seed-schedule-tick.js';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

const serverId = randomUUID();
const misconfiguredServerId = randomUUID();

function makeEntry(overrides: Partial<SeedScheduleEntry> = {}): SeedScheduleEntry {
  return {
    id: randomUUID(),
    serverId,
    startsAt: new Date('2026-01-01T00:00:00.000Z'),
    seedLayer: 'Sumari_Seed_v1',
    broadcastText: null,
    notifyMinutesBefore: 10,
    recurrence: null,
    lastExecutedAt: null,
    createdAt: new Date('2025-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeRedis() {
  const store = new Map<string, string>();
  const fake = {
    set: vi.fn(async (key: string, value: string, ..._rest: unknown[]): Promise<'OK' | null> => {
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    del: vi.fn(async (...keys: string[]) => {
      let count = 0;
      for (const key of keys) if (store.delete(key)) count++;
      return count;
    }),
    xadd: vi.fn().mockResolvedValue('0-1'),
    publish: vi.fn().mockResolvedValue(0),
    has: (key: string) => store.has(key),
  };
  return fake as unknown as typeof fake & Pick<Redis, 'del' | 'publish' | 'set' | 'xadd'>;
}

beforeAll(async () => {
  if (!db) return;
  await db.insert(servers).values([
    { id: serverId, displayName: 'Seed notify server', slug: `seed-notify-${serverId}` },
    {
      id: misconfiguredServerId,
      displayName: 'Seed notify — no settings',
      slug: `seed-notify-nosettings-${misconfiguredServerId}`,
    },
  ]);
  await db.insert(serverSettings).values({
    serverId,
    installPath: '/srv/squad',
    gamePort: 7787,
    queryPort: 27165,
    beaconPort: 15000,
    rconPort: 21114,
  });
});

afterAll(async () => {
  if (!db) return;
  await db.delete(events).where(eq(events.serverId, serverId));
  await db.delete(serverSettings).where(eq(serverSettings.serverId, serverId));
  await db.delete(servers).where(eq(servers.id, serverId));
  await db.delete(servers).where(eq(servers.id, misconfiguredServerId));
  await db.$client.end();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describeIfDb('notifyScheduledSeeders (#1003)', () => {
  it('does not claim the cooldown when the server has no serverSettings row', async () => {
    if (!db) throw new Error('database not configured');
    const redis = makeRedis();
    const bridge = { hostInfo: vi.fn() };
    const entry = makeEntry({ serverId: misconfiguredServerId });

    await notifyScheduledSeeders(db, redis, bridge, entry, new Date());

    expect(redis.set).not.toHaveBeenCalled();
    expect(bridge.hostInfo).not.toHaveBeenCalled();
  });

  it('does not claim the cooldown when the bridge host is unreachable', async () => {
    if (!db) throw new Error('database not configured');
    const redis = makeRedis();
    const bridge = { hostInfo: vi.fn().mockRejectedValue(new Error('bridge offline')) };
    const entry = makeEntry();

    await notifyScheduledSeeders(db, redis, bridge, entry, new Date());

    expect(redis.set).not.toHaveBeenCalled();
  });

  it('uses bridge.hostInfo() for the join link, matching the API seed-call route', async () => {
    if (!db) throw new Error('database not configured');
    const redis = makeRedis();
    const bridge = {
      hostInfo: vi.fn().mockResolvedValue({ hostname: 'panel.example.com', ip_addresses: [] }),
    };
    const entry = makeEntry();

    await notifyScheduledSeeders(db, redis, bridge, entry, new Date('2026-01-01T00:00:00.000Z'));

    expect(redis.set).toHaveBeenCalledTimes(1);
    const insertedEvent = (await db.select().from(events).where(eq(events.serverId, serverId))).at(
      -1,
    );
    expect(insertedEvent?.payload).toMatchObject({
      join_link: 'steam://connect/panel.example.com:7787',
    });
  });

  it('falls back to the first ip_addresses entry when hostname is empty', async () => {
    if (!db) throw new Error('database not configured');
    const redis = makeRedis();
    const bridge = {
      hostInfo: vi.fn().mockResolvedValue({ hostname: '', ip_addresses: ['203.0.113.9'] }),
    };
    const entry = makeEntry();

    await notifyScheduledSeeders(db, redis, bridge, entry, new Date('2026-01-02T00:00:00.000Z'));

    const insertedEvent = (await db.select().from(events).where(eq(events.serverId, serverId))).at(
      -1,
    );
    expect(insertedEvent?.payload).toMatchObject({
      join_link: 'steam://connect/203.0.113.9:7787',
    });
  });

  it('releases the cooldown key when publishing the event fails after it was claimed', async () => {
    if (!db) throw new Error('database not configured');
    const redis = makeRedis();
    redis.xadd.mockRejectedValueOnce(new Error('redis down'));
    const bridge = {
      hostInfo: vi.fn().mockResolvedValue({ hostname: 'panel.example.com', ip_addresses: [] }),
    };
    const entry = makeEntry();
    const occurrence = new Date('2026-01-03T00:00:00.000Z');
    const key = scheduledSeedCallClaimKey(entry.id, occurrence);

    await expect(notifyScheduledSeeders(db, redis, bridge, entry, occurrence)).rejects.toThrow(
      'redis down',
    );

    expect(redis.has(key)).toBe(false);
  });

  it('keeps the cooldown key when a step after the stream publish fails, so the call is not re-published', async () => {
    if (!db) throw new Error('database not configured');
    const redis = makeRedis();
    const bridge = {
      hostInfo: vi.fn().mockResolvedValue({ hostname: 'panel.example.com', ip_addresses: [] }),
    };
    const realDb = db;
    const auditFailingDb = new Proxy(realDb, {
      get(target, prop, receiver) {
        if (prop !== 'insert') return Reflect.get(target, prop, receiver);
        return (table: Parameters<typeof realDb.insert>[0]) => {
          if (table === auditLog) throw new Error('audit down');
          return target.insert(table);
        };
      },
    });
    const entry = makeEntry();
    const occurrence = new Date('2026-01-04T00:00:00.000Z');

    await expect(
      notifyScheduledSeeders(auditFailingDb, redis, bridge, entry, occurrence),
    ).rejects.toThrow('audit down');

    expect(redis.xadd).toHaveBeenCalledOnce();
    expect(redis.has(scheduledSeedCallClaimKey(entry.id, occurrence))).toBe(true);
  });

  describe('claim scope (regression: shared per-server cooldown)', () => {
    const hostInfo = () =>
      vi.fn().mockResolvedValue({ hostname: 'panel.example.com', ip_addresses: [] });

    it('notifies every occurrence of an hourly entry, not every other one', async () => {
      if (!db) throw new Error('database not configured');
      const redis = makeRedis();
      const bridge = { hostInfo: hostInfo() };
      const entry = makeEntry({ recurrence: '0 * * * *' });

      await notifyScheduledSeeders(db, redis, bridge, entry, new Date('2026-02-01T10:00:00.000Z'));
      await notifyScheduledSeeders(db, redis, bridge, entry, new Date('2026-02-01T11:00:00.000Z'));
      await notifyScheduledSeeders(db, redis, bridge, entry, new Date('2026-02-01T12:00:00.000Z'));

      expect(redis.xadd).toHaveBeenCalledTimes(3);
    });

    it('publishes an occurrence once when ticks repeat inside its notification window', async () => {
      if (!db) throw new Error('database not configured');
      const redis = makeRedis();
      const bridge = { hostInfo: hostInfo() };
      const entry = makeEntry({ recurrence: '0 * * * *' });
      const occurrence = new Date('2026-02-02T10:00:00.000Z');

      await notifyScheduledSeeders(db, redis, bridge, entry, occurrence);
      await notifyScheduledSeeders(db, redis, bridge, entry, occurrence);
      await notifyScheduledSeeders(db, redis, bridge, entry, new Date(occurrence));

      expect(redis.xadd).toHaveBeenCalledTimes(1);
    });

    it('is not blocked by the API manual per-server cooldown', async () => {
      if (!db) throw new Error('database not configured');
      const redis = makeRedis();
      const bridge = { hostInfo: hostInfo() };
      await redis.set(`seed:call:cooldown:${serverId}`, 'manual-call');

      await notifyScheduledSeeders(
        db,
        redis,
        bridge,
        makeEntry(),
        new Date('2026-02-03T10:00:00.000Z'),
      );

      expect(redis.xadd).toHaveBeenCalledTimes(1);
    });

    it('does not set the API manual per-server cooldown, so a manual call stays possible', async () => {
      if (!db) throw new Error('database not configured');
      const redis = makeRedis();
      const bridge = { hostInfo: hostInfo() };

      await notifyScheduledSeeders(
        db,
        redis,
        bridge,
        makeEntry(),
        new Date('2026-02-03T11:00:00.000Z'),
      );

      expect(redis.xadd).toHaveBeenCalledTimes(1);
      expect(redis.has(`seed:call:cooldown:${serverId}`)).toBe(false);
    });

    it('lets two entries of one server notify the same instant', async () => {
      if (!db) throw new Error('database not configured');
      const redis = makeRedis();
      const bridge = { hostInfo: hostInfo() };
      const occurrence = new Date('2026-02-04T10:00:00.000Z');

      await notifyScheduledSeeders(db, redis, bridge, makeEntry(), occurrence);
      await notifyScheduledSeeders(db, redis, bridge, makeEntry(), occurrence);

      expect(redis.xadd).toHaveBeenCalledTimes(2);
    });
  });
});
