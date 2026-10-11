import { serverSettings, servers } from '@squad/db/schema';
import type { DiagEvent } from '@squad/diag';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

/**
 * Failure paths of `POST /api/v1/servers/:id/start` and `/restart`: a stopped
 * server without launch settings is refused with 400, and a bridge failure
 * while (re)creating the container is reported in diagnostics before the error
 * reaches the caller as a 500 — never swallowed into a 200.
 */

let h: IntegrationHarness;
let captured: DiagEvent[];

async function seedServer(withSettings: boolean): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Start failure ${id}`,
    slug: `start-failure-${id}`,
    status: 'stopped',
  });
  if (withSettings) {
    await h.db.insert(serverSettings).values({
      serverId: id,
      installPath: `/var/lib/squad-panel/configs/${id}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
  }
  return id;
}

async function post(action: 'start' | 'restart', id: string) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${id}/${action}`,
    headers: { cookie: await loginAsOwner(h) },
  });
}

describeIfDb('server start and restart failure paths', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(189300) } });
  });

  beforeEach(() => {
    captured = [];
    h.app.diag.emit = async (event) => {
      captured.push(event);
    };
    Object.assign(h.bridge, makeFakeBridge());
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it.each(['start', 'restart'] as const)(
    'POST /%s answers 400 server_not_installed for a server without launch settings',
    async (action) => {
      const id = await seedServer(false);
      const containerRun = vi.fn(async () => ({ container_id: 'unexpected' }));
      h.bridge.containerRun = containerRun;

      const res = await post(action, id);

      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'server_not_installed' });
      expect(containerRun).not.toHaveBeenCalled();
      const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
      expect(row?.status).toBe('stopped');
    },
  );

  it('POST /start reports a failed container creation in diagnostics and answers 500', async () => {
    const id = await seedServer(true);
    h.bridge.containerInspect = async () => ({ state: 'not_found', running: false });
    h.bridge.containerRun = async () => {
      throw new Error('docker daemon unreachable');
    };

    const res = await post('start', id);

    expect(res.statusCode).toBe(500);
    const failed = captured.find((event) => event.kind === 'server.start.failed');
    expect(failed).toMatchObject({
      severity: 'error',
      serverId: id,
      message: 'start failed: docker daemon unreachable',
    });
    expect(captured.some((event) => event.kind === 'server.start.done')).toBe(false);
  });

  it('POST /restart reports a failed container recreation in diagnostics and answers 500', async () => {
    const id = await seedServer(true);
    h.bridge.containerInspect = async () => ({ state: 'not_found', running: false });
    h.bridge.containerRun = async () => {
      throw new Error('image pull failed');
    };

    const res = await post('restart', id);

    expect(res.statusCode).toBe(500);
    const failed = captured.find((event) => event.kind === 'server.restart.failed');
    expect(failed).toMatchObject({
      severity: 'error',
      serverId: id,
      message: 'restart failed: image pull failed',
    });
    expect(captured.some((event) => event.kind === 'server.restart.done')).toBe(false);
  });
});
