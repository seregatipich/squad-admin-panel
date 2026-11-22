import { serverLogSources, servers } from '@squad/db/schema';
import { LOG_SOURCE_ERROR_REASONS, LOG_SOURCE_STALE_AFTER_MS } from '@squad/shared-config';
import { logSourceStatusKey } from '@squad/shared-types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

// #175: GET /api/v1/servers and /servers/:id tell the web which state an external server's
// SquadGame.log feed is in, from the server_log_sources row, the worker's status key and the
// online player count.

const OWNER_STEAM_ID = 76561198000000775n;
const SECRET_HOST = '203.0.113.77';
const SECRET_PATH = '/opt/squad-secret/SquadGame/Saved/Logs/SquadGame.log';

let h: IntegrationHarness;
let cookie: string;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    seedOwnerGuard: true,
    bridge: makeFakeBridge(),
  });
  cookie = await loginAsOwner(h);
});

afterAll(async () => {
  await h.cleanup();
});

afterEach(async () => {
  await h.db.delete(servers);
});

let slugCounter = 0;

async function seedServer(runtime: 'external' | 'container'): Promise<string> {
  slugCounter += 1;
  const [row] = await h.db
    .insert(servers)
    .values({
      id: uuidv7(),
      displayName: `Log source ${runtime} ${slugCounter}`,
      slug: `log-source-summary-${slugCounter}`,
      status: runtime === 'external' ? 'running' : 'stopped',
      runtime,
    })
    .returning({ id: servers.id });
  if (!row) throw new Error('seed failed');
  return row.id;
}

async function addSource(serverId: string, enabled = true): Promise<void> {
  await h.db.insert(serverLogSources).values({
    serverId,
    sshHost: SECRET_HOST,
    sshUser: 'squad-secret-user',
    sshPrivateKeyEncrypted: Buffer.from('not-a-real-key'),
    sshPublicKey: 'ssh-rsa AAAA secret-public-key',
    logPath: SECRET_PATH,
    enabled,
  });
}

async function setStatus(
  serverId: string,
  status: { state: string; last_line_at?: string | null; error?: string | null },
): Promise<void> {
  await h.redis.set(
    logSourceStatusKey(serverId),
    JSON.stringify({ ts: new Date().toISOString(), lines: 5, ...status }),
    'EX',
    60,
  );
}

async function setPlayers(serverId: string, playerCount: number): Promise<void> {
  await h.redis.set(
    `rcon:status:${serverId}`,
    JSON.stringify({ state: 'connected', player_count: playerCount }),
    'EX',
    60,
  );
}

async function listLogSource(serverId: string) {
  const res = await h.app.inject({
    method: 'GET',
    url: '/api/v1/servers',
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  const item = res
    .json<{ items: Array<{ id: string; log_source: unknown }> }>()
    .items.find((candidate) => candidate.id === serverId);
  return { body: res.body, logSource: item?.log_source };
}

async function detailLogSource(serverId: string) {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v1/servers/${serverId}`,
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return { body: res.body, logSource: res.json<{ log_source: unknown }>().log_source };
}

describe('log_source on the server list and detail (#175)', () => {
  it('is null for a panel-hosted server', async () => {
    const id = await seedServer('container');
    expect((await listLogSource(id)).logSource).toBeNull();
    expect((await detailLogSource(id)).logSource).toBeNull();
  });

  it('reports not_configured for an external server without a source row', async () => {
    const id = await seedServer('external');
    const expected = { state: 'not_configured', last_line_at: null, error: null };
    expect((await listLogSource(id)).logSource).toEqual(expected);
    expect((await detailLogSource(id)).logSource).toEqual(expected);
  });

  it('reports disabled even when a status key is left over', async () => {
    const id = await seedServer('external');
    await addSource(id, false);
    await setStatus(id, { state: 'connected' });
    expect((await listLogSource(id)).logSource).toMatchObject({ state: 'disabled' });
    expect((await detailLogSource(id)).logSource).toMatchObject({ state: 'disabled' });
  });

  it('reports no_report for an enabled source the worker has not written a status for', async () => {
    const id = await seedServer('external');
    await addSource(id);
    expect((await listLogSource(id)).logSource).toMatchObject({ state: 'no_report' });
    expect((await detailLogSource(id)).logSource).toMatchObject({ state: 'no_report' });
  });

  it('reports connecting, error and connected from the status key', async () => {
    const id = await seedServer('external');
    await addSource(id);
    const recent = new Date(Date.now() - 5_000).toISOString();

    await setStatus(id, { state: 'connecting', error: null });
    expect((await listLogSource(id)).logSource).toMatchObject({ state: 'connecting' });

    await setStatus(id, { state: 'error', error: LOG_SOURCE_ERROR_REASONS.authFailed });
    expect(await detailLogSource(id)).toMatchObject({
      logSource: { state: 'error', error: LOG_SOURCE_ERROR_REASONS.authFailed },
    });

    await setStatus(id, { state: 'connected', last_line_at: recent });
    expect((await listLogSource(id)).logSource).toEqual({
      state: 'connected',
      last_line_at: recent,
      error: null,
    });
  });

  it('reports stale only while players are online, on both endpoints', async () => {
    const id = await seedServer('external');
    await addSource(id);
    const silent = new Date(Date.now() - LOG_SOURCE_STALE_AFTER_MS - 60_000).toISOString();
    await setStatus(id, { state: 'connected', last_line_at: silent });

    expect((await listLogSource(id)).logSource).toMatchObject({ state: 'connected' });

    await setPlayers(id, 12);
    expect((await listLogSource(id)).logSource).toMatchObject({ state: 'stale' });
    expect((await detailLogSource(id)).logSource).toMatchObject({ state: 'stale' });

    await setPlayers(id, 0);
    expect((await listLogSource(id)).logSource).toMatchObject({ state: 'connected' });
    await h.redis.del(`rcon:status:${id}`);
  });

  it('never exposes the host, user or path from a raw error text in the status key', async () => {
    const id = await seedServer('external');
    await addSource(id);
    const raw = [
      `connect ECONNREFUSED ${SECRET_HOST}:22`,
      'squad-secret-user@game-host-secret.example: permission denied',
      `tail: cannot open '${SECRET_PATH}'`,
    ];
    for (const error of raw) {
      await setStatus(id, { state: 'error', error });
      for (const { body, logSource } of [await listLogSource(id), await detailLogSource(id)]) {
        expect(logSource).toMatchObject({
          state: 'error',
          error: LOG_SOURCE_ERROR_REASONS.unknown,
        });
        for (const secret of [SECRET_HOST, 'squad-secret-user', 'game-host-secret', SECRET_PATH]) {
          expect(body).not.toContain(secret);
        }
      }
    }
  });

  it('never exposes the host, user, path or key of the source', async () => {
    const id = await seedServer('external');
    await addSource(id);
    await setStatus(id, { state: 'connected', last_line_at: new Date().toISOString() });
    for (const { body } of [await listLogSource(id), await detailLogSource(id)]) {
      for (const secret of [SECRET_HOST, 'squad-secret-user', SECRET_PATH, 'secret-public-key']) {
        expect(body).not.toContain(secret);
      }
    }
  });
});
