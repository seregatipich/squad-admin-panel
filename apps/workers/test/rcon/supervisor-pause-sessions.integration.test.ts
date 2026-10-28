/**
 * #194 acceptance criteria 2 and 7 against the real `RconSupervisor`, a real Postgres and a real
 * Redis, with an in-process fake Squad RCON server: what an operator pause does to the open
 * `player_sessions` of the server (a pause shorter than the outage cap changes nothing; one longer
 * than the cap closes every session at the last poll before the pause, so none spans the pause), and
 * that a command queued during a pause is dropped as stale when the connection returns.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { playerSessions, servers } from '@squad/db/schema';
import {
  RCON_COMMAND_GROUP,
  type RconPause,
  rconCommandResultKey,
  rconCommandStream,
} from '@squad/shared-types';
import { and, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import Redis from 'ioredis';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../../src/rcon/protocol.js';
import { RconSupervisor, type Target } from '../../src/rcon/supervisor.js';
import { waitFor } from '../_shared/wait-for.js';

const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;

interface Gamer {
  eos: string;
  steam: string;
  name: string;
}

function gamer(name: string): Gamer {
  const steamTail = String(Math.floor(Math.random() * 1e10)).padStart(10, '0');
  return { eos: randomBytes(16).toString('hex'), steam: `7656119${steamTail}`, name };
}

function playerLine(rconId: number, who: Gamer): string {
  return `ID: ${rconId} | Online IDs: EOS: ${who.eos} steam: ${who.steam} | Name: ${who.name} | Team ID: 1 | Squad ID: 1 | Is Leader: False | Role: USA_Rifleman_01`;
}

/** A fake Squad RCON server with a rewritable roster that records every command it receives. */
class FakeSquad {
  roster: Gamer[] = [];
  connections = 0;
  readonly commands: string[] = [];
  port = 0;
  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();

  async listen(): Promise<void> {
    this.server = createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve) => this.server?.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server?.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private accept(sock: Socket): void {
    this.connections++;
    this.sockets.add(sock);
    const stream = new RconPacketStream();
    const write = (id: number, body: string, type = SERVERDATA_RESPONSE_VALUE) => {
      if (!sock.destroyed) sock.write(encodePacket({ id, type, body }));
    };
    sock.on('error', () => undefined);
    sock.on('close', () => this.sockets.delete(sock));
    sock.on('data', (chunk) => {
      for (const packet of stream.push(chunk as Buffer)) {
        if (packet.type === SERVERDATA_AUTH) {
          write(packet.id, '');
          write(packet.id, '', SERVERDATA_AUTH_RESPONSE);
        } else if (packet.type === SERVERDATA_EXECCOMMAND) {
          if (packet.body !== '') this.commands.push(packet.body);
          if (packet.body === 'ListPlayers') {
            write(
              packet.id,
              [
                '----- Active Players -----',
                ...this.roster.map((who, index) => playerLine(index, who)),
                '----- Recently Disconnected Players [Max of 15] -----',
              ].join('\n'),
            );
          } else write(packet.id, '');
        }
      }
    });
  }
}

let sql: ReturnType<typeof postgres>;
let db: DatabaseClient;
let redis: Redis;
let serverId: string;
let squad: FakeSquad;
const supervisors: RconSupervisor[] = [];

