import { randomUUID } from 'node:crypto';
import {
  auditLog,
  chatMessages,
  configVersions,
  createDatabaseClient,
  type DatabaseClient,
  players,
  rotationProfiles,
  scheduledTaskRuns,
  scheduledTasks,
  seasons,
  servers,
} from '@squad/db';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { rconCommandStream } from '@squad/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createRotationProfileDeps,
  createScheduledTaskDeps,
  createSeasonFinalizeDeps,
  isDepotUpdating,
  loadEnabledScheduledTasks,
  sendRconCommand,
} from '../../src/scheduler/deps.js';
import { runRotationProfileTick } from '../../src/scheduler/rotation-profile-tick.js';
import {
  runScheduledTaskTick,
  scheduledTaskRequestId,
} from '../../src/scheduler/scheduled-task-tick.js';

/**
 * The scheduler's remaining persistence layer against real Postgres and Redis:
 * the shared RCON-queue and depot helpers, the scheduled-task cursor/echo/run
 * writes behind `createScheduledTaskDeps`, the rotation-profile loader and
 * apply bookkeeping, and the season-finalize loader and cache invalidation.
 */

describeIfDbAndRedis('scheduler deps against Postgres and Redis', () => {
  const tag = randomUUID().slice(0, 8);
  const serverIds: string[] = [];
  const playerIds: string[] = [];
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
    await db.delete(players).where(inArray(players.id, playerIds));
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

  async function createPlayer(): Promise<string> {
    const id = randomUUID();
    playerIds.push(id);
    await db
      .insert(players)
      .values({ id, canonicalName: `sched-${id}`, canonicalNameNormalized: `sched-${id}` });
    return id;
  }

  async function streamEntries(serverId: string) {
    const entries = await redis.xrange(rconCommandStream(serverId), '-', '+');
    return entries.map(([, fields]) => JSON.parse(fields[1] as string) as Record<string, unknown>);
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

  describe('shared helpers', () => {
    it('enqueues an operator command on the server stream with the pinned request id', async () => {
      const serverId = await createServer();

      await sendRconCommand(
        redis,
        { serverId, command: 'AdminBroadcast', args: ['hello'] },
        'pinned-request-id',
      );

      expect(await streamEntries(serverId)).toEqual([
        expect.objectContaining({
          request_id: 'pinned-request-id',
          command: 'AdminBroadcast',
          args: ['hello'],
          actor_player_id: null,
        }),
      ]);
    });

    it('generates a fresh request id per command when none is pinned', async () => {
      const serverId = await createServer();
      const input = { serverId, command: 'AdminBroadcast' as const, args: ['hi'] };

      await sendRconCommand(redis, input);
      await sendRconCommand(redis, input);

      const ids = (await streamEntries(serverId)).map((entry) => entry.request_id);
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
    });

    it('refuses a command outside the operator allowlist without touching the stream', async () => {
      const serverId = await createServer();

      await expect(
        sendRconCommand(redis, { serverId, command: 'AdminKickById' as never, args: [] }),
      ).rejects.toThrow();
      await expect(
        sendRconCommand(redis, { serverId, command: 'rm -rf' as never, args: [] }),
      ).rejects.toThrow();

      expect(await streamEntries(serverId)).toEqual([]);
    });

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
    const bridge = {
      containerStop: vi.fn().mockResolvedValue(undefined),
      containerStart: vi.fn().mockResolvedValue(undefined),
      containerInspect: vi.fn().mockResolvedValue({ running: false }),
    };

    function flakyRedis() {
      const control = { failXadd: false, depotUpdating: false };
      const wrapper = {
        // Simulated: the real marker key is shared with every suite on this Redis database.
        get: async (key: string) =>
          key === 'depot:updating' ? (control.depotUpdating ? '1' : null) : redis.get(key),
        set: ((...args: Parameters<Redis['set']>) => redis.set(...args)) as Redis['set'],
        del: ((...args: Parameters<Redis['del']>) => redis.del(...args)) as Redis['del'],
        xadd: (async (...args: Parameters<Redis['xadd']>) => {
          if (control.failXadd) throw new Error('redis unavailable');
          return redis.xadd(...args);
        }) as Redis['xadd'],
      };
      return { control, wrapper };
    }

    function tickDeps(wrapper: ReturnType<typeof flakyRedis>['wrapper'], taskServerIds: string[]) {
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
      values: Partial<typeof scheduledTasks.$inferInsert>,
    ): Promise<string> {
      const [row] = await db
        .insert(scheduledTasks)
        .values({
          serverId,
          name: `task ${tag}`,
          taskType: 'broadcast',
          params: { message: 'hi' },
          scheduledAt: new Date('2026-06-01T10:00:00Z'),
          ...values,
        })
        .returning({ id: scheduledTasks.id });
      return (row as { id: string }).id;
    }

    it('loads only enabled tasks of live servers, with the server name and an empty params default', async () => {
      const serverId = await createServer({ displayName: `Loader ${tag}` });
      const deletedServer = await createServer({ deletedAt: new Date() });
      const enabled = await createTask(serverId, {
        params: { layer: 'Gorodok_RAAS_v1' },
        taskType: 'set_next_layer',
      });
      const disabled = await createTask(serverId, { enabled: false });
      const onDeleted = await createTask(deletedServer, {});

      const loaded = (await loadEnabledScheduledTasks(db)).filter((task) =>
        [enabled, disabled, onDeleted].includes(task.id),
      );

      expect(loaded).toHaveLength(1);
      expect(loaded[0]).toMatchObject({
        id: enabled,
        serverId,
        serverName: `Loader ${tag}`,
        taskType: 'set_next_layer',
        params: { layer: 'Gorodok_RAAS_v1' },
        lastExecutedAt: null,
        rotationIndex: 0,
      });
    });

    it('dispatches a rotating broadcast: stream entry, cursor, rotation index, chat echo, run and audit', async () => {
      const serverId = await createServer({ displayName: 'Alpha' });
      const author = await createPlayer();
      const taskId = await createTask(serverId, {
        params: { messages: ['Welcome to {server}', 'Rules at /rules'] },
        createdBy: author,
      });
      const { wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, [serverId]);
      const now = new Date('2026-06-01T10:00:30Z');

      expect(await runScheduledTaskTick({ ...deps, now })).toEqual({
        executed: 1,
        skippedDepotUpdate: 0,
        failed: 0,
      });
      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({ executed: 0 });

      const entries = await streamEntries(serverId);
      expect(entries).toEqual([
        expect.objectContaining({
          request_id: scheduledTaskRequestId(taskId, new Date('2026-06-01T10:00:00Z')),
          command: 'AdminBroadcast',
          args: ['Welcome to Alpha'],
        }),
      ]);
      expect(await taskRow(taskId)).toMatchObject({
        lastExecutedAt: new Date('2026-06-01T10:00:00Z'),
        rotationIndex: 1,
      });
      const echoed = await db
        .select()
        .from(chatMessages)
        .where(and(eq(chatMessages.serverId, serverId), eq(chatMessages.playerId, author)));
      expect(echoed).toHaveLength(1);
      expect(echoed[0]).toMatchObject({
        scope: 'broadcast',
        source: 'panel',
        message: 'Welcome to Alpha',
      });
      const runs = await runsOf(taskId);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        status: 'executed',
        detail: { command: 'AdminBroadcast', echo: 'sent', message: 'Welcome to Alpha' },
      });
      const audits = await db
        .select({ actionType: auditLog.actionType })
        .from(auditLog)
        .where(eq(auditLog.targetId, taskId));
      expect(audits).toEqual([{ actionType: 'server.scheduled_task.execute' }]);
    });

    it('wraps the rotation index back to the first message', async () => {
      const serverId = await createServer();
      const taskId = await createTask(serverId, {
        params: { messages: ['one', 'two'] },
        rotationIndex: 1,
        scheduledAt: null,
        recurrence: '0 10 * * *',
        createdAt: new Date('2026-06-01T00:00:00Z'),
      });
      const { wrapper } = flakyRedis();

      await runScheduledTaskTick({
        ...tickDeps(wrapper, [serverId]),
        now: new Date('2026-06-02T10:00:30Z'),
      });

      expect((await streamEntries(serverId))[0]).toMatchObject({ args: ['two'] });
      expect(await taskRow(taskId)).toMatchObject({ rotationIndex: 0 });
    });

    it('records a failed run, leaves the cursor unset, backs off, and then dispatches once', async () => {
      const serverId = await createServer();
      const taskId = await createTask(serverId, {
        taskType: 'change_layer',
        params: { layer: 'Narva_AAS_v1' },
      });
      const { control, wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, [serverId]);
      const retries = new Map();
      const withRetries = { ...deps, retries };
      const first = new Date('2026-06-01T10:00:30Z');

      control.failXadd = true;
      expect(await runScheduledTaskTick({ ...withRetries, now: first })).toMatchObject({
        failed: 1,
      });
      expect((await taskRow(taskId)).lastExecutedAt).toBeNull();

      // Inside the backoff window nothing is retried and no second failed run is written.
      await runScheduledTaskTick({ ...withRetries, now: new Date(first.getTime() + 5_000) });
      expect(await runsOf(taskId)).toHaveLength(1);

      control.failXadd = false;
      const later = new Date(first.getTime() + 10 * 60_000);
      expect(await runScheduledTaskTick({ ...withRetries, now: later })).toMatchObject({
        executed: 1,
      });

      const runs = await runsOf(taskId);
      expect(runs.map((run) => run.status)).toEqual(['failed', 'executed']);
      expect(runs[0]?.detail).toMatchObject({
        error: 'redis unavailable',
        permanent: false,
        attempts: 1,
      });
      expect(await streamEntries(serverId)).toEqual([
        expect.objectContaining({ command: 'AdminChangeLayer', args: ['Narva_AAS_v1'] }),
      ]);
      expect((await taskRow(taskId)).lastExecutedAt).toEqual(new Date('2026-06-01T10:00:00Z'));
    });

    it('advances the cursor past a permanent failure so an external server is not retried forever', async () => {
      const serverId = await createServer({ runtime: 'external' });
      const taskId = await createTask(serverId, { taskType: 'restart', params: {} });
      const { wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, [serverId]);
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
      const taskId = await createTask(serverId, {});
      const { control, wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, [serverId]);
      const now = new Date('2026-06-01T10:00:30Z');

      control.depotUpdating = true;
      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({
        skippedDepotUpdate: 1,
      });
      control.depotUpdating = false;
      expect((await taskRow(taskId)).lastExecutedAt).toBeNull();
      expect(await streamEntries(serverId)).toEqual([]);

      expect(await runScheduledTaskTick({ ...deps, now })).toMatchObject({ executed: 1 });
      expect((await runsOf(taskId)).map((run) => run.status)).toEqual([
        'skipped_depot_update',
        'executed',
      ]);
    });

    it('keeps the run executed when the chat echo cannot be stored', async () => {
      const serverId = await createServer();
      const ghostAuthor = randomUUID();
      const taskId = await createTask(serverId, { createdBy: null });
      const { wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, [serverId]);
      // `created_by` is nulled by the FK when the author is deleted; a stale id must only fail the echo.
      const loadWithGhost = async () =>
        (await deps.loadEnabledTasks()).map((task) => ({ ...task, createdBy: ghostAuthor }));

      await runScheduledTaskTick({
        ...deps,
        loadEnabledTasks: loadWithGhost,
        now: new Date('2026-06-01T10:00:30Z'),
      });

      const [run] = await runsOf(taskId);
      expect(run).toMatchObject({ status: 'executed', detail: { echo: 'failed' } });
      expect((await taskRow(taskId)).lastExecutedAt).toEqual(new Date('2026-06-01T10:00:00Z'));
    });
  });

  describe('rotation profiles', () => {
    function fakeBridge(initial = '') {
      const state = { content: initial, failWrite: false };
      return {
        state,
        bridge: {
          fileRead: vi.fn(async () => ({ content: state.content })),
          fileAtomicWrite: vi.fn(async ({ content }: { content: string }) => {
            if (state.failWrite) throw new Error('disk full');
            state.content = content;
            return { status: 'ok' };
          }),
        },
      };
    }

    async function profileFixture(
      layersList: string[],
      serverOverrides: Partial<typeof servers.$inferInsert> = {},
    ) {
      const serverId = await createServer(serverOverrides);
      const [profile] = await db
        .insert(rotationProfiles)
        .values({ serverId, name: `Default ${tag}`, weekday: null, layers: layersList })
        .returning({ id: rotationProfiles.id });
      return { serverId, profileId: (profile as { id: string }).id };
    }

    async function profileRow(profileId: string) {
      const [row] = await db
        .select()
        .from(rotationProfiles)
        .where(eq(rotationProfiles.id, profileId));
      if (!row) throw new Error('profile vanished');
      return row;
    }

    it('lists profiles of live panel-hosted servers only, with the server timezone', async () => {
      const live = await profileFixture(['A_RAAS_v1'], { timezone: 'Europe/Moscow' });
      const external = await profileFixture(['B_RAAS_v1'], { runtime: 'external' });
      const deleted = await profileFixture(['C_RAAS_v1'], { deletedAt: new Date() });
      const { bridge } = fakeBridge();
      const deps = createRotationProfileDeps(db, bridge);

      const loaded = (await deps.loadProfiles()).filter((profile) =>
        [live, external, deleted].some((fixture) => fixture.profileId === profile.id),
      );

      expect(loaded).toEqual([
        {
          id: live.profileId,
          serverId: live.serverId,
          serverTimezone: 'Europe/Moscow',
          name: `Default ${tag}`,
          weekday: null,
          layers: ['A_RAAS_v1'],
          lastAppliedAt: null,
        },
      ]);
    });

    it('applies a profile once: file, config history, cursor and audit row together', async () => {
      const { serverId, profileId } = await profileFixture(['Gorodok_RAAS_v1', 'Narva_AAS_v1']);
      const { state, bridge } = fakeBridge('Manual_RAAS_v1\r\n');
      const base = createRotationProfileDeps(db, bridge);
      const deps = {
        ...base,
        loadProfiles: async () =>
          (await base.loadProfiles()).filter((p) => p.serverId === serverId),
        diag: { emit: vi.fn().mockResolvedValue(undefined) },
      };
      const now = new Date('2026-06-02T06:00:00Z');

      expect(await runRotationProfileTick({ ...deps, now })).toEqual({ applied: 1, skipped: 0 });
      expect(
        await runRotationProfileTick({ ...deps, now: new Date(now.getTime() + 60_000) }),
      ).toEqual({
        applied: 0,
        skipped: 0,
      });

      expect(state.content).toContain('Gorodok_RAAS_v1');
      expect(state.content).toContain('Manual_RAAS_v1');
      expect(bridge.fileAtomicWrite).toHaveBeenCalledTimes(1);
      expect(bridge.fileAtomicWrite).toHaveBeenCalledWith({
        path: `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/LayerRotation.cfg`,
        content: state.content,
      });
      const versions = await db
        .select()
        .from(configVersions)
        .where(eq(configVersions.serverId, serverId));
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        content: state.content,
        authorLabel: 'rotation-scheduler',
      });
      expect((await profileRow(profileId)).lastAppliedAt).toEqual(now);
      const audits = await db
        .select({ context: auditLog.context })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.targetId, profileId),
            eq(auditLog.actionType, 'rotation.profile_applied'),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0]?.context).toMatchObject({
        server_id: serverId,
        wrote: true,
        layer_count: 2,
      });
    });

    it('leaves no history row and no cursor when the disk write fails', async () => {
      const { serverId, profileId } = await profileFixture(['Yehorivka_RAAS_v1']);
      const { state, bridge } = fakeBridge();
      state.failWrite = true;
      const base = createRotationProfileDeps(db, bridge);
      const diag = { emit: vi.fn().mockResolvedValue(undefined) };
      const deps = {
        ...base,
        loadProfiles: async () =>
          (await base.loadProfiles()).filter((p) => p.serverId === serverId),
        diag,
      };

      expect(
        await runRotationProfileTick({ ...deps, now: new Date('2026-06-03T06:00:00Z') }),
      ).toEqual({
        applied: 0,
        skipped: 1,
      });

      expect(
        await db.select().from(configVersions).where(eq(configVersions.serverId, serverId)),
      ).toEqual([]);
      expect((await profileRow(profileId)).lastAppliedAt).toBeNull();
      expect(diag.emit).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'rotation_profile.apply_failed' }),
      );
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
