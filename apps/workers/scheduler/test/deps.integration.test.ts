import { randomUUID } from 'node:crypto';
import {
  configVersions,
  createDatabaseClient,
  rotationSchedule,
  scheduledTaskRuns,
  scheduledTasks,
  seedSchedule,
  servers,
} from '@squad/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { scheduledRestartClaimKey } from '../src/deps/scheduled-task.js';
import {
  createScheduledTaskDeps,
  loadEnabledRotationScheduleEntries,
  loadEnabledScheduledTasks,
  loadEnabledSeedScheduleEntries,
  pruneScheduledTaskRuns,
  withLayerRotationLock,
} from '../src/deps.js';
import { runScheduledTaskTick, type ScheduledTaskEntry } from '../src/scheduled-task-tick.js';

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

  await db.insert(seedSchedule).values([
    {
      serverId: liveServerId,
      startsAt: new Date('2026-01-01T00:00:00.000Z'),
      seedLayer: 'Sumari_Seed_v1',
      enabled: true,
    },
    {
      serverId: deletedServerId,
      startsAt: new Date('2026-01-01T00:00:00.000Z'),
      seedLayer: 'Sumari_Seed_v1',
      enabled: true,
    },
  ]);

  await db.insert(rotationSchedule).values([
    {
      serverId: liveServerId,
      scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
      layer: 'Yehorivka_RAAS_v11',
      enabled: true,
    },
    {
      serverId: deletedServerId,
      scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
      layer: 'Yehorivka_RAAS_v11',
      enabled: true,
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
  await db.delete(seedSchedule).where(eq(seedSchedule.serverId, liveServerId));
  await db.delete(seedSchedule).where(eq(seedSchedule.serverId, deletedServerId));
  await db.delete(rotationSchedule).where(eq(rotationSchedule.serverId, liveServerId));
  await db.delete(rotationSchedule).where(eq(rotationSchedule.serverId, deletedServerId));
  await db.delete(scheduledTasks).where(eq(scheduledTasks.serverId, liveServerId));
  await db.delete(scheduledTasks).where(eq(scheduledTasks.serverId, deletedServerId));
  await db.delete(servers).where(eq(servers.id, liveServerId));
  await db.delete(servers).where(eq(servers.id, deletedServerId));
  await db.delete(servers).where(eq(servers.id, externalServerId));
  await db.$client.end();
});

describeIfDb('scheduler loaders exclude soft-deleted servers (#1001)', () => {
  it('loadEnabledSeedScheduleEntries drops rows for a soft-deleted server', async () => {
    if (!db) throw new Error('database not configured');
    const rows = await loadEnabledSeedScheduleEntries(db);
    const serverIds = rows.map((row) => row.serverId);
    expect(serverIds).toContain(liveServerId);
    expect(serverIds).not.toContain(deletedServerId);
  });

  it('loadEnabledRotationScheduleEntries drops rows for a soft-deleted server', async () => {
    if (!db) throw new Error('database not configured');
    const rows = await loadEnabledRotationScheduleEntries(db);
    const serverIds = rows.map((row) => row.serverId);
    expect(serverIds).toContain(liveServerId);
    expect(serverIds).not.toContain(deletedServerId);
  });

  it('loadEnabledScheduledTasks drops rows for a soft-deleted server', async () => {
    if (!db) throw new Error('database not configured');
    const rows = await loadEnabledScheduledTasks(db);
    const serverIds = rows.map((row) => row.serverId);
    expect(serverIds).toContain(liveServerId);
    expect(serverIds).not.toContain(deletedServerId);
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

describeIfDb('withLayerRotationLock', () => {
  it('waits for the advisory lock the API config editor holds on LayerRotation.cfg', async () => {
    if (!db) throw new Error('database not configured');
    const database = db;
    const serverId = randomUUID();
    let releaseEditor: (() => void) | undefined;
    const editorHoldsLock = new Promise<void>((locked) => {
      // The key expression the API's config writer used before the lock moved into @squad/db;
      // the shared helper must keep producing the same key.
      void database.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended('config-write:' || ${serverId} || ':' || ${'LayerRotation.cfg'}, 0))`,
        );
        locked();
        await new Promise<void>((release) => {
          releaseEditor = release;
        });
      });
    });
    await editorHoldsLock;

    let workerRan = false;
    const worker = withLayerRotationLock(db, serverId, async () => {
      workerRan = true;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(workerRan).toBe(false);

    releaseEditor?.();
    await worker;
    expect(workerRan).toBe(true);
  });
});

describeIfDb('withLayerRotationLock config history', () => {
  const countVersions = async (serverId: string) => {
    if (!db) throw new Error('database not configured');
    const rows = await db
      .select({ id: configVersions.id })
      .from(configVersions)
      .where(eq(configVersions.serverId, serverId));
    return rows.length;
  };

  it('records one config_versions row per changed content and none for an unchanged file', async () => {
    if (!db) throw new Error('database not configured');
    await withLayerRotationLock(db, liveServerId, (recordVersion) =>
      recordVersion('Layer A\r\n', 'Профиль ротации «Тест»'),
    );
    expect(await countVersions(liveServerId)).toBe(1);

    await withLayerRotationLock(db, liveServerId, (recordVersion) =>
      recordVersion('Layer A\r\n', 'Профиль ротации «Тест»'),
    );
    expect(await countVersions(liveServerId)).toBe(1);

    await withLayerRotationLock(db, liveServerId, (recordVersion) =>
      recordVersion('Layer B\r\n', 'Профиль ротации «Тест»'),
    );
    const rows = await db
      .select()
      .from(configVersions)
      .where(eq(configVersions.serverId, liveServerId))
      .orderBy(configVersions.createdAt);
    expect(rows.map((row) => row.content)).toEqual(['Layer A\r\n', 'Layer B\r\n']);
    expect(rows[1]?.parentVersionId).toBe(rows[0]?.id);
    expect(rows[0]).toMatchObject({
      filename: 'LayerRotation.cfg',
      authorPlayerId: null,
      authorLabel: 'rotation-scheduler',
      message: 'Профиль ротации «Тест»',
    });
  });

  it('rolls the history row back when the disk write that follows it fails', async () => {
    if (!db) throw new Error('database not configured');
    const before = await countVersions(liveServerId);
    await expect(
      withLayerRotationLock(db, liveServerId, async (recordVersion) => {
        await recordVersion('Layer C\r\n', 'Профиль ротации «Тест»');
        throw new Error('disk write failed');
      }),
    ).rejects.toThrow('disk write failed');
    expect(await countVersions(liveServerId)).toBe(before);
  });
});
