/**
 * The RCON command journal end to end (#185), against a real Redis, a real Postgres and a real TCP
 * server standing in for the game: `enqueueRconCommand` (with its source) -> `RconCommandQueue` ->
 * `RconClient` -> journal writer -> Redis stream -> flusher -> `rcon_command_journal`. The fake
 * server's own count of received commands is the independent oracle: a command that reached the
 * wire has exactly one `sent` row and one terminal row, whoever sent it.
 */
import { randomUUID } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { rconCommandJournal } from '@squad/db/schema';
import {
  buildJournalRecord,
  enqueueRconCommand,
  journalRecordToFields,
  RCON_JOURNAL_STREAM,
} from '@squad/shared-types';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import Redis from 'ioredis';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { RconClient } from '../../src/rcon/client.js';
import { RconCommandQueue } from '../../src/rcon/commands.js';
import { RedisJournalWriter } from '../../src/rcon/journal.js';
import { runJournalFlush } from '../../src/rcon/journal-flush.js';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../../src/rcon/protocol.js';

const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;
const PASSWORD = 'journal-canary-password';

let sql: postgres.Sql;
let db: DatabaseClient;
let redis: Redis;
let serverId: string;
let stopFlush = false;
let flushDone: Promise<void>;
const cleanup: Array<() => Promise<void>> = [];

interface FakeGame {
  server: Server;
  port: number;
  received: string[];
}

/** `drop` closes every connection on its first command; `dropOnNth` closes it on that command only. */
function startGame(drop = false, dropOnNth = 0): Promise<FakeGame> {
  return new Promise((resolve) => {
    const received: string[] = [];
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type === SERVERDATA_AUTH) {
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_AUTH_RESPONSE, body: '' }));
          } else if (packet.type === SERVERDATA_EXECCOMMAND && packet.body !== '') {
            received.push(packet.body);
            if (drop || received.length === dropOnNth) {
              sock.destroy();
              return;
            }
            sock.write(
              encodePacket({
                id: packet.id,
                type: SERVERDATA_RESPONSE_VALUE,
                body: `done: ${packet.body}`,
              }),
            );
          } else if (packet.type === SERVERDATA_EXECCOMMAND && !drop) {
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      cleanup.push(
        () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      );
      resolve({ server, port: (server.address() as AddressInfo).port, received });
    });
  });
}

/** Wires the real queue to a real client whose journal events go through the real writer. */
async function startPipeline(game: FakeGame): Promise<RconClient> {
  const writer = new RedisJournalWriter(redis, { warn: vi.fn() });
  const sink = writer.sinkFor(serverId, PASSWORD);
  const client = new RconClient({
    host: '127.0.0.1',
    port: game.port,
    password: PASSWORD,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    connectTimeoutMs: 1_000,
    commandTimeoutMs: 1_000,
    journal: sink,
  });
  await client.connect();
  const queueRedis = redis.duplicate();
  const queue = new RconCommandQueue({
    redis: queueRedis,
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never,
    serverId,
    journal: sink,
    execute: (command, meta) => client.exec(command, meta),
    blockMs: 50,
  });
  await queue.start();
  cleanup.push(async () => {
    await queue.stop();
    queueRedis.disconnect();
    await client.close();
  });
  return client;
}

async function rowsFor(requestId: string) {
  return db
    .select()
    .from(rconCommandJournal)
    .where(eq(rconCommandJournal.requestId, requestId))
    .orderBy(rconCommandJournal.ts);
}

