import { servers } from '@squad/db/schema';
import { eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  type FakeRconWorker,
  type FakeRconWorkerReply,
  startFakeRconWorker,
} from '../helpers/fake-rcon-worker.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * A hot-reload config write pushes `AdminReloadServerConfig` through
 * worker-rcon when the worker is connected. The reload outcome rides in the
 * 200 response of the write; a worker that rejects or never answers must not
 * fail the write nor trigger a direct RCON fallback.
 */

const OWNER_STEAM_ID = testSteamId(188200);

let h: IntegrationHarness;
let worker: FakeRconWorker | undefined;

interface ReloadBody {
  reload: {
    applied: boolean;
    via?: string;
    command?: string;
    response?: string;
    request_id?: string;
    reason?: string;
    detail?: string;
  };
}

async function createRunningServer(cookie: string, slug: string): Promise<string> {
  const created = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: {
      display_name: 'Reload Server',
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
  if (created.statusCode !== 201) throw new Error(`server create failed: ${created.body}`);
  const { id } = created.json<{ id: string }>();
  await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, id));
  return id;
}

async function writeAdminsCfg(cookie: string, id: string) {
  return h.app.inject({
    method: 'PUT',
    url: `/api/v1/servers/${id}/configs/Admins.cfg`,
    headers: { cookie },
    payload: { content: 'Group=Admin:kick' },
  });
}

describeIfDbAndRedis('config write reload through worker-rcon', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
  });

  beforeEach(async () => {
    // Every case creates a server on the same ports; retire the previous one.
    await h.db
      .update(servers)
      .set({ status: 'stopped', deletedAt: new Date() })
      .where(isNull(servers.deletedAt));
  });

  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  async function reloadVia(reply: FakeRconWorkerReply, slug: string) {
    const cookie = await loginAsOwner(h);
    const id = await createRunningServer(cookie, slug);
    worker = await startFakeRconWorker(h.redis, id, () => reply);
    const res = await writeAdminsCfg(cookie, id);
    return { res, body: res.json<ReloadBody>() };
  }

  it('reports the worker answer and request id when the worker applied the reload', async () => {
    const { res, body } = await reloadVia(
      { kind: 'ok', response: 'Server config reloaded' },
      'reload-worker-ok',
    );

    expect(res.statusCode).toBe(200);
    expect(body.reload).toMatchObject({
      applied: true,
      via: 'worker-rcon',
      command: 'AdminReloadServerConfig',
      response: 'Server config reloaded',
    });
    expect(body.reload.request_id).toBe(worker?.requests[0]?.request_id);
  });

  it('keeps the write and reports rcon_failed with the worker error when the worker rejects it', async () => {
    const { res, body } = await reloadVia(
      { kind: 'error', error: 'command refused' },
      'reload-worker-rejected',
    );

    expect(res.statusCode).toBe(200);
    expect(body.reload).toEqual({
      applied: false,
      reason: 'rcon_failed',
      detail: 'command refused',
    });
  });

  it('reports rcon_failed, not applied, when the game answers the reload with a rejection (#182)', async () => {
    const { res, body } = await reloadVia(
      { kind: 'ok', response: 'ERROR: AdminReloadServerConfig is not a valid admin command' },
      'reload-game-rejected',
    );

    expect(res.statusCode).toBe(200);
    expect(body.reload).toEqual({
      applied: false,
      reason: 'rcon_failed',
      detail: 'ERROR: AdminReloadServerConfig is not a valid admin command',
    });
  });

  it('reports rcon_failed instead of crashing when the worker answers with a malformed result', async () => {
    const { res, body } = await reloadVia({ kind: 'raw', payload: '{not json' }, 'reload-garbage');

    expect(res.statusCode).toBe(200);
    expect(body.reload.applied).toBe(false);
    expect(body.reload.reason).toBe('rcon_failed');
    expect(body.reload.detail).toBeTruthy();
  });

  it('does not retry directly when the worker took the command and never answered', async () => {
    const { res, body } = await reloadVia({ kind: 'silence' }, 'reload-silent');

    expect(res.statusCode).toBe(200);
    expect(body.reload).toEqual({ applied: false, reason: 'rcon_failed', detail: 'timeout' });
    expect(worker?.requests).toHaveLength(1);
  }, 15_000);
});
