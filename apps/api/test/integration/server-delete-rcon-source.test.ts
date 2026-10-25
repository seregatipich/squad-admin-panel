import { serverSettings, servers } from '@squad/db/schema';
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

// The route resolves the firewall source and hands it to the delete; the delete itself is
// covered by server-delete.test.ts. This pins the wiring (#262): without it the route would
// leave the restricted RCON rule on the host after a delete and nothing else would notice.
const reachability = vi.hoisted(() => ({ detectApiRoute: vi.fn() }));
vi.mock('../../src/lib/rcon-reachability.js', () => reachability);

let h: IntegrationHarness;

type RecordedRule = { action: string; port: number; proto: string; from?: string };

async function seedServer(): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Delete rcon source ${id}`,
    slug: `delete-rcon-source-${id}`,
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

async function deleteServer(): Promise<{ statusCode: number; rconRules: RecordedRule[] }> {
  const id = await seedServer();
  const rules: RecordedRule[] = [];
  h.bridge.ufwRule = async (p) => {
    rules.push({ action: p.action, port: p.port, proto: p.proto, from: p.from });
    return { output: '', status: 'ok' };
  };
  const res = await h.app.inject({
    method: 'DELETE',
    url: `/api/v1/servers/${id}`,
    headers: { cookie: await loginAsOwner(h) },
  });
  return { statusCode: res.statusCode, rconRules: rules.filter((r) => r.proto === 'tcp') };
}

describeIfDb('DELETE /api/v1/servers/:id RCON firewall rule', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(189401) } });
  });

  beforeEach(() => {
    Object.assign(h.bridge, makeFakeBridge());
    h.app.config.PANEL_RCON_SOURCE_CIDR = undefined;
    reachability.detectApiRoute.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('removes the RCON rule under the configured source and the unrestricted one', async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = '172.18.0.0/16';

    const { statusCode, rconRules } = await deleteServer();

    expect(statusCode).toBe(200);
    expect(rconRules).toEqual([
      { action: 'remove', port: 21114, proto: 'tcp', from: '172.18.0.0/16' },
      { action: 'remove', port: 21114, proto: 'tcp', from: undefined },
    ]);
  });

  it('removes the rule under the detected subnet when no source is configured', async () => {
    reachability.detectApiRoute.mockResolvedValue({
      kind: 'remote',
      address: '10.231.3.2',
      subnet: '10.231.3.0/24',
    });

    const { statusCode, rconRules } = await deleteServer();

    expect(statusCode).toBe(200);
    expect(rconRules).toEqual([
      { action: 'remove', port: 21114, proto: 'tcp', from: '10.231.3.0/24' },
      { action: 'remove', port: 21114, proto: 'tcp', from: undefined },
    ]);
  });

  it('still removes the unrestricted rule older installs created when there is no source', async () => {
    const { statusCode, rconRules } = await deleteServer();

    expect(statusCode).toBe(200);
    expect(rconRules).toEqual([{ action: 'remove', port: 21114, proto: 'tcp', from: undefined }]);
  });
});
