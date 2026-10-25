import { randomUUID } from 'node:crypto';
import {
  auditLog,
  createDatabaseClient,
  type DatabaseClient,
  scheduledTaskRuns,
  scheduledTasks,
  seasons,
  servers,
} from '@squad/db';
import { rconCommandStream } from '@squad/shared-types';
import { eq, inArray } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createScheduledTaskDeps,
  createSeasonFinalizeDeps,
  isDepotUpdating,
  loadEnabledScheduledTasks,
  scheduledRestartClaimKey,
} from '../../src/scheduler/deps.js';
import {
  runScheduledTaskTick,
  scheduledTaskRequestId,
} from '../../src/scheduler/scheduled-task-tick.js';

/**
 * The scheduler's remaining persistence layer against real Postgres and Redis:
 * the depot helper, the scheduled-restart loader, cursor, claim and run writes
 * behind `createScheduledTaskDeps`, and the season-finalize loader and cache
 * invalidation.
 */

describeIfDbAndRedis('scheduler deps against Postgres and Redis', () => {
  const tag = randomUUID().slice(0, 8);
  const serverIds: string[] = [];
  const seasonIds: string[] = [];
  const redisKeys: string[] = [];
  let db: DatabaseClient;
  let redis: Redis;

  beforeAll(() => {
    db = createDatabaseClient(process.env.DATABASE_URL as string);
    redis = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
  });

  afterAll(async () => {
    await redis.del(...redisKeys, ...serverIds.map(rconCommandStream));
    await db.delete(seasons).where(inArray(seasons.id, seasonIds));
    await db.delete(servers).where(inArray(servers.id, serverIds));
    await redis.quit();
    await db.$client.end();
  });

  async function createServer(
    overrides: Partial<typeof servers.$inferInsert> = {},
  ): Promise<string> {
    const id = randomUUID();
    serverIds.push(id);
    await db
      .insert(servers)
      .values({ id, displayName: `Server ${tag}`, slug: `sched-${tag}-${id}`, ...overrides });
    return id;
  }

  async function streamEntries(serverId: string) {
    return redis.xrange(rconCommandStream(serverId), '-', '+');
  }

  async function taskRow(taskId: string) {
    const [row] = await db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId));
    if (!row) throw new Error(`task ${taskId} vanished`);
    return row;
  }

  async function runsOf(taskId: string) {
    return db
      .select()
      .from(scheduledTaskRuns)
      .where(eq(scheduledTaskRuns.taskId, taskId))
      .orderBy(scheduledTaskRuns.executedAt);
  }

  async function auditsOf(taskId: string) {
    return db
      .select({ actionType: auditLog.actionType })
      .from(auditLog)
      .where(eq(auditLog.targetId, taskId));
  }

  describe('shared helpers', () => {
    it('reports a depot update exactly while its marker key exists', async () => {
      // The marker is shared by every suite on this Redis database: only the read is exercised.
      const queried: string[] = [];
      const marker = (value: string | null) => ({
        get: async (key: string) => {
          queried.push(key);
          return value;
        },
      });

      expect(await isDepotUpdating(marker(null))).toBe(false);
      expect(await isDepotUpdating(marker('1'))).toBe(true);
      expect(queried).toEqual(['depot:updating', 'depot:updating']);
    });
  });

  describe('scheduled tasks', () => {
    function fakeBridge() {
      const control = { failStart: false };
      const bridge = {
        containerStop: vi.fn().mockResolvedValue(undefined),
        containerStart: vi.fn().mockImplementation(async () => {
          if (control.failStart) throw new Error('bridge unavailable');
        }),
        containerInspect: vi.fn().mockResolvedValue({ running: false }),
      };
      return { control, bridge };
    }

    function depotRedis() {
      const control = { depotUpdating: false };
      const wrapper = {
        // Simulated: the real marker key is shared with every suite on this Redis database.
        get: async (key: string) =>
          key === 'depot:updating' ? (control.depotUpdating ? '1' : null) : redis.get(key),
        set: ((...args: Parameters<Redis['set']>) => {
          redisKeys.push(String(args[0]));
          return redis.set(...args);
        }) as Redis['set'],
        del: ((...args: Parameters<Redis['del']>) => redis.del(...args)) as Redis['del'],
      };
      return { control, wrapper };
    }

    function tickDeps(
      wrapper: ReturnType<typeof depotRedis>['wrapper'],
      bridge: ReturnType<typeof fakeBridge>['bridge'],
      taskServerIds: string[],
    ) {
      const base = createScheduledTaskDeps(db, wrapper, bridge);
      return {
        ...base,
        diag: { emit: vi.fn().mockResolvedValue(undefined) },
        // Confine the tick to this test's servers: the shared database holds other suites' tasks.
        loadEnabledTasks: async () =>
          (await base.loadEnabledTasks()).filter((task) => taskServerIds.includes(task.serverId)),
      };
    }

    async function createTask(
      serverId: string,
      values: Partial<typeof scheduledTasks.$inferInsert> = {},
    ): Promise<string> {
      const [row] = await db
        .insert(scheduledTasks)
        .values({
          serverId,
          name: `task ${tag}`,
          taskType: 'restart',
          params: {},
          scheduledAt: new Date('2026-06-01T10:00:00Z'),
          ...values,
        })
        .returning({ id: scheduledTasks.id });
      return (row as { id: string }).id;
    }

    it('loads only enabled restart tasks of live servers', async () => {
      const serverId = await createServer();
      const deletedServer = await createServer({ deletedAt: new Date() });
      const enabled = await createTask(serverId, { recurrence: '0 4 * * *', scheduledAt: null });
      const disabled = await createTask(serverId, { enabled: false });
      const onDeleted = await createTask(deletedServer);
      const broadcast = await createTask(serverId, {
        taskType: 'broadcast',
        params: { message: 'hi' },
      });

      const loaded = (await loadEnabledScheduledTasks(db)).filter((task) =>
        [enabled, disabled, onDeleted, broadcast].includes(task.id),
      );

      expect(loaded).toEqual([
        {
          id: enabled,
          serverId,
          scheduledAt: null,
          recurrence: '0 4 * * *',
          lastExecutedAt: null,
          createdAt: expect.any(Date),
        },
      ]);
    });

    // #253: the check constraint still admits 'broadcast' until #254 narrows it.
    it('never runs a seeded broadcast row and never enqueues AdminBroadcast', async () => {
      const serverId = await createServer();
      const oneOff = await createTask(serverId, {
        taskType: 'broadcast',
        params: { message: 'Leftover one-off' },
      });
      const recurring = await createTask(serverId, {
        taskType: 'broadcast',
        params: { messages: ['a', 'b'] },
        scheduledAt: null,
        recurrence: '* * * * *',
        createdAt: new Date('2026-06-01T00:00:00Z'),
      });
      const { wrapper } = depotRedis();
      const { bridge } = fakeBridge();
      const deps = tickDeps(wrapper, bridge, [serverId]);

      expect(
        await runScheduledTaskTick({ ...deps, now: new Date('2026-06-01T10:00:30Z') }),
      ).toEqual({ executed: 0, skippedDepotUpdate: 0, failed: 0 });

      expect(await streamEntries(serverId)).toEqual([]);
      expect(bridge.containerStop).not.toHaveBeenCalled();
      expect(bridge.containerStart).not.toHaveBeenCalled();
      for (const taskId of [oneOff, recurring]) {
        expect(await runsOf(taskId)).toEqual([]);
        expect(await auditsOf(taskId)).toEqual([]);
        expect(await taskRow(taskId)).toMatchObject({ lastExecutedAt: null, rotationIndex: 0 });
      }
    });

    it('runs a due restart once: bridge restart, server status, cursor, run and audit', async () => {
      const serverId = await createServer();
      const taskId = await createTask(serverId);
      const { wrapper } = depotRedis();
      const { bridge } = fakeBridge();
      const deps = tickDeps(wrapper, bridge, [serverId]);
      const now = new Date('2026-06-01T10:00:30Z');

      expect(await runScheduledTaskTick({ ...deps, now })).toEqual({
        executed: 1,
        skippedDepotUpdate: 0,
        failed: 0,
      });
      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({ executed: 0 });

      expect(bridge.containerStart).toHaveBeenCalledTimes(1);
      expect(bridge.containerStart).toHaveBeenCalledWith({ name: `squad-${serverId}` });
      expect(
        await redis.exists(
          scheduledRestartClaimKey(
            scheduledTaskRequestId(taskId, new Date('2026-06-01T10:00:00Z')),
          ),
        ),
      ).toBe(1);
      const [server] = await db
        .select({ status: servers.status })
        .from(servers)
        .where(eq(servers.id, serverId));
      expect(server?.status).toBe('starting');
      expect((await taskRow(taskId)).lastExecutedAt).toEqual(new Date('2026-06-01T10:00:00Z'));
      const runs = await runsOf(taskId);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        status: 'executed',
        detail: { command: 'restart', task_type: 'restart' },
      });
      expect(await auditsOf(taskId)).toEqual([{ actionType: 'server.scheduled_task.execute' }]);
      expect(await streamEntries(serverId)).toEqual([]);
    });

    it('records a failed run, leaves the cursor unset, backs off, and then restarts once', async () => {
      const serverId = await createServer();
      const taskId = await createTask(serverId);
      const { wrapper } = depotRedis();
      const { control, bridge } = fakeBridge();
      const deps = tickDeps(wrapper, bridge, [serverId]);
      const retries = new Map();
      const withRetries = { ...deps, retries };
      const first = new Date('2026-06-01T10:00:30Z');

      control.failStart = true;
      expect(await runScheduledTaskTick({ ...withRetries, now: first })).toMatchObject({
        failed: 1,
      });
      expect((await taskRow(taskId)).lastExecutedAt).toBeNull();

      // Inside the backoff window nothing is retried and no second failed run is written.
      await runScheduledTaskTick({ ...withRetries, now: new Date(first.getTime() + 5_000) });
      expect(await runsOf(taskId)).toHaveLength(1);

      control.failStart = false;
      const later = new Date(first.getTime() + 10 * 60_000);
      expect(await runScheduledTaskTick({ ...withRetries, now: later })).toMatchObject({
        executed: 1,
      });

      const runs = await runsOf(taskId);
      expect(runs.map((run) => run.status)).toEqual(['failed', 'executed']);
      expect(runs[0]?.detail).toMatchObject({
        error: 'bridge unavailable',
        permanent: false,
        attempts: 1,
      });
      expect(bridge.containerStart).toHaveBeenCalledTimes(2);
      expect((await taskRow(taskId)).lastExecutedAt).toEqual(new Date('2026-06-01T10:00:00Z'));
    });

    it('advances the cursor past a permanent failure so an external server is not retried forever', async () => {
      const serverId = await createServer({ runtime: 'external' });
      const taskId = await createTask(serverId);
      const { wrapper } = depotRedis();
      const { bridge } = fakeBridge();
      const deps = tickDeps(wrapper, bridge, [serverId]);
      const now = new Date('2026-06-01T10:00:30Z');

      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({ failed: 1 });
      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({
        failed: 0,
        executed: 0,
      });

      const runs = await runsOf(taskId);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.detail).toMatchObject({ permanent: true });
      expect((await taskRow(taskId)).lastExecutedAt).toEqual(new Date('2026-06-01T10:00:00Z'));
      expect(bridge.containerStop).not.toHaveBeenCalled();
    });

    it('skips a due task during a depot update, records it, and runs it after the update', async () => {
      const serverId = await createServer();
      const taskId = await createTask(serverId);
      const { control, wrapper } = depotRedis();
      const { bridge } = fakeBridge();
      const deps = tickDeps(wrapper, bridge, [serverId]);
      const now = new Date('2026-06-01T10:00:30Z');

      control.depotUpdating = true;
      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({
        skippedDepotUpdate: 1,
      });
      control.depotUpdating = false;
      expect((await taskRow(taskId)).lastExecutedAt).toBeNull();
      expect(bridge.containerStart).not.toHaveBeenCalled();

      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({ executed: 1 });
      expect((await runsOf(taskId)).map((run) => run.status)).toEqual([
        'skipped_depot_update',
        'executed',
      ]);
    });
  });

  describe('season finalize', () => {
    async function createSeason(values: Partial<typeof seasons.$inferInsert>): Promise<string> {
      const id = randomUUID();
      seasonIds.push(id);
      // `seasons_one_active` is global: wait out another suite's active season instead of failing.
      for (let attempt = 0; ; attempt++) {
        try {
          await db.insert(seasons).values({
            id,
            name: `fin-${id}`,
            startsAt: new Date('2040-01-01T00:00:00Z'),
            endsAt: new Date('2040-02-01T00:00:00Z'),
            ...values,
          });
          return id;
        } catch (error) {
          const code = (error as { cause?: { code?: string } }).cause?.code;
          if (code !== '23505' || attempt >= 100) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
          // Another suite may also hold the same start day: move ours.
          values = {
            ...values,
            startsAt: new Date(Date.UTC(2041, 0, 1 + attempt)),
            endsAt: new Date(Date.UTC(2041, 0, 2 + attempt)),
          };
        }
      }
    }

    it('lists only active seasons that are not finalized yet', async () => {
      const upcoming = await createSeason({
        status: 'upcoming',
        startsAt: new Date('2050-01-01T00:00:00Z'),
        endsAt: new Date('2050-02-01T00:00:00Z'),
      });
      const closed = await createSeason({
        status: 'closed',
        finalized: true,
        startsAt: new Date('2051-01-01T00:00:00Z'),
        endsAt: new Date('2051-02-01T00:00:00Z'),
      });
      const deps = createSeasonFinalizeDeps(db, redis);
      // Only one season may be active at a time, so the frozen-but-still-active row goes first.
      const frozen = await createSeason({
        status: 'active',
        finalized: true,
        startsAt: new Date('2053-01-01T00:00:00Z'),
        endsAt: new Date('2053-02-01T00:00:00Z'),
      });
      try {
        const listedFrozen = (await deps.loadActiveSeasons()).filter(
          (season) => season.id === frozen,
        );
        expect(listedFrozen).toEqual([]);
      } finally {
        await db.delete(seasons).where(eq(seasons.id, frozen));
      }
      const active = await createSeason({
        status: 'active',
        startsAt: new Date('2052-01-01T00:00:00Z'),
        endsAt: new Date('2052-02-01T00:00:00Z'),
      });

      try {
        const listed = (await deps.loadActiveSeasons()).filter((season) =>
          [upcoming, closed, active].includes(season.id),
        );

        expect(listed).toEqual([
          {
            id: active,
            name: `fin-${active}`,
            startsAt: new Date('2052-01-01T00:00:00Z'),
            endsAt: new Date('2052-02-01T00:00:00Z'),
          },
        ]);
      } finally {
        await db.delete(seasons).where(eq(seasons.id, active));
      }
    });

    it('invalidates every leaderboard cache key across scan batches and nothing else', async () => {
      const prefix = `leaderboard:${tag}`;
      const cacheKeys = Array.from({ length: 450 }, (_, index) => `${prefix}:${index}`);
      const bystanders = [`other:${tag}:cache`, `leaderboards:${tag}`, `x:leaderboard:${tag}`];
      const pipeline = redis.pipeline();
      for (const key of [...cacheKeys, ...bystanders]) pipeline.set(key, '1');
      await pipeline.exec();
      redisKeys.push(...bystanders);
      const deps = createSeasonFinalizeDeps(db, redis);

      const removed = await deps.invalidateLeaderboardCache();

      expect(removed).toBeGreaterThanOrEqual(cacheKeys.length);
      expect(await redis.exists(...cacheKeys)).toBe(0);
      expect(await redis.exists(...bystanders)).toBe(bystanders.length);
    });
  });
});
