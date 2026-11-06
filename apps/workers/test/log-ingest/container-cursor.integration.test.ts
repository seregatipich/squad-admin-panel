import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { BridgeClient } from '@squad/bridge-client';
import {
  containerLogCursors,
  createDatabaseClient,
  events,
  serverSettings,
  servers,
} from '@squad/db';
import { runWorker, startWorker, type WorkerSpec } from '@squad/worker-kit';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from '../../../../packages/db/test/helpers/isolated-database.js';
import {
  saveContainerCursor,
  tailContainerWithCursor,
} from '../../src/log-ingest/container-cursor.js';

/**
 * Starts the real log-ingest worker against real Postgres and Redis with a fake host bridge, and
 * restarts it to check that a container tail resumes from the cursor it stored (finding A-WRK-3):
 * the first dial reads the last 100 lines, a later one asks for everything `since` the last
 * processed line, replays that line without ingesting it twice and reports a gap when the stream
 * resumes later than the cursor.
 */
interface FollowCall {
  name: string;
  params: { name: string; tail?: number; since?: string };
}

interface OpenFollow {
  send: (text: string) => void;
  end: () => void;
}

const harness = vi.hoisted(() => ({
  follows: [] as Array<{
    name: string;
    params: { name: string; tail?: number; since?: string };
    send: (text: string) => void;
    end: () => void;
  }>,
  /** `id` the fake `container_inspect` reports per container name; `null` is sent as no id at all. */
  containerIds: new Map<string, string | null>(),
  /** `State.StartedAt` the fake `container_inspect` reports per container name. */
  startedAt: new Map<string, string>(),
  /** Bridge error code a dial with `since` fails with, as a bridge build that refuses `since` does. */
  refuseSinceWith: undefined as string | undefined,
  /** Makes every dial fail with this message and the bridge error code `transport`. */
  failFollowWith: undefined as string | undefined,
  diagEmit: vi.fn().mockResolvedValue(undefined),
  persistCalls: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient() {
    let release: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      close: vi.fn(async () => release()),
      containerInspect: vi.fn(async ({ name }: { name: string }) => {
        const id = harness.containerIds.has(name) ? harness.containerIds.get(name) : 'id-1';
        return {
          ...(id === null ? {} : { id }),
          started_at: harness.startedAt.get(name) ?? 'start-1',
        };
      }),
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
      containerLogsFollow: vi.fn(
        async (
          params: FollowCall['params'],
          onFrame: (frame: { stream: string; data: string }) => void,
        ) => {
          harness.follows.push({
            name: params.name,
            params,
            send: (text) => onFrame({ stream: 'stdout', data: text }),
            end: () => release(),
          });
          if (harness.failFollowWith) {
            throw Object.assign(new Error(harness.failFollowWith), { code: 'transport' });
          }
          if (params.since && harness.refuseSinceWith) {
            throw Object.assign(new Error('since is not supported'), {
              code: harness.refuseSinceWith,
            });
          }
          await closed;
        },
      ),
    };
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
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('../../src/log-ingest/event-store.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/log-ingest/event-store.js')>();
  return {
    ...original,
    persistIsNewEvent: vi.fn((...args: Parameters<typeof original.persistIsNewEvent>) => {
      harness.persistCalls();
      return original.persistIsNewEvent(...args);
    }),
  };
});

/** A line that parses to exactly one `server.stopped` event, with the Docker timestamp in front. */
function stopLine(dockerTs: string, gameStamp: string): string {
  return `${dockerTs} [${gameStamp}][1]LogCore: FUnixPlatformMisc::RequestExit(bForce=false, ReturnCode=0)\n`;
}

const T1 = '2026-10-29T10:00:01.100000000Z';
const T2 = '2026-10-29T10:00:02.200000000Z';
const T3 = '2026-10-29T10:00:03.300000000Z';
const T4 = '2026-10-29T10:00:04.400000000Z';
/** What a resumed dial asks for: ten minutes of parser context before the cursor. */
const T2_CONTEXT = '2026-10-29T09:50:02.200000000Z';
const T3_CONTEXT = '2026-10-29T09:50:03.300000000Z';

describeIfDbAndRedis('log-ingest container tail cursor against Postgres and Redis', () => {
  const db = createDatabaseClient(process.env.DATABASE_URL as string);
  const serverIds: string[] = [];
  let spec: WorkerSpec;
  let stopSession: (() => Promise<void>) | undefined;

  async function createServer(target: typeof db = db): Promise<string> {
    const id = randomUUID();
    if (target === db) serverIds.push(id);
    await target
      .insert(servers)
      .values({ id, displayName: `cursor ${id}`, slug: `cursor-${id}`, status: 'running' });
    await target.insert(serverSettings).values({
      serverId: id,
      installPath: `/srv/${id}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
    return id;
  }

  /** Starts the worker once; the returned stop sends SIGTERM and waits for the clean exit. */
  async function startSession(databaseUrl = process.env.DATABASE_URL): Promise<void> {
    const signals = new EventEmitter();
    const exit = vi.fn();
    await startWorker(
      { ...spec, log: harness.log as never },
      { signalTarget: signals as never, exit, env: { ...process.env, DATABASE_URL: databaseUrl } },
    );
    stopSession = async () => {
      signals.emit('SIGTERM', 'SIGTERM');
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 15_000 });
      stopSession = undefined;
    };
  }

  async function nextFollow(
    serverId: string,
    alreadySeen: number,
  ): Promise<OpenFollow & FollowCall> {
    const name = `squad-${serverId}`;
    await vi.waitFor(
      () =>
        expect(harness.follows.filter((f) => f.name === name).length).toBeGreaterThan(alreadySeen),
      { timeout: 10_000 },
    );
    const follow = harness.follows.filter((f) => f.name === name)[alreadySeen];
    if (!follow) throw new Error('follow missing');
    return follow;
  }

  const eventCount = async (serverId: string) =>
    (await db.select().from(events).where(eq(events.serverId, serverId))).length;
  const gapEmits = () =>
    harness.diagEmit.mock.calls.filter(([e]) => e.kind === 'log_ingest.gap').map(([e]) => e);

  const storedCursor = async (serverId: string) =>
    (
      await db.select().from(containerLogCursors).where(eq(containerLogCursors.serverId, serverId))
    )[0];

  /** Runs one tail directly, without a worker, against the real database and the fake bridge. */
  const startTail = (serverId: string, containerId = 'id-1', flushIntervalMs = 50) =>
    tailContainerWithCursor(
      {
        db,
        log: harness.log as never,
        diag: { emit: harness.diagEmit } as never,
        openBridge: () => new BridgeClient({} as never),
        inspect: async () => ({ id: containerId }),
        track: (work) => work,
        flushIntervalMs,
      },
      { serverId, onLine: vi.fn(), onDead: vi.fn() },
    );

  /** First session: delivers T1..T3 and stops, which flushes the cursor. */
  async function deliverThreeLinesAndStop(serverId: string): Promise<void> {
    await startSession();
    const first = await nextFollow(serverId, 0);
    first.send(stopLine(T1, '2026.10.29-10.00.01:100'));
    first.send(stopLine(T2, '2026.10.29-10.00.02:200'));
    first.send(stopLine(T3, '2026.10.29-10.00.03:300'));
    await vi.waitFor(async () => expect(await eventCount(serverId)).toBe(3), { timeout: 20_000 });
    await stopSession?.();
  }

  beforeAll(async () => {
    delete process.env.APP_ENCRYPTION_KEY;
    delete process.env.GEOIP_DB_PATH;
    await import('../../src/log-ingest/index.js');
    spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  }, 30_000);

  beforeEach(() => {
    harness.follows.length = 0;
    harness.diagEmit.mockClear();
    harness.containerIds.clear();
    harness.startedAt.clear();
    harness.refuseSinceWith = undefined;
    harness.failFollowWith = undefined;
    harness.log.warn.mockClear();
    harness.persistCalls.mockClear();
  });

  afterAll(async () => {
    await stopSession?.();
    for (const id of serverIds) await db.delete(events).where(eq(events.serverId, id));
    for (const id of serverIds) await db.delete(servers).where(eq(servers.id, id));
    await db.$client.end();
  }, 30_000);

  it('(a) dials the last 100 lines, without since, when no cursor is stored', async () => {
    const serverId = await createServer();
    await startSession();

    const first = await nextFollow(serverId, 0);

    expect(first.params).toEqual({ name: `squad-${serverId}`, tail: 100 });
    await stopSession?.();
  }, 60_000);

  it('(b) resumes with since the last processed line after a restart', async () => {
    const serverId = await createServer();
    await deliverThreeLinesAndStop(serverId);
    harness.follows.length = 0;

    await startSession();
    const resumed = await nextFollow(serverId, 0);

    expect(resumed.params).toEqual({ name: `squad-${serverId}`, tail: 5000, since: T3_CONTEXT });
    const [stored] = await db
      .select()
      .from(containerLogCursors)
      .where(eq(containerLogCursors.serverId, serverId));
    expect(stored?.lastLineAt).toBe(T3);
    await stopSession?.();
  }, 90_000);

  it('(c) reports no gap and ingests the replayed cursor line once when the stream resumes at it', async () => {
    const serverId = await createServer();
    await deliverThreeLinesAndStop(serverId);
    harness.follows.length = 0;
    harness.persistCalls.mockClear();

    await startSession();
    const resumed = await nextFollow(serverId, 0);
    resumed.send(stopLine(T3, '2026.10.29-10.00.03:300'));
    resumed.send(stopLine(T4, '2026.10.29-10.00.04:400'));
    await vi.waitFor(async () => expect(await eventCount(serverId)).toBe(4), { timeout: 20_000 });

    expect(harness.persistCalls).toHaveBeenCalledTimes(1);
    expect(gapEmits()).toEqual([]);
    await stopSession?.();
  }, 90_000);

  it('(d) emits one log_ingest.gap when the stream resumes later than the cursor', async () => {
    const serverId = await createServer();
    await deliverThreeLinesAndStop(serverId);
    harness.follows.length = 0;

    await startSession();
    const resumed = await nextFollow(serverId, 0);
    resumed.send(stopLine(T4, '2026.10.29-10.00.04:400'));
    resumed.send(stopLine('2026-10-29T10:00:05.500000000Z', '2026.10.29-10.00.05:500'));
    await vi.waitFor(async () => expect(await eventCount(serverId)).toBe(5), { timeout: 20_000 });

    expect(gapEmits()).toEqual([
      expect.objectContaining({
        component: 'worker-log-ingest',
        kind: 'log_ingest.gap',
        severity: 'warn',
        serverId,
        payload: { container: `squad-${serverId}`, cursor: T3, first_line_at: T4 },
      }),
    ]);
    await stopSession?.();
  }, 90_000);

  it('(e) stores the cursor while lines flow, without waiting for the tail to stop', async () => {
    const serverId = await createServer();
    const stop = startTail(serverId);
    const first = await nextFollow(serverId, 0);

    first.send(stopLine(T1, '2026.10.29-10.00.01:100'));

    await vi.waitFor(async () => expect((await storedCursor(serverId))?.lastLineAt).toBe(T1), {
      timeout: 10_000,
    });
    stop();
  });

  it('keeps the cursor across a docker restart: same container id, new started_at', async () => {
    const serverId = await createServer();
    await deliverThreeLinesAndStop(serverId);
    harness.follows.length = 0;
    harness.startedAt.set(`squad-${serverId}`, 'start-2');

    await startSession();
    const resumed = await nextFollow(serverId, 0);
    await stopSession?.();

    expect(resumed.params).toEqual({ name: `squad-${serverId}`, tail: 5000, since: T3_CONTEXT });
  }, 90_000);

  it.each([
    ['empty', ''],
    ['missing', null],
  ])(
    'uses the stored cursor without an identity check when the bridge id is %s',
    async (_case, id) => {
      const serverId = await createServer();
      await deliverThreeLinesAndStop(serverId);
      harness.follows.length = 0;
      harness.containerIds.set(`squad-${serverId}`, id);

      await startSession();
      const resumed = await nextFollow(serverId, 0);
      resumed.send(stopLine(T4, '2026.10.29-10.00.04:400'));
      await vi.waitFor(async () => expect(await eventCount(serverId)).toBe(4), { timeout: 20_000 });
      await stopSession?.();

      expect(resumed.params).toEqual({ name: `squad-${serverId}`, tail: 5000, since: T3_CONTEXT });
      const [stored] = await db
        .select()
        .from(containerLogCursors)
        .where(eq(containerLogCursors.serverId, serverId));
      // The id the first session stored stays: an unknown id never overwrites a known one.
      expect(stored).toMatchObject({ lastLineAt: T4, containerId: 'id-1' });
    },
    90_000,
  );

  it('uses a stored cursor with an unknown id once the bridge reports an id', async () => {
    const serverId = await createServer();
    harness.containerIds.set(`squad-${serverId}`, null);
    await deliverThreeLinesAndStop(serverId);
    harness.follows.length = 0;
    harness.containerIds.set(`squad-${serverId}`, 'id-1');

    await startSession();
    const resumed = await nextFollow(serverId, 0);
    await stopSession?.();

    expect(resumed.params).toEqual({ name: `squad-${serverId}`, tail: 5000, since: T3_CONTEXT });
  }, 90_000);

  it('ignores the cursor of a recreated container: first-dial tail, no gap, cursor replaced', async () => {
    const serverId = await createServer();
    await deliverThreeLinesAndStop(serverId);
    harness.follows.length = 0;
    harness.containerIds.set(`squad-${serverId}`, 'id-2');

    await startSession();
    const resumed = await nextFollow(serverId, 0);
    resumed.send(stopLine(T4, '2026.10.29-10.00.04:400'));
    await vi.waitFor(async () => expect(await eventCount(serverId)).toBe(4), { timeout: 20_000 });
    await stopSession?.();

    expect(resumed.params).toEqual({ name: `squad-${serverId}`, tail: 100 });
    expect(gapEmits()).toEqual([]);
    const [stored] = await db
      .select()
      .from(containerLogCursors)
      .where(eq(containerLogCursors.serverId, serverId));
    expect(stored).toMatchObject({ lastLineAt: T4, containerId: 'id-2' });
  }, 90_000);

  it.each(['invalid_args', 'forbidden'])(
    'dials again without the cursor when the bridge refuses since with %s',
    async (code) => {
      const serverId = await createServer();
      await deliverThreeLinesAndStop(serverId);
      harness.follows.length = 0;
      harness.diagEmit.mockClear();
      harness.refuseSinceWith = code;

      await startSession();
      const refused = await nextFollow(serverId, 0);
      const redial = await nextFollow(serverId, 1);
      redial.send(stopLine(T4, '2026.10.29-10.00.04:400'));
      await vi.waitFor(async () => expect(await eventCount(serverId)).toBe(4), { timeout: 20_000 });
      await stopSession?.();

      expect(refused.params).toEqual({ name: `squad-${serverId}`, tail: 5000, since: T3_CONTEXT });
      expect(redial.params).toEqual({ name: `squad-${serverId}`, tail: 100 });
      expect(harness.log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ serverId, code }),
        expect.stringContaining('bridge refused since'),
      );
      expect(gapEmits()).toEqual([]);
      const lifecycle = harness.diagEmit.mock.calls
        .map(([event]) => event)
        .filter((event) => event.serverId === serverId && event.kind.startsWith('tail.'))
        .slice(0, 3);
      expect(lifecycle.map((event) => event.kind)).toEqual([
        'tail.started',
        'tail.stopped',
        'tail.started',
      ]);
      expect(lifecycle[1]?.payload).toEqual({
        container: `squad-${serverId}`,
        reason: 'since_refused',
        code,
      });
    },
    90_000,
  );

  it('moves the stored cursor forward only, except for another container', async () => {
    const serverId = await createServer();
    const stored = async () =>
      (
        await db
          .select()
          .from(containerLogCursors)
          .where(eq(containerLogCursors.serverId, serverId))
      )[0];
    const save = (lastLineAt: string, containerId: string) =>
      saveContainerCursor(db, { serverId, lastLineAt, containerId });

    await save(T3, 'id-1');
    await save(T1, 'id-1');
    expect(await stored()).toMatchObject({ lastLineAt: T3, containerId: 'id-1' });
    await save(T4, 'id-1');
    expect(await stored()).toMatchObject({ lastLineAt: T4 });
    await save(T1, 'id-2');
    expect(await stored()).toMatchObject({ lastLineAt: T1, containerId: 'id-2' });
  });

  it('does not let a late write with an unknown container id move the cursor back', async () => {
    const serverId = await createServer();
    await saveContainerCursor(db, { serverId, lastLineAt: T3, containerId: 'id-1' });

    await saveContainerCursor(db, { serverId, lastLineAt: T1, containerId: '' });
    expect(await storedCursor(serverId)).toMatchObject({ lastLineAt: T3, containerId: 'id-1' });

    await saveContainerCursor(db, { serverId, lastLineAt: T4, containerId: '' });
    expect(await storedCursor(serverId)).toMatchObject({ lastLineAt: T4, containerId: 'id-1' });

    // A recreated container (another non-empty id) replaces the cursor even with an older time.
    await saveContainerCursor(db, { serverId, lastLineAt: T1, containerId: 'id-2' });
    expect(await storedCursor(serverId)).toMatchObject({ lastLineAt: T1, containerId: 'id-2' });
  });

  it('keeps the tail alive when the cursor cannot be written, and stores it once it can', async () => {
    const serverId = await createServer();
    const guard = `block_cursor_${serverId.replaceAll('-', '_')}`;
    await db.execute(
      sql.raw(`CREATE FUNCTION ${guard}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.server_id = '${serverId}' THEN RAISE EXCEPTION 'cursor write blocked'; END IF;
          RETURN NEW;
        END $$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${guard} BEFORE INSERT OR UPDATE ON container_log_cursors
        FOR EACH ROW EXECUTE FUNCTION ${guard}()`),
    );
    const stop = startTail(serverId);
    try {
      const follow = await nextFollow(serverId, 0);
      follow.send(stopLine(T1, '2026.10.29-10.00.01:100'));
      await vi.waitFor(() =>
        expect(harness.log.warn).toHaveBeenCalledWith(
          expect.objectContaining({
            serverId,
            err: expect.stringContaining('container_log_cursors'),
          }),
          'container log cursor write failed',
        ),
      );

      follow.send(stopLine(T2, '2026.10.29-10.00.02:200'));
      await db.execute(sql.raw(`DROP TRIGGER ${guard} ON container_log_cursors`));
      await vi.waitFor(async () => expect((await storedCursor(serverId))?.lastLineAt).toBe(T2), {
        timeout: 10_000,
      });
    } finally {
      stop();
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${guard} ON container_log_cursors`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${guard}()`));
    }
  });

  it('resumes a replacement tail from the last line of the tail it replaced in the same tick', async () => {
    const serverId = await createServer();
    const guard = `slow_cursor_${serverId.replaceAll('-', '_')}`;
    await db.execute(
      sql.raw(`CREATE FUNCTION ${guard}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.server_id = '${serverId}' THEN PERFORM pg_sleep(0.4); END IF;
          RETURN NEW;
        END $$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${guard} BEFORE INSERT OR UPDATE ON container_log_cursors
        FOR EACH ROW EXECUTE FUNCTION ${guard}()`),
    );
    try {
      const stopFirst = startTail(serverId, 'id-1', 60_000);
      const first = await nextFollow(serverId, 0);
      first.send(stopLine(T1, '2026.10.29-10.00.01:100'));
      first.send(stopLine(T2, '2026.10.29-10.00.02:200'));

      stopFirst();
      const stopSecond = startTail(serverId, 'id-1', 60_000);
      const second = await nextFollow(serverId, 1);
      stopSecond();

      expect(second.params).toEqual({ name: `squad-${serverId}`, tail: 5000, since: T2_CONTEXT });
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${guard} ON container_log_cursors`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${guard}()`));
    }
  });

  it('dials the last 100 lines and keeps the tail alive when the cursor cannot be read', async () => {
    const isolated = await createIsolatedPackageTestDatabase(
      process.env.DATABASE_URL as string,
      'workers_cursor_read',
    );
    const isolatedDb = createDatabaseClient(isolated.url);
    try {
      const serverId = await createServer(isolatedDb);
      await isolatedDb.execute(
        sql.raw('ALTER TABLE container_log_cursors RENAME TO container_log_cursors_gone'),
      );

      await startSession(isolated.url);
      const follow = await nextFollow(serverId, 0);
      follow.send(stopLine(T1, '2026.10.29-10.00.01:100'));
      await vi.waitFor(
        async () =>
          expect(
            (await isolatedDb.select().from(events).where(eq(events.serverId, serverId))).length,
          ).toBe(1),
        { timeout: 20_000 },
      );

      expect(follow.params).toEqual({ name: `squad-${serverId}`, tail: 100 });
      expect(harness.log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ serverId }),
        'container log cursor unavailable; tail starts without since',
      );
    } finally {
      await stopSession?.();
      await isolatedDb.$client.end();
      await isolated.drop();
    }
  }, 90_000);

  it('reports a stream that ended on its own and one that failed, with their reasons', async () => {
    const endedId = await createServer();
    await deliverThreeLinesAndStop(endedId);
    harness.follows.length = 0;
    await startSession();
    const ended = await nextFollow(endedId, 0);
    expect(ended.params.since).toBe(T3_CONTEXT);
    ended.end();
    await vi.waitFor(
      () =>
        expect(harness.diagEmit).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: 'tail.stopped',
            serverId: endedId,
            payload: { container: `squad-${endedId}`, reason: 'stream-end' },
          }),
        ),
      { timeout: 10_000 },
    );
    await stopSession?.();

    harness.failFollowWith = 'bridge socket closed';
    const failedId = await createServer();
    await startSession();
    await nextFollow(failedId, 0);
    await vi.waitFor(
      () =>
        expect(harness.diagEmit).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: 'tail.stopped',
            serverId: failedId,
            payload: {
              container: `squad-${failedId}`,
              reason: 'stream-error',
              error: 'bridge socket closed',
            },
          }),
        ),
      { timeout: 10_000 },
    );
    await stopSession?.();
  }, 90_000);

  it('still dials again without the cursor when deleting it fails', async () => {
    const serverId = await createServer();
    await deliverThreeLinesAndStop(serverId);
    harness.follows.length = 0;
    harness.refuseSinceWith = 'invalid_args';
    const guard = `block_delete_${serverId.replaceAll('-', '_')}`;
    await db.execute(
      sql.raw(`CREATE FUNCTION ${guard}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'cursor delete blocked'; END $$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${guard} BEFORE DELETE ON container_log_cursors
        FOR EACH ROW WHEN (OLD.server_id = '${serverId}') EXECUTE FUNCTION ${guard}()`),
    );
    try {
      await startSession();
      const redial = await nextFollow(serverId, 1);

      await vi.waitFor(() =>
        expect(harness.log.warn).toHaveBeenCalledWith(
          expect.objectContaining({ serverId }),
          'container log cursor delete failed',
        ),
      );
      expect(redial.params).toEqual({ name: `squad-${serverId}`, tail: 100 });
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${guard} ON container_log_cursors`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${guard}()`));
      await stopSession?.();
    }
  }, 90_000);
});
