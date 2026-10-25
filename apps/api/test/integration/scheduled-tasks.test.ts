import { scheduledTaskRuns, scheduledTasks, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { narrowedOwnerHeaders } from '../helpers/narrowed-token.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM_ID = testSteamId(173000);

let h: IntegrationHarness;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    seedOwnerGuard: true,
    bridge: makeFakeBridge(),
  });
});

afterAll(async () => {
  await h.cleanup();
});

// Each case creates servers with fixed slugs and ports, which only one active
// server may hold. Tasks and their run history cascade with their server.
afterEach(async () => {
  await h.db.delete(servers);
});

async function login(): Promise<string> {
  return loginAsOwner(h);
}

async function createServer(cookie: string, slug = 'scheduled-tasks-server'): Promise<string> {
  const resp = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: {
      display_name: 'Scheduled Tasks Server',
      slug,
      game_port: 7787,
      query_port: 27165,
      beacon_port: 15000,
      rcon_port: 21114,
      max_players: 80,
      tickrate: 50,
      multihome: '0.0.0.0',
    },
  });
  if (resp.statusCode !== 201) throw new Error(`server create failed: ${resp.body}`);
  return resp.json<{ id: string }>().id;
}

interface TaskOut {
  id: string;
  name: string;
  task_type: string;
  scheduled_at: string | null;
  recurrence: string | null;
  enabled: boolean;
}

describe('GET /api/v1/servers/:id/scheduled-tasks', () => {
  it('returns 401 without a session cookie', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns 404 for an unknown server id', async () => {
    const cookie = await login();
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers/019f46a1-0000-7000-8000-000000000000/scheduled-tasks',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it('returns tasks and the restart capability for the owner', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ tasks: unknown[]; capabilities: { restart: boolean } }>();
    expect(body.tasks).toEqual([]);
    expect(body.capabilities).toEqual({ restart: true });
  });
});

describe('POST /api/v1/servers/:id/scheduled-tasks', () => {
  it('creates a one-off restart task, persists it, and writes an audit row', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: { name: 'Nightly restart', task_type: 'restart', scheduled_at: scheduledAt },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<TaskOut>();
    expect(body.task_type).toBe('restart');
    expect(body.scheduled_at).toBe(scheduledAt);
    expect(body.recurrence).toBeNull();

    const listRes = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
    });
    expect(listRes.json<{ tasks: { id: string }[] }>().tasks.map((t) => t.id)).toContain(body.id);

    await assertAuditRow(h, {
      action: 'server.scheduled_task.create',
      resource: 'scheduled_task',
      targetId: body.id,
    });
  });

  it('rejects a task with neither scheduled_at nor recurrence', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: { name: 'No schedule', task_type: 'restart' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'missing_schedule' });
  });

  // A one-off in the past is rejected rather than firing at the next scheduler tick.
  it('rejects a one-off task scheduled in the past', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Yesterday restart',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() - 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'schedule_in_past' });
    const rows = await h.db
      .select()
      .from(scheduledTasks)
      .where(eq(scheduledTasks.serverId, serverId));
    expect(rows).toHaveLength(0);
  });

  it('accepts an instant a few seconds old (clock skew) as a one-off', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Right now',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() - 5_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(201);
  });

  it('rejects an invalid cron recurrence', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: { name: 'Bad cron', task_type: 'restart', recurrence: 'not a cron' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_recurrence' });
  });

  it('returns 403 for a restart task without the server:restart permission', async () => {
    const ownerCookie = await login();
    const serverId = await createServer(ownerCookie);
    // A panel_access session derives server:restart, so only a narrowed token can lack it.
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: await narrowedOwnerHeaders(h, ['server:view']),
      payload: {
        name: 'Restart',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: ['server:restart'] });
  });
});