beforeAll(() => {
  if (!DATABASE_URL || !REDIS_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
});

beforeEach(() => {
  if (!DATABASE_URL || !REDIS_URL) return;
  serverId = randomUUID();
  stopFlush = false;
  const flushRedis = redis.duplicate();
  flushDone = runJournalFlush({
    redis: flushRedis,
    db,
    log: { warn: vi.fn(), error: vi.fn() },
    consumer: `test-${randomUUID()}`,
    shouldStop: () => stopFlush,
    blockMs: 50,
  }).finally(() => flushRedis.disconnect());
});

afterEach(async () => {
  stopFlush = true;
  await flushDone;
  for (const step of cleanup.splice(0).reverse()) await step();
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  redis?.disconnect();
});

describeIfDbAndRedis('RCON command journal pipeline', () => {
  it('journals a worker command with its source: one sent row, one replied row, nothing else', async () => {
    const game = await startGame();
    await startPipeline(game);
    const requestId = randomUUID();

    await enqueueRconCommand(
      redis,
      serverId,
      {
        command: 'AdminKick',
        args: ['76561198000000001', 'racism'],
        actorPlayerId: null,
        source: 'worker:automation',
      },
      requestId,
    );

    await vi.waitFor(async () => expect(await rowsFor(requestId)).toHaveLength(2), {
      timeout: 8_000,
    });
    const rows = await rowsFor(requestId);

    expect(game.received).toEqual(['AdminKick 76561198000000001 racism']);
    expect(rows.map((row) => row.phase).sort()).toEqual(['replied', 'sent']);
    for (const row of rows) {
      expect(row).toMatchObject({
        serverId,
        source: 'worker:automation',
        verb: 'AdminKick',
        argsRedacted: '76561198000000001 [text 6 chars]',
      });
    }
    const replied = rows.find((row) => row.phase === 'replied');
    expect(replied?.replyRedacted).toBe('done: AdminKick 76561198000000001 [text]');
    expect(replied?.replyBytes).toBe('done: AdminKick 76561198000000001 racism'.length);
    expect(replied?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('names an entry that carries no source legacy', async () => {
    const game = await startGame();
    await startPipeline(game);
    const requestId = randomUUID();

    await redis.xadd(
      `rcon:commands:${serverId}`,
      '*',
      'request',
      JSON.stringify({
        request_id: requestId,
        command: 'AdminEndMatch',
        args: [],
        actor_player_id: null,
        enqueued_at: new Date().toISOString(),
      }),
    );

    await vi.waitFor(async () => expect(await rowsFor(requestId)).toHaveLength(2), {
      timeout: 8_000,
    });
    expect((await rowsFor(requestId)).map((row) => row.source)).toEqual(['legacy', 'legacy']);
  });

  it('keeps the sent row of a command that was in flight when the connection died', async () => {
    const game = await startGame(true);
    await startPipeline(game);
    const requestId = randomUUID();

    await enqueueRconCommand(
      redis,
      serverId,
      { command: 'AdminEndMatch', args: [], source: 'api:server.map.end-match' },
      requestId,
    );

    await vi.waitFor(async () => expect(await rowsFor(requestId)).toHaveLength(2), {
      timeout: 8_000,
    });
    expect((await rowsFor(requestId)).map((row) => row.phase).sort()).toEqual([
      'sent',
      'socket_closed',
    ]);
    expect(game.received).toEqual(['AdminEndMatch']);
  });

  it('journals a refused command once, with the reason and no wire traffic', async () => {
    const game = await startGame();
    await startPipeline(game);
    const requestId = randomUUID();

    await redis.xadd(
      `rcon:commands:${serverId}`,
      '*',
      'request',
      JSON.stringify({
        request_id: requestId,
        command: 'AdminKick',
        args: ['76561198000000001', 'racism'],
        actor_player_id: null,
        enqueued_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      }),
      'source',
      'worker:log-ingest:kick-enforcement',
    );

    await vi.waitFor(async () => expect(await rowsFor(requestId)).toHaveLength(1), {
      timeout: 8_000,
    });
    const [row] = await rowsFor(requestId);

    expect(row).toMatchObject({
      phase: 'refused',
      reason: 'stale',
      verb: 'AdminKick',
      source: 'worker:log-ingest:kick-enforcement',
    });
    expect(game.received).toEqual([]);
  });

  it('never stores the connection password in any column, nor in the stream', async () => {
    const game = await startGame();
    await startPipeline(game);
    const requestId = randomUUID();

    await enqueueRconCommand(
      redis,
      serverId,
      {
        command: 'AdminBroadcast',
        args: [`my password is ${PASSWORD}`],
        source: 'api:server.broadcast',
      },
      requestId,
    );

    await vi.waitFor(async () => expect(await rowsFor(requestId)).toHaveLength(2), {
      timeout: 8_000,
    });
    const everything = JSON.stringify(
      await db.select().from(rconCommandJournal).where(eq(rconCommandJournal.serverId, serverId)),
    );

    expect(everything).not.toContain(PASSWORD);
    expect(game.received).toHaveLength(1);
  });

  it('writes the polls as per-minute rollups whose counts equal what the game received', async () => {
    const game = await startGame();
    const client = await startPipeline(game);

    for (let i = 0; i < 4; i += 1) await client.exec('ListPlayers', { source: 'poll' });
    for (let i = 0; i < 2; i += 1) await client.exec('ListSquads', { source: 'poll' });
    await client.exec('ShowServerInfo', { source: 'keepalive' });
    await client.close();

    const rows = () =>
      db.select().from(rconCommandJournal).where(eq(rconCommandJournal.serverId, serverId));
    const polled = (all: Awaited<ReturnType<typeof rows>>) =>
      all.filter((r) => r.phase === 'rollup').reduce((sum, r) => sum + (r.pollCount ?? 0), 0);
    // The rows reach the table through the stream and the flusher, in no fixed order.
    await vi.waitFor(
      async () => {
        const all = await rows();
        expect(polled(all)).toBe(7);
        expect(all.filter((r) => r.phase === 'replied')).toHaveLength(1);
      },
      { timeout: 8_000 },
    );
    const all = await rows();
    const rollups = all.filter((row) => row.phase === 'rollup');

    expect(game.received).toHaveLength(7);
    expect(rollups.reduce((sum, row) => sum + (row.pollCount ?? 0), 0)).toBe(game.received.length);
    // A minute boundary inside the test splits a verb over two rows: add them up per verb.
    const perVerb: Record<string, number> = {};
    for (const row of rollups) perVerb[row.verb] = (perVerb[row.verb] ?? 0) + (row.pollCount ?? 0);
    expect(perVerb).toEqual({ ListPlayers: 4, ListSquads: 2, ShowServerInfo: 1 });
    for (const row of rollups) {
      expect(row).toMatchObject({ pollErrors: 0, connectionId: client.connectionId });
      expect(row.durationMaxMs).toBeGreaterThanOrEqual(row.durationMs ?? 0);
      expect(row.ts.getTime() % 60_000).toBe(0);
    }
    // One full row for the first poll of the connection, none for the other six.
    expect(all.filter((row) => row.phase === 'replied')).toHaveLength(1);
    expect(JSON.stringify(all)).not.toContain('done: ListPlayers');
  });

  it('answers which commands were in flight at a connection drop with one query (the #176 replay)', async () => {
    const game = await startGame(false, 15);
    const client = await startPipeline(game);
    const requestIds = Array.from({ length: 15 }, () => randomUUID());

    for (const [index, requestId] of requestIds.entries()) {
      const outcome = client.exec(`AdminBroadcast batch ${index}`, {
        requestId,
        source: 'tool:probe',
      });
      if (index === 14) await expect(outcome).rejects.toThrow();
      else await outcome;
    }

    const inFlightAtDrop = () =>
      db
        .select({
          requestId: rconCommandJournal.requestId,
          connectionId: rconCommandJournal.connectionId,
        })
        .from(rconCommandJournal)
        .where(
          and(
            eq(rconCommandJournal.serverId, serverId),
            eq(rconCommandJournal.phase, 'socket_closed'),
          ),
        );
    await vi.waitFor(async () => expect(await inFlightAtDrop()).toHaveLength(1), {
      timeout: 8_000,
    });

    expect(await inFlightAtDrop()).toEqual([
      { requestId: requestIds[14], connectionId: client.connectionId },
    ]);
    expect(game.received).toHaveLength(15);
    expect(client.recentCommands().at(-1)).toMatchObject({
      verb: 'AdminBroadcast',
      phase: 'socket_closed',
      requestId: requestIds[14],
    });
  });

  it('does not store a row twice when the same entry is delivered again', async () => {
    const record = buildJournalRecord(
      serverId,
      {
        phase: 'sent',
        command: 'AdminEndMatch',
        requestId: randomUUID(),
        source: 'worker:test',
        actorPlayerId: null,
      },
      PASSWORD,
    );

    for (let delivery = 0; delivery < 2; delivery += 1) {
      await redis.xadd(RCON_JOURNAL_STREAM, '*', ...journalRecordToFields(record));
    }

    await vi.waitFor(
      async () => expect(await rowsFor(record.request_id as string)).toHaveLength(1),
      {
        timeout: 8_000,
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await rowsFor(record.request_id as string)).toHaveLength(1);
  });

  it('drops a malformed entry without a row and keeps consuming', async () => {
    const good = buildJournalRecord(serverId, {
      phase: 'sent',
      command: 'AdminEndMatch',
      requestId: randomUUID(),
      source: 'worker:test',
      actorPlayerId: null,
    });

    await redis.xadd(RCON_JOURNAL_STREAM, '*', 'phase', 'applied', 'verb', 'x');
    await redis.xadd(RCON_JOURNAL_STREAM, '*', ...journalRecordToFields(good));

    await vi.waitFor(async () => expect(await rowsFor(good.request_id as string)).toHaveLength(1), {
      timeout: 8_000,
    });
  });
});
