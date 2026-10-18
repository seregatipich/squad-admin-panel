import { randomUUID } from 'node:crypto';
import { createDatabaseClient, scheduledTaskRuns, scheduledTasks, servers } from '@squad/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { scheduledRestartClaimKey } from '../../src/scheduler/deps/scheduled-task.js';
import {
  createScheduledTaskDeps,
  loadEnabledScheduledTasks,
  pruneScheduledTaskRuns,
} from '../../src/scheduler/deps.js';
import {
  runScheduledTaskTick,
  type ScheduledTaskEntry,
} from '../../src/scheduler/scheduled-task-tick.js';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

const REQUEST_ID = 'scheduled-task:fixture:2026-07-11T10:00:00.000Z';

/** In-memory stand-in for the Redis calls the scheduled-task deps make (`get`, `set ... NX`, `del`). */
function fakeClaimRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string, ..._options: unknown[]) => {
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    del: async (key: string) => (store.delete(key) ? 1 : 0),
    xadd: async () => '0-1',
  };
}

const liveServerId = randomUUID();
const deletedServerId = randomUUID();
const externalServerId = randomUUID();

beforeAll(async () => {
  if (!db) return;
  await db.insert(servers).values([
    {
      id: liveServerId,
      displayName: 'Deps loader — live',
      slug: `deps-loader-live-${liveServerId}`,
    },
    {
      id: deletedServerId,
      displayName: 'Deps loader — deleted',
      slug: `deps-loader-deleted-${deletedServerId}`,
      deletedAt: new Date(),
    },
    {
      id: externalServerId,
      displayName: 'Deps loader — external',
      slug: `deps-loader-external-${externalServerId}`,
      runtime: 'external',
    },
  ]);

  await db.insert(scheduledTasks).values([
    {
      serverId: liveServerId,
      name: 'Deps loader task — live',
      taskType: 'broadcast',
      params: { message: 'hi' },
      scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
      enabled: true,
    },
    {
      // A row of a task type removed in #206; the constraint still admits it until a migration
      // deletes such rows, and the loader must never hand it to the tick.
      serverId: liveServerId,
      name: 'Deps loader task — legacy layer',
      taskType: 'set_next_layer',
      params: { layer: 'Yehorivka_RAAS_v11' },
      scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
      enabled: true,
    },
    {
      serverId: deletedServerId,
      name: 'Deps loader task — deleted',
      taskType: 'broadcast',
      params: { message: 'hi' },
      scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
      enabled: true,
    },
  ]);
});

afterAll(async () => {
  if (!db) return;
  await db.delete(scheduledTasks).where(eq(scheduledTasks.serverId, liveServerId));
  await db.delete(scheduledTasks).where(eq(scheduledTasks.serverId, deletedServerId));
  await db.delete(servers).where(eq(servers.id, liveServerId));
  await db.delete(servers).where(eq(servers.id, deletedServerId));
  await db.delete(servers).where(eq(servers.id, externalServerId));
  await db.$client.end();
});

describeIfDb('scheduler loaders exclude soft-deleted servers (#1001)', () => {
  it('loadEnabledScheduledTasks drops rows for a soft-deleted server', async () => {
    if (!db) throw new Error('database not configured');
    const rows = await loadEnabledScheduledTasks(db);
    const serverIds = rows.map((row) => row.serverId);
    expect(serverIds).toContain(liveServerId);
    expect(serverIds).not.toContain(deletedServerId);
  });

  it('loadEnabledScheduledTasks skips rows of the removed layer task types (#206)', async () => {
    if (!db) throw new Error('database not configured');
    const names = (await loadEnabledScheduledTasks(db)).map((row) => row.name);
    expect(names).toContain('Deps loader task — live');
    expect(names).not.toContain('Deps loader task — legacy layer');
  });

  it('restartServer refuses a soft-deleted server instead of retrying forever (#1001)', async () => {
    if (!db) throw new Error('database not configured');
    const deps = createScheduledTaskDeps(
      db,
      fakeClaimRedis() as never,
      { containerStop: async () => undefined, containerStart: async () => undefined } as never,
    );
    await expect(deps.restartServer(deletedServerId, REQUEST_ID)).rejects.toThrow(
      /not found or deleted/,
    );
  });

  it('restartServer still refuses an external server', async () => {
    if (!db) throw new Error('database not configured');
    const deps = createScheduledTaskDeps(
      db,
      fakeClaimRedis() as never,
      { containerStop: async () => undefined, containerStart: async () => undefined } as never,
    );
    await expect(deps.restartServer(externalServerId, REQUEST_ID)).rejects.toThrow(/is external/);
  });
});

