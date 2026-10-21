/**
 * #173: a dropped RCON socket, a deploy or a redial used to close every open `player_sessions` row
 * of the server, and the next full poll opened a new one for each player still online. These tests
 * run the real `RconSupervisor` and real Postgres against an in-process fake Squad RCON server that
 * the test can kick, close and reopen on the same port. A restart is a second supervisor over the
 * same database and the same Redis double.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { playerSessions, players, servers } from '@squad/db/schema';
import type { Diag, DiagEvent } from '@squad/diag';
import { and, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../../src/rcon/protocol.js';
import { RconSupervisor, type SupervisorOptions, type Target } from '../../src/rcon/supervisor.js';
import { waitFor } from '../_shared/wait-for.js';

const DATABASE_URL = process.env.DATABASE_URL;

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

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as never;
}

/** A Redis double that keeps what is set, so the presence marker survives a supervisor restart. */
function makeRedis() {
  const store = new Map<string, string>();
  return {
    store,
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

/** A fake Squad RCON server: rewritable roster, `kickAll()`, close and reopen on the same port. */
class FakeSquad {
  roster: Gamer[] = [];
  connections = 0;
  /** Destroy a connection on its first command after authenticating, so it never completes a poll. */
  dropBeforeFirstPoll = false;
  port = 0;
  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();

  async listen(): Promise<void> {
    this.server = createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve) => this.server?.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server?.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    this.kickAll();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  kickAll(): void {
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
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
          continue;
        }
        if (packet.type !== SERVERDATA_EXECCOMMAND) continue;
        if (this.dropBeforeFirstPoll) {
          sock.destroy();
          return;
        }
        if (packet.body === '') write(packet.id, '');
        else if (packet.body === 'ListPlayers') {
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
    });
  }
}

let sql: ReturnType<typeof postgres>;
let db: DatabaseClient;
let serverId: string;
let redis: ReturnType<typeof makeRedis>;
let diag: Diag & { emit: ReturnType<typeof vi.fn> };
let squad: FakeSquad;
const supervisors: RconSupervisor[] = [];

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
    displayName: 'Session Resume Test Server',
    slug: `session-resume-${randomBytes(4).toString('hex')}`,
  });
  redis = makeRedis();
  diag = { emit: vi.fn().mockResolvedValue(undefined) };
  squad = new FakeSquad();
  await squad.listen();
});

afterEach(async () => {
  for (const supervisor of supervisors.splice(0)) await supervisor.stop();
  await squad?.close();
});

function newSupervisor(overrides: Partial<SupervisorOptions> = {}): RconSupervisor {
  const supervisor = new RconSupervisor({
    db,
    redis: redis as never,
    log: makeLogger(),
    diag,
    pollIntervalMs: 200,
    rosterIntervalMs: 600_000,
    infoIntervalMs: 600_000,
    initialBackoffMs: 40,
    maxBackoffMs: 40,
    ...overrides,
  });
  supervisors.push(supervisor);
  return supervisor;
}

function target(port = squad.port): Target {
  return {
    serverId,
    host: '127.0.0.1',
    port,
    queryPort: port + 1000,
    password: 'pw',
    // Keeps the seeding state machine out of these tests, which are about sessions only.
    seedLiveAt: 1,
  };
}

async function sessionRows() {
  return db.select().from(playerSessions).where(eq(playerSessions.serverId, serverId));
}

async function openSessions() {
  return db
    .select()
    .from(playerSessions)
    .where(and(eq(playerSessions.serverId, serverId), isNull(playerSessions.disconnectedAt)));
}

/** The `worker-rcon` diagnostics of one kind, in emit order. */
function diagsOfKind(kind: string): DiagEvent[] {
  return diag.emit.mock.calls.map((call) => call[0] as DiagEvent).filter((e) => e.kind === kind);
}

const markerKey = () => `rcon:presence:observed:${serverId}`;

/** Starts a supervisor against the fake game and waits until every roster player has a session. */
async function startAndSettle(supervisor: RconSupervisor, expectedOpen: number) {
  await supervisor.reconcile([target()]);
  await waitFor(async () => (await openSessions()).length === expectedOpen);
  await waitFor(() => redis.store.has(markerKey()));
}

/** Waits for the next reconnection to finish its immediate full poll. */
async function waitForReconnect(connectionsBefore: number) {
  await waitFor(() => squad.connections > connectionsBefore);
  const markerBefore = redis.store.get(markerKey());
  await waitFor(() => redis.store.get(markerKey()) !== markerBefore);
}

