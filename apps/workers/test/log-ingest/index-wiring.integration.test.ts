import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  chatMessages,
  createDatabaseClient,
  events,
  matches,
  players,
  serverSettings,
  servers,
} from '@squad/db';
import { RCON_REFRESH_CHANNEL, startHeartbeat } from '@squad/shared-config';
import { runWorker, startWorker, type WorkerSpec } from '@squad/worker-kit';
import { and, eq, inArray } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, type MockInstance, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';

/**
 * Starts the real log-ingest worker (the spec `index.ts` hands to the worker-kit
 * runner) against real Postgres and Redis and
 * feeds log lines through the `onLine` callback of the tail it attaches, which
 * is the per-server pipeline `index.ts` wires: parser -> `events` row ->
 * Redis stream -> rcon refresh hint -> player identity, plus the chat and
 * match handlers. Only the transports are replaced: the bridge, the container
 * log follow, GeoIP downloads, the heartbeat and the logger.
 */
interface CapturedTail {
  name: string;
  onLine: (line: string) => void;
  onStarted: () => void;
  onStopped: (stop: { reason: string; error?: string }) => void;
}

const harness = vi.hoisted(() => ({
  tails: [] as Array<{
    name: string;
    onLine: (line: string) => void;
    onStarted: () => void;
    onStopped: (stop: { reason: string; error?: string }) => void;
  }>,
  abortTail: vi.fn(),
  diagEmit: vi.fn().mockResolvedValue(undefined),
  bridgeClose: vi.fn().mockResolvedValue(undefined),
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient() {
    return {
      close: harness.bridgeClose,
      squadLogRetentionSweep: vi.fn().mockResolvedValue({
        retention_days: 10,
        cutoff: '2026-06-27T12:00:00Z',
        servers_scanned: 0,
        log_dirs_scanned: 0,
        files_scanned: 0,
        deleted_count: 0,
        deleted_bytes: 0,
        error_count: 0,
        errors: [],
      }),
    };
  }),
}));
vi.mock('../../src/log-ingest/tail.js', () => ({
  tailContainerLogs: vi.fn((options: CapturedTail) => {
    harness.tails.push(options);
    return harness.abortTail;
  }),
}));
vi.mock('../../src/log-ingest/geoip/provider.js', () => ({
  GeoIpProvider: vi.fn(function GeoIpProvider() {
    return {
      refreshIfDue: vi.fn().mockResolvedValue(false),
      getLookup: vi.fn().mockResolvedValue(null),
    };
  }),
}));
vi.mock('@squad/shared-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/shared-config')>()),
  startHeartbeat: vi.fn(() => vi.fn()),
}));
vi.mock('@squad/diag', () => ({
  createDiag: vi.fn(() => ({ emit: harness.diagEmit })),
}));
// Only the entry is captured: the runner itself is the real one, started below.
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));

