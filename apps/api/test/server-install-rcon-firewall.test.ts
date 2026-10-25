import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './integration/harness.js';

// #262: RCON is a plaintext, password-only protocol with full admin power. The
// install opens its TCP port in ufw only for the source the panel connects from
// (PANEL_RCON_SOURCE_CIDR), never for every address.

// The route detection and the port probe talk to the machine the tests run on; the install
// reacts to their answers, so each test decides them.
const reachability = vi.hoisted(() => ({
  detectApiRoute: vi.fn(),
  probeTcpPort: vi.fn(),
}));
vi.mock('../src/lib/rcon-reachability.js', () => reachability);

const EGRESS_ROUTE = { kind: 'remote', address: '10.231.3.2', subnet: '10.231.3.0/24' } as const;

// The sidecar relaunch writes real files under /run; keep install tests off
// the host's runtime dir (see server-install-configs.test.ts).
vi.mock('../src/lib/rnsquadjs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/rnsquadjs.js')>()),
  writeSidecarConfig: vi.fn().mockResolvedValue(undefined),
  relaunchSidecar: vi.fn().mockResolvedValue({ containerId: 'rnsquadjs-xyz', mode: 'shadow' }),
}));

const OWNER_STEAM_ID = testSteamId(962);
let nextPortOffset = 0;

interface UfwCall {
  action: string;
  proto: string;
  port: number;
  comment?: string;
  from?: string;
}

let h: IntegrationHarness;
let ufwCalls: UfwCall[];

async function installServer(): Promise<{
  id: string;
  ports: { game: number; query: number; beacon: number; rcon: number };
  lines: Array<{ step: string; message: string; stream?: string }>;
}> {
  const cookie = await loginAsOwner(h);
  nextPortOffset += 10;
  const ports = {
    game: 7_900 + nextPortOffset,
    query: 27_900 + nextPortOffset,
    beacon: 15_900 + nextPortOffset,
    rcon: 35_100 + nextPortOffset,
  };
  const created = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: {
      display_name: 'Install rcon firewall',
      slug: `install-rcon-fw-${nextPortOffset}`,
      description: 'rcon source restriction fixture',
      game_port: ports.game,
      query_port: ports.query,
      beacon_port: ports.beacon,
      rcon_port: ports.rcon,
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
    if (lines.some((l) => l.step === 'done' || l.step === 'error')) return { id, ports, lines };
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('install did not reach a terminal progress line within 8s');
}

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
});

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(async () => {
  ufwCalls = [];
  Object.assign(h.bridge, makeFakeBridge(), {
    containerRun: async () => ({ container_id: 'fake-container-id', status: 'started' }),
    ufwRule: async (p: UfwCall) => {
      ufwCalls.push(p);
      return { output: '', status: 'ok' };
    },
  });
  await h.redis.del('depot:updating');
  h.app.config.PANEL_RCON_SOURCE_CIDR = undefined;
  reachability.detectApiRoute.mockReset().mockResolvedValue(undefined);
  reachability.probeTcpPort.mockReset().mockResolvedValue('reachable');
});

describe('POST /api/v1/servers/:id/install firewall rules', () => {
  it('opens the RCON port only for PANEL_RCON_SOURCE_CIDR and the game ports for everyone', async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = '172.18.0.0/16';

    const { ports } = await installServer();

    const added = ufwCalls.filter((c) => c.action === 'add');
    expect(added).toHaveLength(4);
    const rcon = added.filter((c) => c.proto === 'tcp');
    expect(rcon).toHaveLength(1);
    expect(rcon[0]).toMatchObject({ port: ports.rcon, from: '172.18.0.0/16' });
    expect(rcon[0]?.comment).toMatch(/^squad-rcon-[0-9a-f]{8}$/);
    for (const udp of added.filter((c) => c.proto === 'udp')) {
      expect(udp.from).toBeUndefined();
    }
    expect(added.filter((c) => c.proto === 'udp').map((c) => c.port)).toEqual([
      ports.game,
      ports.query,
      ports.beacon,
    ]);
  });

  it('opens no RCON rule at all when the source is not configured, and says so', async () => {
    const { ports, lines } = await installServer();

    const added = ufwCalls.filter((c) => c.action === 'add');
    expect(added.map((c) => `${c.proto}/${c.port}`)).toEqual([
      `udp/${ports.game}`,
      `udp/${ports.query}`,
      `udp/${ports.beacon}`,
    ]);
    const warning = lines.find(
      (l) =>
        l.step === 'ufw' && l.stream === 'stderr' && l.message.includes('PANEL_RCON_SOURCE_CIDR'),
    );
    expect(warning).toBeDefined();
  });
  it('uses the subnet the api connects from when the source is not configured', async () => {
    reachability.detectApiRoute.mockResolvedValue(EGRESS_ROUTE);

    const { ports, lines } = await installServer();

    const rcon = ufwCalls.filter((c) => c.action === 'add' && c.proto === 'tcp');
    expect(rcon).toHaveLength(1);
    expect(rcon[0]).toMatchObject({ port: ports.rcon, from: '10.231.3.0/24' });
    expect(lines.some((l) => l.step === 'ufw' && l.message.includes('from 10.231.3.0/24'))).toBe(
      true,
    );
    expect(lines.some((l) => l.stream === 'stderr' && l.step === 'ufw')).toBe(false);
  });

  it('opens no rule and no warning when the api reaches RCON without leaving the machine', async () => {
    reachability.detectApiRoute.mockResolvedValue({ kind: 'local' });

    const { ports, lines } = await installServer();

    expect(ufwCalls.filter((c) => c.proto === 'tcp')).toEqual([]);
    expect(lines.some((l) => l.step === 'ufw' && l.stream === 'stderr')).toBe(false);
    const note = lines.find((l) => l.step === 'ufw' && l.message.includes('needs no ufw rule'));
    expect(note?.message).toContain(`tcp/${ports.rcon}`);
    expect(note?.stream).toBe('stdout');
  });

  it('warns, naming the right subnet, when the configured source misses the api address', async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = '10.231.1.0/24';
    reachability.detectApiRoute.mockResolvedValue(EGRESS_ROUTE);

    const { lines } = await installServer();

    expect(ufwCalls.find((c) => c.proto === 'tcp')?.from).toBe('10.231.1.0/24');
    const warning = lines.find((l) => l.step === 'ufw' && l.stream === 'stderr');
    expect(warning?.message).toContain('PANEL_RCON_SOURCE_CIDR=10.231.3.0/24');
    expect(warning?.message).toContain('10.231.3.2');
  });

  it('reports that RCON is reachable after the rule is in place', async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = '172.18.0.0/16';

    const { ports, lines } = await installServer();

    expect(reachability.probeTcpPort).toHaveBeenCalledWith(expect.any(String), ports.rcon);
    const line = lines.find((l) => l.message.includes(`tcp/${ports.rcon} reachable`));
    expect(line?.stream).toBe('stdout');
  });

  it('says the firewall drops the api connections when the RCON port is filtered', async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = '10.231.1.0/24';
    reachability.detectApiRoute.mockResolvedValue(EGRESS_ROUTE);
    reachability.probeTcpPort.mockResolvedValue('filtered');

    const { ports, lines } = await installServer();

    const line = lines.find((l) => l.stream === 'stderr' && l.message.includes('did not answer'));
    expect(line?.message).toContain(`tcp/${ports.rcon}`);
    expect(line?.message).toContain('10.231.3.2');
    expect(line?.message).toContain('PANEL_RCON_SOURCE_CIDR=10.231.3.0/24');
    expect(lines.some((l) => l.step === 'done')).toBe(true);
  });
});
