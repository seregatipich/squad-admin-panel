import { serverSettings, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

// #282: the source the RCON rule was opened for is recorded on the server's settings row, so a
// delete or an RCON port change finds the rule after PANEL_RCON_SOURCE_CIDR was edited. Before,
// the removal used the source computed at that moment, ufw matched nothing and the bridge
// reported success.
const reachability = vi.hoisted(() => ({
  detectApiRoute: vi.fn(),
  probeTcpPort: vi.fn(),
}));
vi.mock('../../src/lib/rcon-reachability.js', () => reachability);

// The sidecar relaunch writes real files under /run (see server-install-configs.test.ts).
vi.mock('../../src/lib/rnsquadjs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rnsquadjs.js')>()),
  writeSidecarConfig: vi.fn().mockResolvedValue(undefined),
  relaunchSidecar: vi.fn().mockResolvedValue({ containerId: 'rnsquadjs-xyz', mode: 'shadow' }),
}));

const OPENED_FOR = '172.18.0.0/16';
const EDITED_TO = '10.231.0.0/16';

type RecordedRule = { action: string; port: number; proto: string; from?: string };

let h: IntegrationHarness;
let cookie: string;
let ufwCalls: RecordedRule[];
let nextOffset = 0;

async function installServerOpenedFor(
  source: string | undefined,
): Promise<{ id: string; rconPort: number }> {
  nextOffset += 10;
  const rconPort = 35_300 + nextOffset;
  h.app.config.PANEL_RCON_SOURCE_CIDR = source;
  const created = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: {
      display_name: 'Stale rcon source',
      slug: `stale-rcon-source-${Math.random().toString(36).slice(2, 8)}`,
      description: 'rcon source recorded at install',
      game_port: 7_900 + nextOffset,
      query_port: 27_900 + nextOffset,
      beacon_port: 15_900 + nextOffset,
      rcon_port: rconPort,
      max_players: 80,
      tickrate: 50,
      multihome: '0.0.0.0',
      extra_args: '',
    },
  });
  if (created.statusCode !== 201) throw new Error(`create failed: ${created.body}`);
  const { id } = created.json<{ id: string }>();
  const installed = await h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${id}/install`,
    headers: { cookie },
  });
  expect(installed.statusCode).toBe(200);
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const lines = h.app.installProgress.snapshot(id);
    if (lines.some((l) => l.step === 'done' || l.step === 'error')) return { id, rconPort };
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('install did not reach a terminal progress line within 8s');
}

async function recordedSource(id: string): Promise<string | null | undefined> {
  const row = await h.db.query.serverSettings.findFirst({
    where: eq(serverSettings.serverId, id),
  });
  return row?.rconFirewallSource;
}

/** A port change is refused while the server runs; the install leaves it started. */
async function stop(id: string): Promise<void> {
  await h.db.update(servers).set({ status: 'stopped' }).where(eq(servers.id, id));
}

const rconRules = () => ufwCalls.filter((c) => c.proto === 'tcp');

describeIfDb('RCON firewall source recorded per server (#282)', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(282001) } });
    cookie = await loginAsOwner(h);
  });

  beforeEach(async () => {
    ufwCalls = [];
    Object.assign(h.bridge, makeFakeBridge(), {
      containerRun: async () => ({ container_id: 'fake-container-id', status: 'started' }),
      ufwRule: async (p: RecordedRule) => {
        ufwCalls.push({ action: p.action, port: p.port, proto: p.proto, from: p.from });
        return { output: '', status: 'ok' };
      },
    });
    await h.redis.del('depot:updating');
    reachability.detectApiRoute.mockReset().mockResolvedValue(undefined);
    reachability.probeTcpPort.mockReset().mockResolvedValue('reachable');
  });

  afterAll(async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = undefined;
    await h?.cleanup();
  });

  it('records the source the install opened the RCON rule for', async () => {
    const { id } = await installServerOpenedFor(OPENED_FOR);

    expect(await recordedSource(id)).toBe(OPENED_FOR);
  });

  it('records nothing when the install opened no RCON rule', async () => {
    const { id } = await installServerOpenedFor(undefined);

    expect(rconRules()).toEqual([]);
    expect(await recordedSource(id)).toBeNull();
  });

  it('delete removes the rule under the recorded source after the setting was edited', async () => {
    const { id, rconPort } = await installServerOpenedFor(OPENED_FOR);
    h.app.config.PANEL_RCON_SOURCE_CIDR = EDITED_TO;
    ufwCalls = [];

    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/servers/${id}`,
      headers: { cookie },
    });

    expect(res.statusCode).toBe(200);
    expect(rconRules()).toEqual([
      { action: 'remove', port: rconPort, proto: 'tcp', from: OPENED_FOR },
      { action: 'remove', port: rconPort, proto: 'tcp', from: undefined },
    ]);
  });

  it('an RCON port change removes the old port under the recorded source and records the new one', async () => {
    const { id, rconPort } = await installServerOpenedFor(OPENED_FOR);
    await stop(id);
    h.app.config.PANEL_RCON_SOURCE_CIDR = EDITED_TO;
    ufwCalls = [];

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { rcon_port: rconPort + 1 },
    });

    expect(res.statusCode).toBe(200);
    expect(rconRules()).toEqual([
      { action: 'add', port: rconPort + 1, proto: 'tcp', from: EDITED_TO },
      { action: 'remove', port: rconPort, proto: 'tcp', from: OPENED_FOR },
      { action: 'remove', port: rconPort, proto: 'tcp', from: undefined },
    ]);
    expect(await recordedSource(id)).toBe(EDITED_TO);
  });

  it('keeps the recorded source when the port change fails to open the new rule', async () => {
    const { id, rconPort } = await installServerOpenedFor(OPENED_FOR);
    await stop(id);
    h.app.config.PANEL_RCON_SOURCE_CIDR = EDITED_TO;
    h.bridge.ufwRule = async (p) => {
      if (p.action === 'add') throw new Error('ufw: exit status 1');
      return { output: '', status: 'ok' };
    };

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { rcon_port: rconPort + 2 },
    });

    expect(res.statusCode).toBe(502);
    expect(await recordedSource(id)).toBe(OPENED_FOR);
  });
});