describeIfDb('player sessions across RCON outages (#173)', () => {
  const alice = gamer('ResumeAlice');
  const bob = gamer('ResumeBob');

  it('T1: keeps the same session rows when the socket is kicked and the roster is unchanged', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor(), 2);
    const before = await sessionRows();
    const connections = squad.connections;

    squad.kickAll();
    await waitForReconnect(connections);

    const after = await sessionRows();
    expect(after).toHaveLength(2);
    expect(after.map((row) => row.id).sort()).toEqual(before.map((row) => row.id).sort());
    expect(after.every((row) => row.disconnectedAt === null)).toBe(true);
    expect(after.map((row) => row.connectedAt.getTime()).sort()).toEqual(
      before.map((row) => row.connectedAt.getTime()).sort(),
    );
  });

  it('T2: closes a player who left during the outage at the last observed poll, and keeps the other', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor(), 2);
    const connections = squad.connections;

    // Down: no reconnection until the roster changed.
    await squad.close();
    await waitFor(async () => redis.store.has(markerKey()));
    const lastObserved = new Date(redis.store.get(markerKey()) as string);
    squad.roster = [alice];
    await squad.listen();
    await waitForReconnect(connections);

    const rows = await sessionRows();
    expect(rows).toHaveLength(2);
    const bobRow = rows.find((row) => row.disconnectedAt !== null);
    const aliceRow = rows.find((row) => row.disconnectedAt === null);
    expect(bobRow?.disconnectedAt?.getTime()).toBe(lastObserved.getTime());
    expect(bobRow?.closedReason).toBe('disconnect');
    expect(aliceRow).toBeDefined();
  });

  it('T3: closes everyone at the last observed poll when the game came back with an empty roster', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor(), 2);
    const connections = squad.connections;

    await squad.close();
    const lastObserved = new Date(redis.store.get(markerKey()) as string);
    squad.roster = [];
    await squad.listen();
    await waitForReconnect(connections);

    const rows = await sessionRows();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.disconnectedAt?.getTime())).toEqual([
      lastObserved.getTime(),
      lastObserved.getTime(),
    ]);
  });

  it('T4: closes everyone at the last observed poll once the outage outlasts the cap, then opens fresh sessions', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor({ sessionOutageCapMs: 400 }), 2);

    await squad.close();
    const lastObserved = new Date(redis.store.get(markerKey()) as string);
    await waitFor(async () => (await openSessions()).length === 0);

    const closed = await sessionRows();
    expect(closed.map((row) => row.disconnectedAt?.getTime())).toEqual([
      lastObserved.getTime(),
      lastObserved.getTime(),
    ]);

    await squad.listen();
    await waitFor(async () => (await openSessions()).length === 2);
    expect(await sessionRows()).toHaveLength(4);
  });

  it('T4b: a poll that outlasts its connection and the outage cap does not reopen the closed sessions', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor({ sessionOutageCapMs: 400 }), 2);

    // Hold the players table so the next poll stalls after its RCON replies, in the database phase.
    const holder = postgres(DATABASE_URL as string, { max: 1, onnotice: () => undefined });
    try {
      await holder.begin(async (tx) => {
        await tx`LOCK TABLE players IN ACCESS EXCLUSIVE MODE`;
        await waitFor(async () => {
          const [waiting] =
            await sql`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = 'players'::regclass`;
          return (waiting?.n ?? 0) > 0;
        });
        await squad.close();
        await waitFor(async () => (await openSessions()).length === 0);
      });
    } finally {
      await holder.end();
    }
    await sleep(300);
    expect(await sessionRows()).toHaveLength(2);

    await squad.listen();
    await waitFor(async () => (await openSessions()).length === 2);
    expect(await sessionRows()).toHaveLength(4);
  });

  it('T5: connections that die before their first poll change nothing', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor(), 2);
    const before = await sessionRows();

    squad.dropBeforeFirstPoll = true;
    const connections = squad.connections;
    squad.kickAll();
    await waitFor(() => squad.connections >= connections + 5);

    const during = await sessionRows();
    expect(during.map((row) => row.id).sort()).toEqual(before.map((row) => row.id).sort());
    expect(during.every((row) => row.disconnectedAt === null)).toBe(true);

    squad.dropBeforeFirstPoll = false;
    await waitFor(async () => (await sessionRows()).length === 2);
    await sleep(500);
    expect(await sessionRows()).toHaveLength(2);
  });

  it('T6: a supervisor stop leaves the sessions open and a new one resumes them; removing the target closes them', async () => {
    squad.roster = [alice, bob];
    const first = newSupervisor();
    await startAndSettle(first, 2);
    const before = await sessionRows();
    await first.stop();
    expect(await openSessions()).toHaveLength(2);

    const second = newSupervisor();
    await second.reconcile([target()]);
    await waitFor(() => squad.connections >= 2);
    await sleep(600);
    expect((await sessionRows()).map((row) => row.id).sort()).toEqual(
      before.map((row) => row.id).sort(),
    );
    expect(await openSessions()).toHaveLength(2);

    await second.reconcile([]);
    expect(await openSessions()).toHaveLength(0);
    expect(redis.store.has(markerKey())).toBe(false);
  });

  it('T6b: a poll still in flight when the target is removed does not write the presence marker back', async () => {
    squad.roster = [alice, bob];
    const supervisor = newSupervisor();
    await startAndSettle(supervisor, 2);

    // Hold the players table so the next poll stalls after its RCON replies, in the database phase.
    const holder = postgres(DATABASE_URL as string, { max: 1, onnotice: () => undefined });
    try {
      await holder.begin(async (tx) => {
        await tx`LOCK TABLE players IN ACCESS EXCLUSIVE MODE`;
        await waitFor(async () => {
          const [waiting] =
            await sql`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = 'players'::regclass`;
          return (waiting?.n ?? 0) > 0;
        });
        await supervisor.reconcile([]);
      });
    } finally {
      await holder.end();
    }
    await waitFor(async () => (await openSessions()).length === 0);
    await sleep(300);

    expect(redis.store.has(markerKey())).toBe(false);
  });

  it('T8: after a hard crash, sessions are never closed at the cap time even if the first dial fails', async () => {
    const crashed = [alice, bob];
    await db
      .insert(players)
      .values(
        crashed.map((who) => ({
          id: randomUUID(),
          steamId64: BigInt(who.steam),
          canonicalName: who.name,
          canonicalNameNormalized: who.name.toLowerCase(),
          eosId: who.eos,
        })),
      )
      .onConflictDoNothing();
    const owners = await db
      .select({ id: players.id })
      .from(players)
      .where(eq(players.eosId, alice.eos));
    await db.insert(playerSessions).values({
      playerId: owners[0]?.id as string,
      serverId,
      connectedAt: new Date(Date.now() - 3_600_000),
      mode: 'online',
    });
    await squad.close();

    const supervisor = newSupervisor({ sessionOutageCapMs: 300 });
    const startedBefore = Date.now();
    await supervisor.reconcile([target()]);
    const startedAfter = Date.now();
    await waitFor(async () => (await openSessions()).length === 0);
    const closedAtWall = Date.now();

    const [row] = await sessionRows();
    const closedAt = row?.disconnectedAt?.getTime() ?? 0;
    expect(closedAt).toBeGreaterThanOrEqual(startedBefore - 5);
    expect(closedAt).toBeLessThanOrEqual(startedAfter + 50);
    expect(closedAtWall - closedAt).toBeGreaterThanOrEqual(250);
  });

  it('T9: a marker older than the cap closes every open session at exactly the marker instant', async () => {
    const stale = new Date(Date.now() - 600_000);
    redis.store.set(markerKey(), stale.toISOString());
    await db
      .insert(players)
      .values({
        id: randomUUID(),
        steamId64: BigInt(alice.steam),
        canonicalName: alice.name,
        canonicalNameNormalized: alice.name.toLowerCase(),
        eosId: alice.eos,
      })
      .onConflictDoNothing();
    const [owner] = await db
      .select({ id: players.id })
      .from(players)
      .where(eq(players.eosId, alice.eos));
    await db.insert(playerSessions).values({
      playerId: owner?.id as string,
      serverId,
      connectedAt: new Date(Date.now() - 3_600_000),
      mode: 'online',
    });
    await squad.close();

    await newSupervisor().reconcile([target()]);
    await waitFor(async () => (await openSessions()).length === 0);

    const [row] = await sessionRows();
    expect(row?.disconnectedAt?.getTime()).toBe(stale.getTime());
  });

  it('T10: a kick with an unchanged roster emits one rcon.sessions_resumed with the kept sessions (#173)', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor(), 2);
    expect(diagsOfKind('rcon.sessions_resumed')).toHaveLength(0);
    const connections = squad.connections;

    squad.kickAll();
    await waitForReconnect(connections);

    await waitFor(() => diagsOfKind('rcon.sessions_resumed').length === 1);
    const [event] = diagsOfKind('rcon.sessions_resumed');
    expect(event).toMatchObject({
      component: 'worker-rcon',
      severity: 'info',
      serverId,
      payload: { resumed: 2, closed: 0, origin: 'reconnect', disconnectReason: 'remote-close' },
    });
    expect((event?.payload as { outageMs: number }).outageMs).toBeGreaterThan(0);

    // Later polls on the same connection reconcile the same sessions and say nothing.
    await sleep(500);
    expect(diagsOfKind('rcon.sessions_resumed')).toHaveLength(1);
  });

  it('T11: counts the player who left during the outage as closed and the other as resumed', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor(), 2);
    const connections = squad.connections;

    await squad.close();
    squad.roster = [alice];
    await squad.listen();
    await waitForReconnect(connections);

    await waitFor(() => diagsOfKind('rcon.sessions_resumed').length === 1);
    expect(diagsOfKind('rcon.sessions_resumed')[0]?.payload).toMatchObject({
      resumed: 1,
      closed: 1,
      origin: 'reconnect',
    });
  });

  it('T12: a worker restart over open sessions emits rcon.sessions_resumed with the time since the marker', async () => {
    squad.roster = [alice, bob];
    const first = newSupervisor();
    await startAndSettle(first, 2);
    await first.stop();
    diag.emit.mockClear();
    await sleep(300);

    const second = newSupervisor();
    await second.reconcile([target()]);
    await waitFor(() => diagsOfKind('rcon.sessions_resumed').length === 1);

    const payload = diagsOfKind('rcon.sessions_resumed')[0]?.payload as {
      resumed: number;
      closed: number;
      outageMs: number;
    };
    expect(payload).toMatchObject({
      resumed: 2,
      closed: 0,
      origin: 'worker-start',
      disconnectReason: null,
    });
    expect(payload.outageMs).toBeGreaterThanOrEqual(300);
  });

  it('T12b: a deploy followed by a kick reads as one worker-start and one reconnect event', async () => {
    squad.roster = [alice, bob];
    const first = newSupervisor();
    await startAndSettle(first, 2);
    await first.stop();
    diag.emit.mockClear();

    const second = newSupervisor();
    await second.reconcile([target()]);
    await waitFor(() => diagsOfKind('rcon.sessions_resumed').length === 1);
    await waitFor(() => redis.store.has(markerKey()));
    const connections = squad.connections;
    squad.kickAll();
    await waitForReconnect(connections);
    await waitFor(() => diagsOfKind('rcon.sessions_resumed').length === 2);

    const origins = diagsOfKind('rcon.sessions_resumed').map(
      (event) => (event.payload as { origin: string }).origin,
    );
    expect(origins).toEqual(['worker-start', 'reconnect']);
  });

  it('T12c: a worker start whose first dial fails is still reported as worker-start, with the dial error', async () => {
    squad.roster = [alice, bob];
    const first = newSupervisor();
    await startAndSettle(first, 2);
    await first.stop();
    diag.emit.mockClear();
    await squad.close();

    const second = newSupervisor();
    await second.reconcile([target()]);
    await waitFor(() => diagsOfKind('rcon.disconnected').length >= 2);
    await squad.listen();
    await waitFor(() => diagsOfKind('rcon.sessions_resumed').length === 1);

    const payload = diagsOfKind('rcon.sessions_resumed')[0]?.payload as {
      origin: string;
      disconnectReason: string | null;
    };
    expect(payload.origin).toBe('worker-start');
    expect(payload.disconnectReason).toEqual(expect.any(String));
  });

  it('T13: a first start with no open sessions, and an outage past the cap, emit no rcon.sessions_resumed', async () => {
    squad.roster = [alice, bob];
    await startAndSettle(newSupervisor({ sessionOutageCapMs: 400 }), 2);
    expect(diagsOfKind('rcon.sessions_resumed')).toHaveLength(0);

    await squad.close();
    await waitFor(async () => (await openSessions()).length === 0);
    await squad.listen();
    await waitFor(async () => (await openSessions()).length === 2);

    expect(diagsOfKind('rcon.sessions_closed')).toHaveLength(1);
    expect(diagsOfKind('rcon.sessions_resumed')).toHaveLength(0);
  });
});