describe('PATCH /api/v1/servers/:id/scheduled-tasks/:taskId', () => {
  async function createTask(cookie: string, serverId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Restart',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    return res.json<{ id: string }>().id;
  }

  it('toggles enabled and writes an audit row', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const taskId = await createTask(cookie, serverId);

    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<TaskOut>().enabled).toBe(false);

    await assertAuditRow(h, {
      action: 'server.scheduled_task.update',
      resource: 'scheduled_task',
      targetId: taskId,
    });
  });

  it('rejects moving a one-off task into the past', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const taskId = await createTask(cookie, serverId);

    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
      payload: { scheduled_at: new Date(Date.now() - 3_600_000).toISOString() },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'schedule_in_past' });
  });

  it('returns 404 for an unknown task id', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/019f46a1-0000-7000-8000-000000000000`,
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(res.statusCode).toBe(404);
  });
});

// Regression: PATCH left the worker's `last_executed_at`
// cursor alone, so a re-enabled or re-timed recurring task replayed the latest
// missed occurrence at once, and a rescheduled executed one-off never ran.
describe('PATCH /api/v1/servers/:id/scheduled-tasks/:taskId — scheduler cursor', () => {
  const STALE_RUN = new Date('2026-01-01T04:00:00Z');

  async function insertTask(
    serverId: string,
    fields: { recurrence: string | null; scheduledAt: Date | null; enabled: boolean },
  ): Promise<string> {
    const id = uuidv7();
    await h.db.insert(scheduledTasks).values({
      id,
      serverId,
      name: 'Nightly restart',
      taskType: 'restart',
      params: {},
      ...fields,
      lastExecutedAt: STALE_RUN,
    });
    return id;
  }

  async function cursorOf(taskId: string): Promise<Date | null> {
    const [row] = await h.db
      .select({ lastExecutedAt: scheduledTasks.lastExecutedAt })
      .from(scheduledTasks)
      .where(eq(scheduledTasks.id, taskId));
    return row?.lastExecutedAt ?? null;
  }

  async function patch(cookie: string, serverId: string, taskId: string, payload: object) {
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
      payload,
    });
    expect(res.statusCode).toBe(200);
  }

  it('moves a recurring task cursor to now when it is re-enabled', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const taskId = await insertTask(serverId, {
      recurrence: '0 4 * * *',
      scheduledAt: null,
      enabled: false,
    });
    const before = Date.now();

    await patch(cookie, serverId, taskId, { enabled: true });

    const cursor = await cursorOf(taskId);
    expect(cursor?.getTime()).toBeGreaterThan(before - 60_000);
    expect(cursor?.getTime()).toBeLessThanOrEqual(Date.now());
    // Minute-aligned like a worker-written occurrence, so the next minute's
    // occurrence is still in the worker's scan window.
    expect(cursor?.getUTCSeconds()).toBe(0);
    expect(cursor?.getUTCMilliseconds()).toBe(0);
  });

  it('moves a recurring task cursor to now when its recurrence changes', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const taskId = await insertTask(serverId, {
      recurrence: '0 4 * * *',
      scheduledAt: null,
      enabled: true,
    });

    await patch(cookie, serverId, taskId, { recurrence: '0 5 * * *' });

    expect((await cursorOf(taskId))?.getTime()).toBeGreaterThan(Date.now() - 120_000);
  });

  it('clears the cursor of an executed one-off task that is rescheduled', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const taskId = await insertTask(serverId, {
      recurrence: null,
      scheduledAt: new Date('2026-01-01T04:00:00Z'),
      enabled: true,
    });

    await patch(cookie, serverId, taskId, {
      scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
    });

    expect(await cursorOf(taskId)).toBeNull();
  });

  it('leaves the cursor alone for a rename', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const taskId = await insertTask(serverId, {
      recurrence: '0 4 * * *',
      scheduledAt: null,
      enabled: true,
    });

    await patch(cookie, serverId, taskId, { name: 'Renamed restart' });

    expect(await cursorOf(taskId)).toEqual(STALE_RUN);
  });
});

describe('DELETE /api/v1/servers/:id/scheduled-tasks/:taskId', () => {
  it('deletes the task and writes an audit row', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const createRes = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Restart',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    const taskId = createRes.json<{ id: string }>().id;

    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ deleted: true, id: taskId });

    await assertAuditRow(h, {
      action: 'server.scheduled_task.delete',
      resource: 'scheduled_task',
      targetId: taskId,
    });
  });
});

describe('GET /api/v1/servers/:id/scheduled-tasks/history', () => {
  it('returns 401 without a session cookie', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/history`,
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns execution-history runs newest-first for the server', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const createRes = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Restart',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    const taskId = createRes.json<{ id: string }>().id;

    await h.db.insert(scheduledTaskRuns).values([
      {
        taskId,
        executedAt: new Date('2026-07-01T10:00:00.000Z'),
        status: 'executed',
        detail: { command: 'restart' },
      },
      {
        taskId,
        executedAt: new Date('2026-07-02T10:00:00.000Z'),
        status: 'skipped_depot_update',
        detail: {},
      },
    ]);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/history`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      runs: { task_id: string; status: string; executed_at: string }[];
    }>();
    expect(body.runs).toHaveLength(2);
    expect(body.runs[0]?.status).toBe('skipped_depot_update');
    expect(body.runs[1]?.status).toBe('executed');
    expect(body.runs.every((r) => r.task_id === taskId)).toBe(true);
  });
});

describe('scheduled_tasks cascade', () => {
  it('removes run history when the task is deleted', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const createRes = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Restart',
        task_type: 'restart',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    const taskId = createRes.json<{ id: string }>().id;
    await h.db
      .insert(scheduledTaskRuns)
      .values({ taskId, executedAt: new Date(), status: 'executed', detail: {} });

    await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
    });

    const remaining = await h.db
      .select()
      .from(scheduledTaskRuns)
      .where(eq(scheduledTaskRuns.taskId, taskId));
    expect(remaining).toHaveLength(0);
    const remainingTasks = await h.db
      .select()
      .from(scheduledTasks)
      .where(eq(scheduledTasks.id, taskId));
    expect(remainingTasks).toHaveLength(0);
  });
});

// #253: the panel no longer schedules in-game broadcasts. The task-type check still admits
// 'broadcast' until release 2 (#254), so leftover rows must be refused, hidden and untouchable.
describe('#253: scheduled broadcast tasks are removed', () => {
  async function insertBroadcastRow(serverId: string): Promise<string> {
    const id = uuidv7();
    await h.db.insert(scheduledTasks).values({
      id,
      serverId,
      name: 'Leftover broadcast',
      taskType: 'broadcast',
      params: { message: 'Hello' },
      recurrence: '0 * * * *',
    });
    await h.db
      .insert(scheduledTaskRuns)
      .values({ taskId: id, executedAt: new Date(), status: 'executed', detail: {} });
    return id;
  }

  it('answers 400 to a broadcast POST and creates nothing, while a restart still works', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const broadcast = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Hourly notice',
        task_type: 'broadcast',
        params: { message: 'Restart in 10 minutes' },
        recurrence: '0 * * * *',
      },
    });
    expect(broadcast.statusCode).toBe(400);
    expect(
      await h.db.select().from(scheduledTasks).where(eq(scheduledTasks.serverId, serverId)),
    ).toHaveLength(0);

    const restart = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: { name: 'Nightly restart', task_type: 'restart', recurrence: '0 5 * * *' },
    });
    expect(restart.statusCode).toBe(201);
    expect(restart.json<TaskOut>()).toMatchObject({
      task_type: 'restart',
      recurrence: '0 5 * * *',
    });
  });

  it('hides a leftover broadcast row from the list and the history', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    await insertBroadcastRow(serverId);

    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json<{ tasks: unknown[] }>().tasks).toEqual([]);

    const history = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/history`,
      headers: { cookie },
    });
    expect(history.statusCode).toBe(200);
    expect(history.json<{ runs: unknown[] }>().runs).toEqual([]);
  });

  it('answers 404 to PATCH and DELETE of a leftover broadcast row and leaves it unchanged', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const taskId = await insertBroadcastRow(serverId);

    const patch = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(patch.statusCode).toBe(404);

    const remove = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
    });
    expect(remove.statusCode).toBe(404);

    const [row] = await h.db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId));
    expect(row).toMatchObject({ taskType: 'broadcast', enabled: true });
  });

  it('does not take broadcast params or a fan-out server list on a restart', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Restart',
        task_type: 'restart',
        params: { message: 'ignored' },
        server_ids: [serverId],
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(201);
    const [row] = await h.db
      .select()
      .from(scheduledTasks)
      .where(eq(scheduledTasks.serverId, serverId));
    expect(row?.params).toEqual({});
    expect(res.json()).not.toHaveProperty('also_created');
  });
});
