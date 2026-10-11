import { serverSettings, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './integration/harness.js';

// A server whose install never finished (`pending`, or `failed` with no
// container id) has settings rows but no container. /start and /restart used
// to run a container for it anyway; they now answer 400 server_not_installed
// and leave the row and the bridge untouched, so the operator has to retry
// the install.

const OWNER_STEAM_ID = testSteamId(933);

async function seedServer(
  h: IntegrationHarness,
  status: string,
  containerId: string | null,
): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Not installed ${id.slice(0, 4)}`,
    slug: `not-installed-${id}`,
    status,
    containerId,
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

let h: IntegrationHarness;
let bridgeCalls: string[];

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
});

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(async () => {
  bridgeCalls = [];
  const base = makeFakeBridge();
  Object.assign(h.bridge, base, {
    containerInspect: async (p: { name: string }) => ({
      ...(await base.containerInspect(p)),
      state: 'exited',
      running: false,
    }),
    containerStart: async ({ name }: { name: string }) => {
      bridgeCalls.push(`start:${name}`);
      return { status: 'ok' };
    },
    containerRun: async ({ server_id }: { server_id: string }) => {
      bridgeCalls.push(`run:${server_id}`);
      return { container_id: 'fake-container-id', status: 'started' };
    },
  });
  await h.redis.del('depot:updating');
});

describe.each(['start', 'restart'] as const)('POST /api/v1/servers/:id/%s', (action) => {
  it.each(['pending', 'failed'])(
    'refuses a %s server that was never installed and never touches the container',
    async (status) => {
      const id = await seedServer(h, status, null);

      const cookie = await loginAsOwner(h);
      const resp = await h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${id}/${action}`,
        headers: { cookie },
      });

      expect(resp.statusCode).toBe(400);
      expect(resp.json().error).toBe('server_not_installed');
      expect(bridgeCalls).toEqual([]);
      const row = await h.db.query.servers.findFirst({ where: eq(servers.id, id) });
      expect(row?.status).toBe(status);
    },
  );

  it('still runs an installed server that is stopped', async () => {
    const id = await seedServer(h, 'stopped', 'fake-container-id');

    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/${action}`,
      headers: { cookie },
    });

    expect(resp.statusCode).toBe(200);
    expect(bridgeCalls.length).toBeGreaterThan(0);
  });
});
