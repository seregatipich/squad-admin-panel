import { randomBytes, randomUUID } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { servers } from '@squad/db/schema';
import { STREAM_NAME } from '@squad/shared-types';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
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
 * The `performance.degraded` event of the full poll: emitted once the server's
 * reported tickrate has been below 80% of the configured one for three polls
 * in a row, and not before, not at the boundary, and not after a recovery.
 */
const DATABASE_URL = process.env.DATABASE_URL;

interface GameState {
  tickrate: number | null;
}

function makeRconServer(state: GameState): Promise<{ server: Server; port: number }> {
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
              '----- Active Players -----\n----- Recently Disconnected Players [Max of 15] -----',
            );
          } else if (packet.body === 'ShowServerInfo') {
            const info: Record<string, unknown> = { MapName_s: 'M', GameMode_s: 'RAAS' };
            if (state.tickrate !== null) info.ServerTickRate = state.tickrate;
            write(packet.id, JSON.stringify(info));
          } else {
            write(packet.id, '');
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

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
  return {
    set: vi.fn().mockResolvedValue('OK'),
    publish: vi.fn().mockResolvedValue(0),
    xadd: vi.fn().mockResolvedValue('0-0'),
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn().mockResolvedValue(null),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    get: vi.fn().mockResolvedValue(null),
    xack: vi.fn().mockResolvedValue(1),
  };
}

let sql: ReturnType<typeof postgres>;
let db: DatabaseClient;
const cleanups: Array<() => Promise<void>> = [];

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 4, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

afterAll(async () => {
  if (sql) await sql.end();
});

async function startPolling(state: GameState, targetOverrides: Partial<Target> = {}) {
  const serverId = randomUUID();
  await db.insert(servers).values({
    id: serverId,
    displayName: 'Performance Test Server',
    slug: `performance-${randomBytes(4).toString('hex')}`,
  });
  const { server, port } = await makeRconServer(state);
  const redis = makeRedis();
  const log = makeLogger();
  const supervisor = new RconSupervisor({
    db,
    redis: redis as never,
    log: log as never,
    pollIntervalMs: 60,
    rosterIntervalMs: 600_000,
    infoIntervalMs: 600_000,
  });
  cleanups.push(async () => {
    await supervisor.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await supervisor.reconcile([
    {
      serverId,
      host: '127.0.0.1',
      port,
      queryPort: port + 1000,
      password: 'pw',
      ...targetOverrides,
    },
  ]);

  const degraded = () =>
    redis.xadd.mock.calls
      .filter(([stream]) => stream === STREAM_NAME.eventsServer(serverId))
      .map(
        ([, , , , , , raw]) =>
          JSON.parse(String(raw)) as { type: string; payload: Record<string, number> },
      )
      .filter((envelope) => envelope.type === 'performance.degraded');
  const warnings = () =>
    log.warn.mock.calls.filter(
      ([, message]) => message === 'performance degraded: tickrate below threshold',
    );
  return { degraded, warnings };
}

async function until(predicate: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(20);
  }
}

describeIfDb('performance.degraded from the full poll', () => {
  it('starts on the third consecutive low poll and counts up from there', async () => {
    const { degraded, warnings } = await startPolling({ tickrate: 20 });

    await until(() => degraded().length >= 3);

    const counts = degraded().map((envelope) => envelope.payload.consecutive_low);
    expect(counts.slice(0, 3)).toEqual([3, 4, 5]);
    expect(degraded()[0]?.payload).toMatchObject({ tickrate: 20, threshold: 40, configured: 50 });
    expect(warnings().length).toBeGreaterThanOrEqual(3);
  }, 20_000);

  it('uses the configured tickrate of the target for the threshold', async () => {
    const { degraded } = await startPolling({ tickrate: 45 }, { tickrate: 60 });

    await until(() => degraded().length >= 1);

    expect(degraded()[0]?.payload).toMatchObject({ tickrate: 45, threshold: 48, configured: 60 });
  }, 20_000);

  it('stays quiet at exactly the threshold and above it', async () => {
    const state: GameState = { tickrate: 40 };
    const { degraded } = await startPolling(state);

    await sleep(700);
    expect(degraded()).toEqual([]);

    state.tickrate = 49.5;
    await sleep(300);
    expect(degraded()).toEqual([]);
  }, 20_000);

  it('does not count a poll without a tickrate and stays quiet', async () => {
    const { degraded } = await startPolling({ tickrate: null });

    await sleep(700);

    expect(degraded()).toEqual([]);
  }, 20_000);

  it('resets the streak when the tickrate recovers and needs three fresh low polls', async () => {
    const state: GameState = { tickrate: 20 };
    const { degraded } = await startPolling(state);
    await until(() => degraded().length >= 1);

    state.tickrate = 50;
    // Let at least two healthy polls pass, then freeze the event count.
    await sleep(400);
    const afterRecovery = degraded().length;
    await sleep(300);
    expect(degraded().length).toBe(afterRecovery);

    state.tickrate = 10;
    await until(() => degraded().length > afterRecovery);

    expect(degraded()[afterRecovery]?.payload.consecutive_low).toBe(3);
  }, 30_000);
});