beforeAll(() => {
  if (!DATABASE_URL || !REDIS_URL) return;
  sql = postgres(DATABASE_URL, { max: 4, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
});

afterAll(async () => {
  await sql?.end();
  redis?.disconnect();
});

beforeEach(async () => {
  if (!DATABASE_URL || !REDIS_URL) return;
  serverId = randomUUID();
  await db.insert(servers).values({
    id: serverId,
    displayName: 'Pause Sessions Test Server',
    slug: `pause-sessions-${randomBytes(4).toString('hex')}`,
  });
  squad = new FakeSquad();
  await squad.listen();
});

afterEach(async () => {
  for (const supervisor of supervisors.splice(0)) await supervisor.stop();
  await squad?.close();
  if (serverId) {
    await redis?.del(
      `rcon:presence:observed:${serverId}`,
      `rcon:status:${serverId}`,
      rconCommandStream(serverId),
    );
  }
});

function startSupervisor(sessionOutageCapMs?: number): RconSupervisor {
  const supervisor = new RconSupervisor({
    db,
    redis,
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      fatal: vi.fn(),
      child: vi.fn().mockReturnThis(),
    } as never,
    pollIntervalMs: 200,
    rosterIntervalMs: 600_000,
    infoIntervalMs: 600_000,
    initialBackoffMs: 40,
    maxBackoffMs: 40,
    ...(sessionOutageCapMs === undefined ? {} : { sessionOutageCapMs }),
  });
  supervisors.push(supervisor);
  return supervisor;
}

function target(): Target {
  return {
    serverId,
    host: '127.0.0.1',
    port: squad.port,
    queryPort: squad.port + 1000,
    password: 'pw',
    seedLiveAt: 1,
  };
}

function pauseFor(ms: number): RconPause {
  const now = Date.now();
  return { until: now + ms, set_at: now, by_player_id: null, by_name: 'Operator', reason: null };
}

const sessionRows = () =>
  db.select().from(playerSessions).where(eq(playerSessions.serverId, serverId));
const openSessions = () =>
  db
    .select()
    .from(playerSessions)
    .where(and(eq(playerSessions.serverId, serverId), isNull(playerSessions.disconnectedAt)));
const markerKey = () => `rcon:presence:observed:${serverId}`;

async function settle(supervisor: RconSupervisor, expectedOpen: number) {
  await supervisor.reconcile([target()]);
  await waitFor(async () => (await openSessions()).length === expectedOpen);
  await waitFor(async () => (await redis.get(markerKey())) !== null);
}

async function statusState(): Promise<string | undefined> {
  const raw = await redis.get(`rcon:status:${serverId}`);
  return raw ? (JSON.parse(raw) as { state: string }).state : undefined;
}

describeIfDbAndRedis('operator pause and player sessions (#194)', () => {
  const alice = gamer('PauseAlice');
  const bob = gamer('PauseBob');

  it('a pause shorter than the outage cap leaves the session rows as they were', async () => {
    squad.roster = [alice, bob];
    const supervisor = startSupervisor();
    await settle(supervisor, 2);
    const before = await sessionRows();
    const connections = squad.connections;

    supervisor.setPause(serverId, pauseFor(1_500));
    await waitFor(async () => (await statusState()) === 'paused');
    expect(squad.connections).toBe(connections);
    await waitFor(async () => (await statusState()) === 'connected', 8_000);

    const after = await sessionRows();
    expect(squad.connections).toBe(connections + 1);
    expect(after.map((row) => row.id).sort()).toEqual(before.map((row) => row.id).sort());
    expect(after.every((row) => row.disconnectedAt === null)).toBe(true);
  });

  it('a pause longer than the outage cap closes every session at the last poll before it, so none spans the pause', async () => {
    squad.roster = [alice, bob];
    const supervisor = startSupervisor(300);
    await settle(supervisor, 2);

    const lastPollSeenBeforePause = new Date((await redis.get(markerKey())) as string);
    const pause = pauseFor(1_600);
    supervisor.setPause(serverId, pause);
    await waitFor(async () => (await statusState()) === 'paused');

    await waitFor(async () => (await openSessions()).length === 0);
    const closed = await sessionRows();
    const closedAt = closed.map((row) => row.disconnectedAt?.getTime() as number);
    // Both sessions end at the one instant of the last poll before the pause, never at the cap time
    // or at the resume.
    expect(new Set(closedAt).size).toBe(1);
    expect(closedAt[0]).toBeGreaterThanOrEqual(lastPollSeenBeforePause.getTime());
    expect(closedAt[0]).toBeLessThanOrEqual(pause.set_at);

    await waitFor(async () => (await openSessions()).length === 2, 8_000);
    const all = await sessionRows();
    expect(all).toHaveLength(4);
    for (const fresh of all.filter((row) => row.disconnectedAt === null)) {
      expect(fresh.connectedAt.getTime()).toBeGreaterThanOrEqual(pause.until);
    }
  });

  it('drops a command queued during the pause as stale and never sends it to the game after the resume', async () => {
    squad.roster = [alice];
    const supervisor = startSupervisor();
    await settle(supervisor, 1);

    supervisor.setPause(serverId, pauseFor(1_200));
    await waitFor(async () => (await statusState()) === 'paused');
    // A pause as long as the queue's age limit (45 s) is simulated by the age of the entry: the
    // worker judges a command by the timestamp of its stream id.
    const requestId = randomUUID();
    const queuedAt = Date.now() - 50_000;
    await redis.xadd(
      rconCommandStream(serverId),
      `${queuedAt}-0`,
      'request',
      JSON.stringify({
        request_id: requestId,
        command: 'AdminBroadcast',
        args: ['queued during the pause'],
        actor_player_id: null,
        enqueued_at: new Date(queuedAt).toISOString(),
      }),
    );
    await redis.xgroup('CREATE', rconCommandStream(serverId), RCON_COMMAND_GROUP, '0').catch(() => {
      // The worker already created the group.
    });

    await waitFor(async () => (await redis.get(rconCommandResultKey(requestId))) !== null, 10_000);

    const result = JSON.parse((await redis.get(rconCommandResultKey(requestId))) as string);
    expect(result).toMatchObject({ ok: false, error: 'stale', request_id: requestId });
    expect(squad.commands.some((command) => command.startsWith('AdminBroadcast'))).toBe(false);
  });
});