describeIfDb('restartServer and run retention (#1002, #1016)', () => {
  it('restartServer leaves the status of a server deleted during the restart alone', async () => {
    if (!db) throw new Error('database not configured');
    const database = db;
    const racingServerId = randomUUID();
    await database.insert(servers).values({
      id: racingServerId,
      displayName: 'Deps loader — deleted mid-restart',
      slug: `deps-loader-racing-${racingServerId}`,
    });
    const bridge = {
      containerStop: async () => undefined,
      // The operator deletes the server while its container restarts.
      containerStart: async () => {
        await database
          .update(servers)
          .set({ status: 'stopped', deletedAt: new Date() })
          .where(eq(servers.id, racingServerId));
      },
      containerInspect: async () => ({ state: 'exited', running: false }),
    };
    const deps = createScheduledTaskDeps(db, fakeClaimRedis() as never, bridge as never);

    try {
      await expect(deps.restartServer(racingServerId, REQUEST_ID)).resolves.toBeUndefined();
      const [row] = await db
        .select({ status: servers.status })
        .from(servers)
        .where(eq(servers.id, racingServerId));
      expect(row?.status).toBe('stopped');
    } finally {
      await db.delete(servers).where(eq(servers.id, racingServerId));
    }
  });

  it('restartServer flips the server status to starting', async () => {
    if (!db) throw new Error('database not configured');
    const bridge = {
      containerStop: async () => undefined,
      containerStart: async () => undefined,
      containerInspect: async () => ({ state: 'exited', running: false }),
    };
    const deps = createScheduledTaskDeps(db, fakeClaimRedis() as never, bridge as never);
    await deps.restartServer(liveServerId, REQUEST_ID);
    const row = await db.query.servers.findFirst({
      where: eq(servers.id, liveServerId),
      columns: { status: true },
    });
    expect(row?.status).toBe('starting');
  });

  it('restartServer restarts once per request id and skips a replay of the same occurrence', async () => {
    if (!db) throw new Error('database not configured');
    const bridge = {
      containerStop: vi.fn(async () => undefined),
      containerStart: vi.fn(async () => undefined),
      containerInspect: async () => ({ state: 'exited', running: false }),
    };
    const deps = createScheduledTaskDeps(db, fakeClaimRedis() as never, bridge as never);

    await deps.restartServer(liveServerId, REQUEST_ID);
    await deps.restartServer(liveServerId, REQUEST_ID);
    expect(bridge.containerStart).toHaveBeenCalledTimes(1);

    await deps.restartServer(liveServerId, `${REQUEST_ID}-next`);
    expect(bridge.containerStart).toHaveBeenCalledTimes(2);
  });

  it('restartServer releases its claim when the restart fails so the retry can run', async () => {
    if (!db) throw new Error('database not configured');
    const bridge = {
      containerStop: vi.fn(async () => undefined),
      containerStart: vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('bridge down'))
        .mockResolvedValue(undefined),
      containerInspect: async () => ({ state: 'exited', running: false }),
    };
    const redis = fakeClaimRedis();
    const deps = createScheduledTaskDeps(db, redis as never, bridge as never);

    await expect(deps.restartServer(liveServerId, REQUEST_ID)).rejects.toThrow('bridge down');
    expect(redis.store.has(scheduledRestartClaimKey(REQUEST_ID))).toBe(false);

    await deps.restartServer(liveServerId, REQUEST_ID);
    expect(bridge.containerStart).toHaveBeenCalledTimes(2);
  });

  it('does not restart a second time when the cursor write failed after the first restart', async () => {
    if (!db) throw new Error('database not configured');
    const bridge = {
      containerStop: vi.fn(async () => undefined),
      containerStart: vi.fn(async () => undefined),
      containerInspect: async () => ({ state: 'exited', running: false }),
    };
    const realDeps = createScheduledTaskDeps(db, fakeClaimRedis() as never, bridge as never);
    const entry: ScheduledTaskEntry = {
      id: randomUUID(),
      serverId: liveServerId,
      serverName: 'Deps loader — live',
      name: 'replay fixture',
      taskType: 'restart',
      params: {},
      scheduledAt: new Date('2026-07-11T10:00:00.000Z'),
      recurrence: null,
      lastExecutedAt: null,
      rotationIndex: 0,
      createdBy: null,
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
    };
    const deps = {
      ...realDeps,
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: async () => [entry],
      isDepotUpdating: async () => false,
      setLastExecutedAt: vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('connection reset'))
        .mockResolvedValue(undefined),
      recordRun: async () => undefined,
      writeAuditEntry: async () => undefined,
      diag: { emit: async () => undefined },
    };

    await runScheduledTaskTick(deps);
    await runScheduledTaskTick(deps);

    expect(deps.setLastExecutedAt).toHaveBeenCalledTimes(2);
    expect(bridge.containerStart).toHaveBeenCalledTimes(1);
  });

  it('pruneScheduledTaskRuns deletes only runs older than the cutoff', async () => {
    if (!db) throw new Error('database not configured');
    const [task] = await db
      .insert(scheduledTasks)
      .values({
        serverId: liveServerId,
        name: 'prune fixture',
        taskType: 'restart',
        params: {},
        scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
      })
      .returning({ id: scheduledTasks.id });
    if (!task) throw new Error('fixture not inserted');
    await db.insert(scheduledTaskRuns).values([
      { taskId: task.id, executedAt: new Date('2020-01-01T00:00:00.000Z'), status: 'failed' },
      { taskId: task.id, executedAt: new Date('2026-06-01T00:00:00.000Z'), status: 'failed' },
    ]);
    await pruneScheduledTaskRuns(db, new Date('2025-01-01T00:00:00.000Z'));
    const left = await db
      .select({ executedAt: scheduledTaskRuns.executedAt })
      .from(scheduledTaskRuns)
      .where(eq(scheduledTaskRuns.taskId, task.id));
    expect(left).toHaveLength(1);
    expect(left[0]?.executedAt.getUTCFullYear()).toBe(2026);
  });
});
