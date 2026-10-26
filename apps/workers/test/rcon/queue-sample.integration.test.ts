import { randomBytes, randomUUID } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { type DatabaseClient, recomputeServerDailyStats } from '@squad/db';
import * as schema from '@squad/db/schema';
import { playerSessions, serverQueueDaily, servers } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { recordQueueSample } from '../../src/rcon/persist.js';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../../src/rcon/protocol.js';
import { RconSupervisor, type Target } from '../../src/rcon/supervisor.js';

/**
 * #273: the full RCON poll tallies `ShowServerInfo` `PublicQueue_I` into `server_queue_daily`
 * (samples, sum, peak per server and UTC day) and `recomputeServerDailyStats` turns it into
 * `server_daily_stats.avg_queue`.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const EOS = randomBytes(16).toString('hex');
const STEAM = '76561198012345673';

let sql: ReturnType<typeof postgres>;
let db: DatabaseClient;
let serverId: string;

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
  };
}

function makeRedis() {
  const store = new Map<string, string>();
  return {
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    publish: vi.fn().mockResolvedValue(0),
    xadd: vi.fn().mockResolvedValue('0-0'),
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn().mockResolvedValue(null),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    xack: vi.fn().mockResolvedValue(1),
  };
}

/** Fake Squad RCON server; `info.queue` is what `ShowServerInfo` reports (`null` omits the field). */
function makeRconServer(info: { queue: number | null }): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      const write = (id: number, body: string, type = SERVERDATA_RESPONSE_VALUE) => {
        if (!sock.destroyed) sock.write(encodePacket({ id, type, body }));
      };
      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type === SERVERDATA_AUTH) {
            write(packet.id, '');
            write(packet.id, '', SERVERDATA_AUTH_RESPONSE);
            continue;
          }
          if (packet.type !== SERVERDATA_EXECCOMMAND) continue;
          if (packet.body === 'ListPlayers') {
            write(
              packet.id,
              [
                '----- Active Players -----',
                `ID: 0 | Online IDs: EOS: ${EOS} steam: ${STEAM} | Name: Queued | Team ID: 1 | Squad ID: 1 | Is Leader: False | Role: USA_Rifleman_01`,
                '----- Recently Disconnected Players [Max of 15] -----',
              ].join('\n'),
            );
            continue;
          }
          if (packet.body === 'ShowServerInfo') {
            write(
              packet.id,
              JSON.stringify({
                ServerName_s: 'Queue Test',
                MaxPlayers: 100,
                PlayerCount_I: '1',
                ...(info.queue === null ? {} : { PublicQueue_I: String(info.queue) }),
              }),
            );
            continue;
          }
          write(packet.id, '');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

async function waitFor<T>(probe: () => Promise<T>, ok: (value: T) => boolean, ms = 8000) {
  const deadline = Date.now() + ms;
  let last = await probe();
  while (Date.now() < deadline && !ok(last)) {
    await sleep(100);
    last = await probe();
  }
  return last;
}

function queueRows() {
  return db
    .select()
    .from(serverQueueDaily)
    .where(eq(serverQueueDaily.serverId, serverId))
    .orderBy(serverQueueDaily.day);
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 4, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterAll(async () => {
  if (sql) await sql.end();
});

beforeEach(async () => {
  if (!DATABASE_URL) return;
  serverId = randomUUID();
  await db.insert(servers).values({
    id: serverId,
    displayName: 'Queue Sample Test Server',
    slug: `queue-sample-${randomBytes(4).toString('hex')}`,
  });
});

describeIfDb('recordQueueSample', () => {
  it('tallies five polls of one day into one row of samples, sum and peak', async () => {
    const polledAt = new Date('2026-07-04T10:00:00.000Z');
    for (const queue of [4, 6, 8, 2, 10]) await recordQueueSample(db, serverId, polledAt, queue);

    expect(await queueRows()).toEqual([
      { serverId, day: '2026-07-04', sampleCount: 5, queueSum: 30, queuePeak: 10 },
    ]);
  });

  it('keeps the largest queue of the day as the peak even when a smaller one comes last', async () => {
    const polledAt = new Date('2026-07-04T10:00:00.000Z');
    for (const queue of [9, 3, 5]) await recordQueueSample(db, serverId, polledAt, queue);

    expect(await queueRows()).toEqual([
      { serverId, day: '2026-07-04', sampleCount: 3, queueSum: 17, queuePeak: 9 },
    ]);
  });

  it('keeps one row per UTC day and splits at midnight UTC', async () => {
    await recordQueueSample(db, serverId, new Date('2026-07-04T23:59:59.999Z'), 5);
    await recordQueueSample(db, serverId, new Date('2026-07-05T00:00:00.000Z'), 9);

    expect(await queueRows()).toEqual([
      { serverId, day: '2026-07-04', sampleCount: 1, queueSum: 5, queuePeak: 5 },
      { serverId, day: '2026-07-05', sampleCount: 1, queueSum: 9, queuePeak: 9 },
    ]);
  });

  it('counts an empty queue as a sample', async () => {
    await recordQueueSample(db, serverId, new Date('2026-07-04T10:00:00.000Z'), 0);

    expect(await queueRows()).toEqual([
      { serverId, day: '2026-07-04', sampleCount: 1, queueSum: 0, queuePeak: 0 },
    ]);
  });

  it.each([
    ['null', null],
    ['negative', -1],
    ['fractional', 2.5],
    ['not a number', Number.NaN],
  ])('writes nothing for a %s queue', async (_name, queue) => {
    await recordQueueSample(db, serverId, new Date('2026-07-04T10:00:00.000Z'), queue);

    expect(await queueRows()).toEqual([]);
  });

  it('does not lose samples written at the same time', async () => {
    const polledAt = new Date('2026-07-04T10:00:00.000Z');
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => recordQueueSample(db, serverId, polledAt, index)),
    );

    expect(await queueRows()).toEqual([
      { serverId, day: '2026-07-04', sampleCount: 20, queueSum: 190, queuePeak: 19 },
    ]);
  });
});