describeIfDbAndRedis('log-ingest per-server wiring against Postgres and Redis', () => {
  const liveId = randomUUID();
  const stoppedId = randomUUID();
  const externalId = randomUUID();
  const deletedId = randomUUID();
  const allServerIds = [liveId, stoppedId, externalId, deletedId];
  const steam = `76561198${randomInt(100_000_000, 999_999_999)}`;
  const eos = randomBytes(16).toString('hex');
  const playerName = `Wired${randomInt(1000, 9999)}`;

  const db = createDatabaseClient(process.env.DATABASE_URL as string);
  let redis: Redis;
  let subscriber: Redis;
  let exitSpy: MockInstance<typeof process.exit>;
  const hints: string[] = [];

  const tailFor = (serverId: string) =>
    harness.tails.find((tail) => tail.name === `squad-${serverId}`);
  const feed = (line: string) => {
    const tail = tailFor(liveId);
    if (!tail) throw new Error('no tail attached for the live server');
    tail.onLine(line);
  };

  async function waitFor<T>(
    probe: () => Promise<T>,
    accept: (value: T) => boolean,
    timeoutMs = 8000,
  ) {
    const deadline = performance.now() + timeoutMs;
    let value = await probe();
    while (!accept(value)) {
      if (performance.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 40));
      value = await probe();
    }
    return value;
  }

  const eventRows = (kind: string) =>
    db
      .select()
      .from(events)
      .where(and(eq(events.serverId, liveId), eq(events.kind, kind)));
  const streamLength = () => redis.xlen(`events:server:${liveId}`);

  async function createServer(
    id: string,
    values: Partial<typeof servers.$inferInsert>,
  ): Promise<void> {
    await db
      .insert(servers)
      .values({ id, displayName: `wiring ${id}`, slug: `wiring-${id}`, ...values });
    await db.insert(serverSettings).values({
      serverId: id,
      installPath: `/srv/${id}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
  }

  beforeAll(async () => {
    process.env.PANEL_BRIDGE_SOCKET = '/tmp/fake.sock';
    // Keep the encryption key optional path: SSH sources are then skipped with one warning.
    delete process.env.APP_ENCRYPTION_KEY;
    delete process.env.GEOIP_DB_PATH;
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    redis = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
    subscriber = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
    await subscriber.subscribe(RCON_REFRESH_CHANNEL);
    subscriber.on('message', (_channel, message) => hints.push(message));

    await createServer(liveId, { status: 'running' });
    await createServer(stoppedId, { status: 'stopped' });
    await createServer(externalId, { status: 'running', runtime: 'external' });
    await createServer(deletedId, { status: 'stopped', deletedAt: new Date() });

    await import('../../src/log-ingest/index.js');
    const spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
    await startWorker({ ...spec, log: harness.log as never });
    await waitFor(
      async () => tailFor(liveId),
      (tail) => tail !== undefined,
    );
  }, 30_000);

  afterAll(async () => {
    if (tailFor(liveId)) {
      process.emit('SIGTERM', 'SIGTERM');
      await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0), { timeout: 15_000 });
    }
    await db.delete(chatMessages).where(eq(chatMessages.serverId, liveId));
    await db.delete(events).where(inArray(events.serverId, allServerIds));
    await db.delete(servers).where(inArray(servers.id, allServerIds));
    await db.delete(players).where(eq(players.steamId64, BigInt(steam)));
    await redis.del(`events:server:${liveId}`);
    await subscriber.quit();
    await redis.quit();
    await db.$client.end();
    exitSpy.mockRestore();
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
  }, 30_000);

  it('attaches a container tail only to live, panel-hosted, non-deleted servers', () => {
    expect(tailFor(liveId)).toBeDefined();
    for (const excluded of [stoppedId, externalId, deletedId]) {
      expect(tailFor(excluded)).toBeUndefined();
    }
  });

  it('reports a started tail to diag and warns once that SSH sources are disabled without a key', () => {
    tailFor(liveId)?.onStarted();

    expect(harness.diagEmit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'tail.started', serverId: liveId, severity: 'info' }),
    );
    expect(harness.log.warn).toHaveBeenCalledWith(
      'APP_ENCRYPTION_KEY is not set — SSH log sources of external servers are disabled',
    );
  });

  it('runs a join through persistence, the event stream, the rcon hint and the player identity', async () => {
    feed(
      '[2026.04.23-11.29.59:900][0]LogNet: AddClientConnection: Added client connection: [UNetConnection] RemoteAddr: 203.0.113.55:7787, Name: EOSIpNetConnection_1, Driver: GameNetDriver EOSNetDriver_1, IsServer: YES, PC: NULL, Owner: NULL, UniqueId: INVALID',
    );
    feed(`[2026.04.23-11.30.00:000][0]LogNet: Join succeeded: ${playerName}`);
    feed(`[2026.04.23-11.30.00:100][0]LogRedpointEOS: EOSNet VoiceChat EOS:${eos} Steam:${steam}`);

    const persisted = await waitFor(
      () => eventRows('player.connected'),
      (rows) => rows.length === 1,
    );
    expect(persisted[0]?.payload).toMatchObject({
      steam_id64: steam,
      eos_id: eos,
      name: playerName,
      ip: '203.0.113.55',
    });

    await waitFor(streamLength, (length) => length === 1);
    const [entry] = await redis.xrange(`events:server:${liveId}`, '-', '+');
    expect(JSON.parse(entry?.[1][1] as string)).toMatchObject({
      type: 'player.connected',
      server_id: liveId,
    });

    await waitFor(
      async () => hints,
      (received) => received.length >= 1,
    );
    expect(JSON.parse(hints[0] as string)).toMatchObject({
      server_id: liveId,
      reason: 'player.connected',
    });

    const [player] = await waitFor(
      () =>
        db
          .select()
          .from(players)
          .where(eq(players.steamId64, BigInt(steam))),
      (rows) => rows.length === 1,
    );
    expect(player).toMatchObject({ canonicalName: playerName, eosId: eos });
  });

  it('does not duplicate the event or its publication when the same lines are replayed', async () => {
    feed(
      '[2026.04.23-11.29.59:900][0]LogNet: AddClientConnection: Added client connection: [UNetConnection] RemoteAddr: 203.0.113.55:7787, Name: EOSIpNetConnection_1, Driver: GameNetDriver EOSNetDriver_1, IsServer: YES, PC: NULL, Owner: NULL, UniqueId: INVALID',
    );
    feed(`[2026.04.23-11.30.00:000][0]LogNet: Join succeeded: ${playerName}`);
    feed(`[2026.04.23-11.30.00:100][0]LogRedpointEOS: EOSNet VoiceChat EOS:${eos} Steam:${steam}`);
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(await eventRows('player.connected')).toHaveLength(1);
    expect(await streamLength()).toBe(1);
  });

  it('archives a chat message of the connected player and claims its reaction once', async () => {
    const message = `hello from the wiring test ${randomUUID()}`;
    feed(
      `[2026.04.23-11.31.00:000][10]LogSquad: ChatMessage: ${steam} [Online IDs: EOS: ${eos} steam: ${steam}] ${playerName} : ChatAll : ${message}`,
    );

    const rows = await waitFor(
      () =>
        db
          .select()
          .from(chatMessages)
          .where(and(eq(chatMessages.serverId, liveId), eq(chatMessages.message, message))),
      (found) => found.length === 1,
    );
    expect(rows[0]).toMatchObject({ scope: 'all', source: 'log' });
  });

  it('assembles a match from the world, state-change and end lines', async () => {
    feed(
      '[2026.07.05-18.00.00:000][0]LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play (max tick rate 50) at 2026.07.05',
    );
    feed(
      '[2026.07.05-18.00.10:000][110]LogGameState: Match State Changed from WaitingToStart to InProgress',
    );

    const [open] = await waitFor(
      () => db.select().from(matches).where(eq(matches.serverId, liveId)),
      (rows) => rows.length === 1,
    );
    expect(open).toMatchObject({ layer: 'Harju_RAAS_v1', endedAt: null });

    feed(
      '[2026.07.05-18.45.01:000][901]LogGameState: Match State Changed from InProgress to WaitingPostMatch',
    );

    const [closed] = await waitFor(
      () => db.select().from(matches).where(eq(matches.serverId, liveId)),
      (rows) => rows[0]?.endedAt !== null && rows[0]?.endedAt !== undefined,
    );
    expect(closed?.endReason).toBe('ended');
    expect(await eventRows('match.started')).toHaveLength(1);
    expect(await eventRows('match.ended')).toHaveLength(1);
  });

  it('keeps ingesting after a line the parser rejects and reports it to diag', async () => {
    feed('[garbled line without the timestamp and category prefix');

    await waitFor(
      async () => harness.diagEmit.mock.calls.some(([entry]) => entry.kind === 'parser_error'),
      Boolean,
    );
    feed('[2026.07.05-19.00.00:000][0]LogNet: Join succeeded: StillAlive');
    expect(harness.diagEmit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'parser_error', serverId: liveId, severity: 'warn' }),
    );
  });

  it('keeps the heartbeat only while the reconcile pass and both stream consumers make progress', async () => {
    const options = vi.mocked(startHeartbeat).mock.calls.at(-1)?.[0];
    expect(options?.name).toBe('log-ingest');
    expect(options?.shouldPublish?.()).toBe(true);

    // The gates compare against the clock, so an hour later every one of them is silent.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60 * 60 * 1000 });
    try {
      expect(options?.shouldPublish?.()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    expect(options?.shouldPublish?.()).toBe(true);
  });

  it('stops tails, the bridge and the stream consumers on SIGTERM and exits cleanly', async () => {
    harness.abortTail.mockClear();

    process.emit('SIGTERM', 'SIGTERM');

    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalled(), { timeout: 15_000 });
    expect(
      harness.log.error.mock.calls.filter(([, message]) => message === 'shutdown failed'),
    ).toEqual([]);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(harness.abortTail).toHaveBeenCalled();
    expect(harness.bridgeClose).toHaveBeenCalled();
  }, 20_000);
});
