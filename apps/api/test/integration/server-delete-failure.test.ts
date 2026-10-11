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
 * `DELETE /api/v1/servers/:id` backs every config file up before it removes
 * anything. When a file cannot be read (a bridge fault that is not "missing
 * file") the delete must abort with 500 `delete_failed`, leave the server row
 * live and touch neither the container nor the data directories, and report
 * the failure in diagnostics.
 */

let h: IntegrationHarness;
let captured: DiagEvent[];

async function seedServer(): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Delete failure ${id}`,
    slug: `delete-failure-${id}`,
    status: 'stopped',
  });
  await h.db.insert(serverSettings).values({
    serverId: id,
    installPath: `/var/lib/squad-panel/configs/${id}`,
    gamePort: 7787,
    queryPort: 27165,
    beaconPort: 15000,
    rconPort: 21114,
  });
  return id;
}

describeIfDb('DELETE /api/v1/servers/:id when the config backup fails', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(189400) } });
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

  it('answers 500 delete_failed, keeps the server live and removes nothing', async () => {
    const id = await seedServer();
    h.bridge.fileRead = async () => {
      throw new Error('bridge socket timeout');
    };
    const containerRm = vi.fn(async () => ({ status: 'ok' }));
    const directoryDelete = vi.fn(async () => ({ removed: true }));
    h.bridge.containerRm = containerRm;
    h.bridge.directoryDelete = directoryDelete;

    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}`,
      headers: { cookie: await loginAsOwner(h) },
    });

    expect(res.statusCode).toBe(500);
    const body = res.json<{ error: string; message: string }>();
    expect(body.error).toBe('delete_failed');
    expect(body.message).toContain('could not back up');
    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.deletedAt).toBeNull();
    expect(containerRm).not.toHaveBeenCalled();
    expect(directoryDelete).not.toHaveBeenCalled();
    const failed = captured.find((event) => event.kind === 'server.soft_delete.failed');
    expect(failed).toMatchObject({ severity: 'error', serverId: id });
    expect(captured.some((event) => event.kind === 'server.soft_delete.done')).toBe(false);
  });

  it('succeeds on the retry once the bridge answers again', async () => {
    const id = await seedServer();
    h.bridge.fileRead = async () => {
      throw new Error('bridge socket timeout');
    };
    const first = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}`,
      headers: { cookie: await loginAsOwner(h) },
    });
    expect(first.statusCode).toBe(500);

    Object.assign(h.bridge, makeFakeBridge());
    const retry = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}`,
      headers: { cookie: await loginAsOwner(h) },
    });

    expect(retry.statusCode).toBe(200);
    const [row] = await h.db.select().from(servers).where(eq(servers.id, id));
    expect(row?.deletedAt).not.toBeNull();
  });
});