describeIfDb('RconSupervisor queue sampling', () => {
  const makeTarget = (port: number): Target => ({
    serverId,
    host: '127.0.0.1',
    port,
    queryPort: port + 1000,
    password: 'testpass',
    seedLiveAt: 1,
  });

  it('samples the reported queue on every full poll, stops when the field is absent and feeds avg_queue', async () => {
    const info = { queue: 7 as number | null };
    const { server, port } = await makeRconServer(info);
    const supervisor = new RconSupervisor({
      db,
      redis: makeRedis() as never,
      log: makeLogger() as never,
      pollIntervalMs: 200,
      rosterIntervalMs: 600_000,
    });

    try {
      await supervisor.reconcile([makeTarget(port)]);

      const sampled = await waitFor(queueRows, (rows) => (rows[0]?.sampleCount ?? 0) >= 3);
      expect(sampled).toHaveLength(1);
      const [row] = sampled;
      expect(row?.queueSum).toBe((row?.sampleCount ?? 0) * 7);
      expect(row?.queuePeak).toBe(7);

      info.queue = null;
      await sleep(300);
      const settled = (await queueRows())[0]?.sampleCount ?? 0;
      await sleep(700);
      expect((await queueRows())[0]?.sampleCount).toBe(settled);

      const today = new Date().toISOString().slice(0, 10);
      await recomputeServerDailyStats(sql, { fromDay: today, toDay: today });
      const [stats] = await sql<{ avg_queue: number }[]>`
        SELECT avg_queue FROM server_daily_stats WHERE server_id = ${serverId} AND day = ${today}`;
      expect(stats?.avg_queue).toBe(7);
    } finally {
      await supervisor.stop();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  }, 30_000);

  it('logs a failed sample and keeps polling: the roster and sessions are still written', async () => {
    const { server, port } = await makeRconServer({ queue: 3 });
    const failingDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property !== 'insert') return Reflect.get(target, property, receiver);
        return (table: unknown) => {
          if (table === serverQueueDaily) throw new Error('queue table unavailable');
          return target.insert(table as never);
        };
      },
    });
    const log = makeLogger();
    const supervisor = new RconSupervisor({
      db: failingDb,
      redis: makeRedis() as never,
      log: log as never,
      pollIntervalMs: 200,
      rosterIntervalMs: 600_000,
    });

    try {
      await supervisor.reconcile([makeTarget(port)]);

      const opened = await waitFor(
        () =>
          db
            .select()
            .from(playerSessions)
            .where(
              and(eq(playerSessions.serverId, serverId), isNull(playerSessions.disconnectedAt)),
            ),
        (rows) => rows.length === 1,
      );
      expect(opened).toHaveLength(1);
      await waitFor(
        async () => log.warn.mock.calls.length,
        (count) => count >= 2,
      );
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ serverId, err: 'queue table unavailable' }),
        expect.stringContaining('queue sample'),
      );
      expect(await queueRows()).toEqual([]);
    } finally {
      await supervisor.stop();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  }, 30_000);
});
