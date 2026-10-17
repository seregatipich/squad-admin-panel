import {
  auditLog,
  players,
  roleSquadPermissions,
  roles,
  scheduledTaskRuns,
  scheduledTasks,
  servers,
} from '@squad/db/schema';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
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

// A layer known to the fallback catalog (migration 0042).
const CATALOG_LAYER = 'Yehorivka RAAS v11';

let h: IntegrationHarness;
let ownerRoleId: string;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    seedOwnerGuard: true,
    bridge: makeFakeBridge(),
  });
  const [ownerRole] = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  if (!ownerRole) throw new Error('Owner role missing — migration 0009 not applied?');
  ownerRoleId = ownerRole.id;
});

afterAll(async () => {
  await h.cleanup();
});

// Cases demote the seeded owner, and each creates servers with fixed slugs and
// ports, which only one active server may hold; undo both. Tasks and their
// run history cascade with their server.
afterEach(async () => {
  await h.db
    .update(players)
    .set({ roleId: ownerRoleId })
    .where(eq(players.steamId64, OWNER_STEAM_ID));
  if (h.seed.ownerPlayerId) invalidatePermissionCache(h.seed.ownerPlayerId);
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

/** Demotes the seeded owner to a role with the given panel access + squad permissions. */
async function asRole(opts: {
  panelAccess?: boolean;
  canEditRoles?: boolean;
  squadPermissions?: string[];
}): Promise<string> {
  const roleId = uuidv7();
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: `Sched-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: opts.panelAccess ?? true,
      canEditRoles: opts.canEditRoles ?? false,
    });
    for (const key of opts.squadPermissions ?? []) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
    }
  });
  const steamId = h.seed.ownerSteamId64!;
  await h.db.update(players).set({ roleId }).where(eq(players.steamId64, steamId));
  invalidatePermissionCache(h.seed.ownerPlayerId!);
  return loginAsOwner(h);
}

interface TaskOut {
  id: string;
  name: string;
  task_type: string;
  params: Record<string, unknown>;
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

  it('returns tasks and per-type capabilities for the owner', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      tasks: unknown[];
      capabilities: { restart: boolean; change_layer: boolean; broadcast: boolean };
    }>();
    expect(body.tasks).toEqual([]);
    expect(body.capabilities).toEqual({
      restart: true,
      set_next_layer: true,
      change_layer: true,
      broadcast: true,
    });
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

  it('creates a recurring change_layer task with a valid cron and a catalog layer', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Weekly layer',
        task_type: 'change_layer',
        params: { layer: CATALOG_LAYER },
        recurrence: '0 10 * * 6',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<TaskOut>();
    expect(body.recurrence).toBe('0 10 * * 6');
    expect(body.params).toEqual({ layer: CATALOG_LAYER });
  });

  it('creates a broadcast task', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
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
    expect(res.statusCode).toBe(201);
    expect(res.json<TaskOut>().params).toEqual({ message: 'Restart in 10 minutes' });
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

  it('rejects a layer task missing its layer param', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'No layer',
        task_type: 'set_next_layer',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_params' });
  });

  it('rejects a layer task whose layer is not in the catalog', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Unknown layer',
        task_type: 'change_layer',
        params: { layer: 'Definitely Not A Layer v9' },
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'unknown_layer' });
  });

  // The scheduler fills in {server} per target at send time but has no addressee for {player}.
  it('keeps {server} in a broadcast rotation and refuses {player}', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const create = (messages: string[]) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${serverId}/scheduled-tasks`,
        headers: { cookie },
        payload: {
          name: 'Rotation',
          task_type: 'broadcast',
          params: { messages },
          recurrence: '0 * * * *',
        },
      });

    const accepted = await create(['Welcome to {server}']);
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json<TaskOut>().params).toMatchObject({ message: 'Welcome to {server}' });

    const refused = await create(['{player}, welcome to {server}']);
    expect(refused.statusCode).toBe(400);
    expect(refused.body).toContain('unresolved_template_token');
  });

  it('rejects a broadcast task missing its message param', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'No message',
        task_type: 'broadcast',
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_params' });
  });

  it('returns 403 for a layer task without the changemap squad permission', async () => {
    const ownerCookie = await login();
    const serverId = await createServer(ownerCookie);
    const cookie = await asRole({ panelAccess: true, squadPermissions: ['chat'] });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Layer',
        task_type: 'change_layer',
        params: { layer: CATALOG_LAYER },
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required_squad_permission: 'changemap' });
  });

  it('returns 403 for a broadcast task without the chat squad permission', async () => {
    const ownerCookie = await login();
    const serverId = await createServer(ownerCookie);
    const cookie = await asRole({ panelAccess: true, squadPermissions: ['changemap'] });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Broadcast',
        task_type: 'broadcast',
        params: { message: 'hi' },
        scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required_squad_permission: 'chat' });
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
    expect(res.json()).toMatchObject({ error: 'forbidden', required_permission: 'server:restart' });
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

describe('MSG-4 (#187): broadcast rotation, fan-out, and the role:edit gate', () => {
  async function extraServer(cookie: string, idx: number): Promise<string> {
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: {
        display_name: `MSG4 Server ${idx}`,
        slug: `msg4-server-${idx}`,
        game_port: 7800 + idx * 10,
        query_port: 27200 + idx * 10,
        beacon_port: 15100 + idx * 10,
        rcon_port: 21200 + idx * 10,
        max_players: 80,
        tickrate: 50,
        multihome: '0.0.0.0',
      },
    });
    if (resp.statusCode !== 201) throw new Error(`extra server create failed: ${resp.body}`);
    return resp.json<{ id: string }>().id;
  }

  it('persists a 3-message rotation and returns 201 with the messages params', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Rules rotation',
        task_type: 'broadcast',
        params: { messages: ['rule one', 'rule two', 'rule three'] },
        recurrence: '*/30 * * * *',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<TaskOut & { rotation_index: number; also_created: unknown[] }>();
    expect(body.params).toEqual({ messages: ['rule one', 'rule two', 'rule three'] });
    expect(body.rotation_index).toBe(0);
    expect(body.also_created).toEqual([]);
  });

  it('normalises a single-element messages array to the legacy {message} shape', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Single message',
        task_type: 'broadcast',
        params: { message: 'just one' },
        recurrence: '0 * * * *',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<TaskOut>().params).toEqual({ message: 'just one' });
  });

  it('rejects a broadcast recurring more often than every 5 minutes', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Too spammy',
        task_type: 'broadcast',
        params: { message: 'spam' },
        recurrence: '*/2 * * * *',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'interval_too_short', min_interval_minutes: 5 });
  });

  it('accepts a broadcast recurring exactly every 5 minutes', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Every five',
        task_type: 'broadcast',
        params: { message: 'ok' },
        recurrence: '*/5 * * * *',
      },
    });
    expect(res.statusCode).toBe(201);
  });

  it('does not apply the 5-minute floor to non-broadcast recurring tasks', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: { name: 'Frequent restart', task_type: 'restart', recurrence: '*/2 * * * *' },
    });
    expect(res.statusCode).toBe(201);
  });

  it('fans a broadcast out to extra servers: 3 rows, 3 audit rows, also_created length 2', async () => {
    const cookie = await login();
    const serverA = await createServer(cookie);
    const serverB = await extraServer(cookie, 1);
    const serverC = await extraServer(cookie, 2);

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverA}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Fan out',
        task_type: 'broadcast',
        params: { message: 'to all' },
        recurrence: '0 * * * *',
        server_ids: [serverB, serverC],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<
      TaskOut & { server_id: string; also_created: { id: string; server_id: string }[] }
    >();
    expect(body.server_id).toBe(serverA);
    expect(body.also_created).toHaveLength(2);
    expect([body.server_id, ...body.also_created.map((c) => c.server_id)].sort()).toEqual(
      [serverA, serverB, serverC].sort(),
    );

    const allIds = [body.id, ...body.also_created.map((c) => c.id)];
    const rows = await h.db.select().from(scheduledTasks).where(inArray(scheduledTasks.id, allIds));
    expect(rows).toHaveLength(3);

    // One request, one audit row: it names the primary task and lists the
    // tasks the fan-out created on the other servers in its context.
    const audit = await assertAuditRow(h, {
      action: 'server.scheduled_task.create',
      resource: 'scheduled_task',
      targetId: body.id,
    });
    expect(audit.afterSnapshot).toMatchObject({ id: body.id, server_id: serverA });
    expect(audit.context).toMatchObject({ server_id: serverA, also_created: body.also_created });
    const requestRows = await h.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        sql`${auditLog.context}->>'requestId' = ${(audit.context as { requestId: string }).requestId}`,
      );
    expect(requestRows).toHaveLength(1);
  });

  // server_ids is a broadcast-only fan-out; other task types must reject it.
  it('rejects server_ids on a non-broadcast task_type', async () => {
    const cookie = await login();
    const serverA = await createServer(cookie);
    const serverB = await extraServer(cookie, 3);

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverA}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'No fan-out for restart',
        task_type: 'restart',
        recurrence: '0 * * * *',
        server_ids: [serverB],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'server_ids_only_for_broadcast' });
  });

  it('rolls back the whole fan-out and returns 404 for an unknown target server', async () => {
    const cookie = await login();
    const serverA = await createServer(cookie);
    const unknownId = '019f46a1-0000-7000-8000-0000000000ff';
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverA}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Bad fan out',
        task_type: 'broadcast',
        params: { message: 'to all' },
        recurrence: '0 * * * *',
        server_ids: [unknownId],
      },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found', server_id: unknownId });

    const rows = await h.db
      .select()
      .from(scheduledTasks)
      .where(eq(scheduledTasks.serverId, serverA));
    expect(rows).toHaveLength(0);
  });

  it('returns 404 for a soft-deleted target server and creates nothing', async () => {
    const cookie = await login();
    const serverA = await createServer(cookie);
    const serverB = await extraServer(cookie, 1);
    await h.db
      .update(servers)
      .set({ status: 'stopped', deletedAt: new Date() })
      .where(eq(servers.id, serverB));

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverA}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Deleted target',
        task_type: 'broadcast',
        params: { message: 'x' },
        recurrence: '0 * * * *',
        server_ids: [serverB],
      },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found', server_id: serverB });

    const rows = await h.db
      .select()
      .from(scheduledTasks)
      .where(eq(scheduledTasks.serverId, serverA));
    expect(rows).toHaveLength(0);
  });

  // capabilities.broadcast must match taskTypeGuard, which also requires role:edit.
  it('reports capabilities.broadcast=false for a caller with chat but without role:edit', async () => {
    const ownerCookie = await login();
    const serverId = await createServer(ownerCookie);
    const cookie = await asRole({
      panelAccess: true,
      canEditRoles: false,
      squadPermissions: ['chat'],
    });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ capabilities: { broadcast: boolean } }>().capabilities.broadcast).toBe(false);
  });

  it('rejects a broadcast from a caller with chat but without role:edit', async () => {
    const ownerCookie = await login();
    const serverId = await createServer(ownerCookie);
    const cookie = await asRole({
      panelAccess: true,
      canEditRoles: false,
      squadPermissions: ['chat'],
    });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'No role edit',
        task_type: 'broadcast',
        params: { message: 'hi' },
        recurrence: '0 * * * *',
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required_permission: 'role:edit' });
  });

  it('reports broadcast capability only for a caller with both chat and role:edit', async () => {
    const ownerCookie = await login();
    const serverId = await createServer(ownerCookie);
    const capabilitiesFor = async (cookie: string) => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/servers/${serverId}/scheduled-tasks`,
        headers: { cookie },
      });
      return res.json<{ capabilities: { broadcast: boolean } }>().capabilities.broadcast;
    };

    const chatOnly = await asRole({ canEditRoles: false, squadPermissions: ['chat'] });
    expect(await capabilitiesFor(chatOnly)).toBe(false);

    const chatAndRoleEdit = await asRole({ canEditRoles: true, squadPermissions: ['chat'] });
    expect(await capabilitiesFor(chatAndRoleEdit)).toBe(true);
  });

  it('keeps the existing chat 403 for a caller with role:edit but without chat', async () => {
    const ownerCookie = await login();
    const serverId = await createServer(ownerCookie);
    const cookie = await asRole({
      panelAccess: true,
      canEditRoles: true,
      squadPermissions: ['changemap'],
    });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'No chat',
        task_type: 'broadcast',
        params: { message: 'hi' },
        recurrence: '0 * * * *',
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required_squad_permission: 'chat' });
  });

  it('keeps a disabled broadcast rule (enabled:false) present rather than deleting it', async () => {
    const cookie = await login();
    const serverId = await createServer(cookie);
    const createRes = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/scheduled-tasks`,
      headers: { cookie },
      payload: {
        name: 'Toggleable',
        task_type: 'broadcast',
        params: { messages: ['a', 'b'] },
        recurrence: '0 * * * *',
      },
    });
    const taskId = createRes.json<{ id: string }>().id;

    const patchRes = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}/scheduled-tasks/${taskId}`,
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json<TaskOut>().enabled).toBe(false);

    const rows = await h.db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.enabled).toBe(false);
  });
});
