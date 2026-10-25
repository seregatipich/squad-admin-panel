import { serverCredentials, serverSettings, servers } from '@squad/db/schema';
import { serverSettingsView } from '@squad/shared-types';
import { eq, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './integration/harness.js';

// The api route to the RCON host comes from the machine the tests run on; the rule the port
// change opens depends on it, so the #262 cases decide it.
const reachability = vi.hoisted(() => ({ detectApiRoute: vi.fn() }));
vi.mock('../src/lib/rcon-reachability.js', () => reachability);

const OWNER_STEAM_ID = 76561198222000001n;

let h: IntegrationHarness;

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
});

beforeEach(async () => {
  // Port-conflict checks span every live server, and most cases seed the
  // same default ports; retire earlier cases' servers so each case sees only
  // its own, and hand it the stock fake bridge.
  await h.db
    .update(servers)
    .set({ status: 'stopped', deletedAt: new Date() })
    .where(isNull(servers.deletedAt));
  Object.assign(h.bridge, makeFakeBridge());
});

afterAll(async () => {
  await h?.cleanup();
});

/** Inserts a server + settings row and returns the server id. */
async function seedServer(opts: {
  slug: string;
  status?: string;
  gamePort?: number;
  queryPort?: number;
  beaconPort?: number;
  rconPort?: number;
}): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Test ${opts.slug}`,
    slug: opts.slug,
    status: (opts.status ?? 'stopped') as 'stopped',
  });
  await h.db.insert(serverSettings).values({
    serverId: id,
    installPath: `/var/lib/squad-panel/configs/${id}`,
    gamePort: opts.gamePort ?? 7787,
    queryPort: opts.queryPort ?? 27165,
    beaconPort: opts.beaconPort ?? 15000,
    rconPort: opts.rconPort ?? 21114,
    maxPlayers: 80,
    tickrate: 50,
  });
  await h.db.insert(serverCredentials).values({
    serverId: id,
    rconPort: opts.rconPort ?? 21114,
    rconPasswordEncrypted: Buffer.alloc(64, 0x01),
  });
  return id;
}

// ---------------------------------------------------------------------------
// PUT /api/v1/servers/:id/settings
// ---------------------------------------------------------------------------

describe('PUT /api/v1/servers/:id/settings', () => {
  it('updates max_players and tickrate on a stopped server → 200', async () => {
    const serverId = await seedServer({ slug: 'settings-update-ok', status: 'stopped' });
    const cookie = await loginAsOwner(h);

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { max_players: 60, tickrate: 40 },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { max_players: number; tickrate: number };
    expect(body.max_players).toBe(60);
    expect(body.tickrate).toBe(40);

    const row = await h.db.query.serverSettings.findFirst({
      where: eq(serverSettings.serverId, serverId),
    });
    expect(row?.maxPlayers).toBe(60);
    expect(row?.tickrate).toBe(40);

    const audit = await assertAuditRow(h, {
      action: 'server.update_settings',
      resource: 'server',
      targetId: serverId,
    });
    // before/after must be recorded: ports and resource limits are security-sensitive and must be reconstructible from audit_log.
    expect(audit.beforeSnapshot).toMatchObject({ max_players: 80, tickrate: 50 });
    expect(audit.afterSnapshot).toMatchObject({ max_players: 60, tickrate: 40 });
  });

  // server_settings.multihome is a Postgres `inet` column; a non-IP value must 400, not reach the UPDATE and 500.
  it('rejects a non-IP multihome value → 400', async () => {
    const serverId = await seedServer({ slug: 'settings-bad-multihome', status: 'stopped' });
    const cookie = await loginAsOwner(h);

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { multihome: 'not-an-ip' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('accepts a valid multihome IP → 200', async () => {
    const serverId = await seedServer({ slug: 'settings-good-multihome', status: 'stopped' });
    const cookie = await loginAsOwner(h);

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { multihome: '10.0.0.5' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ multihome: string }>().multihome).toBe('10.0.0.5');
  });

  it('rejects port change on a running server → 409', async () => {
    const serverId = await seedServer({ slug: 'settings-running-port', status: 'running' });
    const cookie = await loginAsOwner(h);

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { game_port: 7999 },
    });

    expect(res.statusCode).toBe(409);
    const body = res.json() as { error: string };
    expect(body.error).toBe('server_running');
  });

  it('rejects duplicate ports across servers → 409', async () => {
    // server A owns port 7790
    await seedServer({
      slug: 'settings-conflict-a',
      status: 'stopped',
      gamePort: 7790,
      queryPort: 27170,
      beaconPort: 15010,
      rconPort: 21120,
    });
    // server B wants to claim port 7790
    const serverBId = await seedServer({
      slug: 'settings-conflict-b',
      status: 'stopped',
      gamePort: 7800,
      queryPort: 27180,
      beaconPort: 15020,
      rconPort: 21130,
    });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverBId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { game_port: 7790 },
    });

    expect(res.statusCode).toBe(409);
    const body = res.json() as { error: string };
    expect(body.error).toBe('port_conflict');
  });

  // These knobs never reached `docker run`; a 200 told the
  // operator a memory/CPU limit was in force on an unlimited container.
  it('rejects never-applied resource limits → 400 and leaves the row untouched', async () => {
    const serverId = await seedServer({ slug: 'settings-resource-running', status: 'running' });
    const cookie = await loginAsOwner(h);

    for (const payload of [
      { cpu_weight: 500 },
      { cpu_affinity: '0-3' },
      { niceness: -5 },
      { io_weight: 100 },
      { extra_args: '-ExecCmds=quit' },
    ]) {
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/settings`,
        headers: { cookie, 'content-type': 'application/json' },
        payload,
      });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }

    const [row] = await h.db
      .select()
      .from(serverSettings)
      .where(eq(serverSettings.serverId, serverId));
    expect(row?.cpuWeight).toBeNull();
    expect(row?.extraArgs).toBe('');
  });

  // memory and PID limits are applied to the container at creation.
  describe('resource limits (#157)', () => {
    async function putSettings(serverId: string, payload: object) {
      return h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/settings`,
        headers: { cookie: await loginAsOwner(h), 'content-type': 'application/json' },
        payload,
      });
    }

    async function readRow(serverId: string) {
      const [row] = await h.db
        .select()
        .from(serverSettings)
        .where(eq(serverSettings.serverId, serverId));
      return row;
    }

    it('stores the limits and echoes them back, then clears them with null', async () => {
      const serverId = await seedServer({ slug: 'settings-limits-store', status: 'running' });

      const set = await putSettings(serverId, {
        memory_max_mb: 8192,
        memory_high_mb: 6144,
        pids_limit: 2048,
      });
      expect(set.statusCode).toBe(200);
      expect(set.json()).toMatchObject({
        memory_max_mb: 8192,
        memory_high_mb: 6144,
        pids_limit: 2048,
      });
      expect(await readRow(serverId)).toMatchObject({
        memoryMaxMb: 8192,
        memoryHighMb: 6144,
        pidsLimit: 2048,
      });

      const cleared = await putSettings(serverId, {
        memory_max_mb: null,
        memory_high_mb: null,
        pids_limit: null,
      });
      expect(cleared.statusCode).toBe(200);
      expect(await readRow(serverId)).toMatchObject({
        memoryMaxMb: null,
        memoryHighMb: null,
        pidsLimit: null,
      });
    });

    // The settings page validates the PUT response with serverSettingsView and
    // reports a response it cannot parse as an error after a successful save.
    it('answers with a body the settings page accepts', async () => {
      const serverId = await seedServer({ slug: 'settings-limits-view', status: 'stopped' });

      const res = await putSettings(serverId, { pids_limit: 1024, memory_max_mb: 4096 });

      expect(res.statusCode).toBe(200);
      const view = serverSettingsView.safeParse(res.json());
      expect(view.success, JSON.stringify(res.json())).toBe(true);
      expect(view.data).toMatchObject({ pids_limit: 1024, memory_max_mb: 4096 });
    });

    it('leaves a limit alone when the request does not mention it', async () => {
      const serverId = await seedServer({ slug: 'settings-limits-untouched' });
      await putSettings(serverId, { pids_limit: 512 });

      const res = await putSettings(serverId, { max_players: 70 });

      expect(res.statusCode).toBe(200);
      expect(await readRow(serverId)).toMatchObject({ pidsLimit: 512, maxPlayers: 70 });
    });

    it('rejects out-of-range limits → 400 and stores nothing', async () => {
      const serverId = await seedServer({ slug: 'settings-limits-range' });

      for (const payload of [
        { memory_max_mb: 100 },
        { memory_max_mb: 2_000_000 },
        { memory_high_mb: 0 },
        { pids_limit: 10 },
        { pids_limit: 100_000 },
        { pids_limit: 512.5 },
      ]) {
        const res = await putSettings(serverId, payload);
        expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      }

      expect(await readRow(serverId)).toMatchObject({
        memoryMaxMb: null,
        memoryHighMb: null,
        pidsLimit: null,
      });
    });

    it('rejects a soft limit above the hard limit, also against the stored value', async () => {
      const serverId = await seedServer({ slug: 'settings-limits-order' });

      const together = await putSettings(serverId, { memory_high_mb: 8192, memory_max_mb: 4096 });
      expect(together.statusCode).toBe(400);

      await putSettings(serverId, { memory_max_mb: 4096 });
      const softAboveStoredHard = await putSettings(serverId, { memory_high_mb: 8192 });
      expect(softAboveStoredHard.statusCode).toBe(400);
      expect(softAboveStoredHard.json()).toMatchObject({ error: 'memory_high_exceeds_max' });

      await putSettings(serverId, { memory_high_mb: 2048 });
      const hardBelowStoredSoft = await putSettings(serverId, { memory_max_mb: 1024 });
      expect(hardBelowStoredSoft.statusCode).toBe(400);
      expect(hardBelowStoredSoft.json()).toMatchObject({ error: 'memory_high_exceeds_max' });

      expect(await readRow(serverId)).toMatchObject({ memoryMaxMb: 4096, memoryHighMb: 2048 });
    });

    it('rejects an unauthenticated request → 401 and stores nothing', async () => {
      const serverId = await seedServer({ slug: 'settings-limits-auth' });

      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/settings`,
        headers: { 'content-type': 'application/json' },
        payload: { pids_limit: 512 },
      });

      expect(res.statusCode).toBe(401);
      expect((await readRow(serverId))?.pidsLimit).toBeNull();
    });
  });

  it('still accepts the unset value of each resource knob → 200', async () => {
    const serverId = await seedServer({ slug: 'settings-resource-unset', status: 'running' });
    const cookie = await loginAsOwner(h);

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { extra_args: '', cpu_weight: null, memory_max_mb: null, max_players: 90 },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { max_players: number }).max_players).toBe(90);
  });

  // multihome becomes the RCONIP=/MULTIHOME= launch arguments.
  it('rejects a non-IP multihome → 400 and accepts an IP literal → 200', async () => {
    const serverId = await seedServer({ slug: 'settings-multihome', status: 'stopped' });
    const cookie = await loginAsOwner(h);
    const put = (multihome: string) =>
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/settings`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: { multihome },
      });

    expect((await put('0.0.0.0 -ExecCmds=quit')).statusCode).toBe(400);
    expect((await put('localhost')).statusCode).toBe(400);
    const ok = await put('10.0.0.7');
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { multihome: string }).multihome).toBe('10.0.0.7');
  });

  it('calls ufwRule remove+add when a port changes on a stopped server', async () => {
    const serverId = await seedServer({
      slug: 'settings-ufw',
      status: 'stopped',
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
    const ufwCalls: Array<{ action: string; port: number; proto: string }> = [];
    h.bridge.ufwRule = vi.fn(async (p) => {
      ufwCalls.push({ action: p.action, port: p.port, proto: p.proto });
      return { output: '', status: 'ok' };
    });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { game_port: 7799 },
    });

    expect(res.statusCode).toBe(200);
    expect(ufwCalls).toContainEqual({ action: 'remove', port: 7787, proto: 'udp' });
    expect(ufwCalls).toContainEqual({ action: 'add', port: 7799, proto: 'udp' });
  });

  // Regression: old rules were removed before the new ones
  // were added and before the DB was written, so a failing `add` left the old
  // ports closed, some new ones open and server_settings on the old ports.
  it('keeps the old ports open and rolls back added rules when a ufw add fails', async () => {
    const serverId = await seedServer({ slug: 'settings-ufw-fail', status: 'stopped' });
    const ufwCalls: Array<{ action: string; port: number; proto: string }> = [];
    h.bridge.ufwRule = vi.fn(async (p) => {
      ufwCalls.push({ action: p.action, port: p.port, proto: p.proto });
      if (p.action === 'add' && p.port === 27199) throw new Error('ufw: exit status 1');
      return { output: '', status: 'ok' };
    });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { game_port: 7799, query_port: 27199 },
    });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'ufw_update_failed' });
    expect(ufwCalls.filter((c) => c.action === 'remove' && c.port === 7787)).toHaveLength(0);
    expect(ufwCalls.filter((c) => c.action === 'remove' && c.port === 27165)).toHaveLength(0);
    // The rule that did get added is taken back out.
    expect(ufwCalls).toContainEqual({ action: 'remove', port: 7799, proto: 'udp' });
    const [row] = await h.db
      .select({ gamePort: serverSettings.gamePort, queryPort: serverSettings.queryPort })
      .from(serverSettings)
      .where(eq(serverSettings.serverId, serverId));
    expect(row).toEqual({ gamePort: 7787, queryPort: 27165 });
  });

  it('adds new rules before removing old ones and keeps a rule a swapped port still needs', async () => {
    const serverId = await seedServer({ slug: 'settings-ufw-swap', status: 'stopped' });
    const ufwCalls: Array<{ action: string; port: number; proto: string }> = [];
    h.bridge.ufwRule = vi.fn(async (p) => {
      ufwCalls.push({ action: p.action, port: p.port, proto: p.proto });
      return { output: '', status: 'ok' };
    });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      // game 7787 → 27165 and query 27165 → 7787: both udp rules stay needed.
      payload: { game_port: 27165, query_port: 7787, beacon_port: 15001 },
    });

    expect(res.statusCode).toBe(200);
    expect(ufwCalls).toEqual([
      { action: 'add', port: 15001, proto: 'udp' },
      { action: 'remove', port: 15000, proto: 'udp' },
    ]);
  });

  it('returns 404 for an unknown server id', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${uuidv7()}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { max_players: 50 },
    });
    expect(res.statusCode).toBe(404);
  });

  it('returns 401 without authentication', async () => {
    const serverId = await seedServer({ slug: 'settings-unauth', status: 'stopped' });
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { 'content-type': 'application/json' },
      payload: { max_players: 50 },
    });
    expect(res.statusCode).toBe(401);
  });
});

// #262: RCON is opened in ufw only for PANEL_RCON_SOURCE_CIDR, and a port change must
// close the old port whether its rule was created restricted or, before #262, for everyone.
describe('PUT /api/v1/servers/:id/settings RCON firewall rule', () => {
  type RecordedRule = { action: string; port: number; proto: string; from?: string };
  let ufwCalls: RecordedRule[];

  async function changeRconPort(slug: string, newPort: number) {
    const serverId = await seedServer({ slug, status: 'stopped', rconPort: 21114 });
    ufwCalls = [];
    h.bridge.ufwRule = vi.fn(async (p) => {
      ufwCalls.push({ action: p.action, port: p.port, proto: p.proto, from: p.from });
      return { output: '', status: 'ok' };
    });
    const cookie = await loginAsOwner(h);
    return h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { rcon_port: newPort },
    });
  }

  beforeEach(() => {
    reachability.detectApiRoute.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = undefined;
  });

  it('opens the new port for the subnet the api connects from when no source is configured', async () => {
    reachability.detectApiRoute.mockResolvedValue({
      kind: 'remote',
      address: '10.231.3.2',
      subnet: '10.231.3.0/24',
    });

    const res = await changeRconPort('settings-rcon-detected', 21199);

    expect(res.statusCode).toBe(200);
    expect(ufwCalls).toEqual([
      { action: 'add', port: 21199, proto: 'tcp', from: '10.231.3.0/24' },
      { action: 'remove', port: 21114, proto: 'tcp', from: '10.231.3.0/24' },
      { action: 'remove', port: 21114, proto: 'tcp', from: undefined },
    ]);
  });

  it('opens the new port for the configured source and closes the old restricted and legacy rules', async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = '172.18.0.0/16';

    const res = await changeRconPort('settings-rcon-source', 21199);

    expect(res.statusCode).toBe(200);
    expect(ufwCalls).toEqual([
      { action: 'add', port: 21199, proto: 'tcp', from: '172.18.0.0/16' },
      { action: 'remove', port: 21114, proto: 'tcp', from: '172.18.0.0/16' },
      { action: 'remove', port: 21114, proto: 'tcp', from: undefined },
    ]);
  });

  it('takes the restricted rule back out when the bridge fails after adding it', async () => {
    h.app.config.PANEL_RCON_SOURCE_CIDR = '172.18.0.0/16';
    const serverId = await seedServer({
      slug: 'settings-rcon-legacy-fail',
      status: 'stopped',
      rconPort: 21114,
    });
    ufwCalls = [];
    // The bridge adds the restricted rule, then fails to remove the unrestricted one.
    h.bridge.ufwRule = vi.fn(async (p) => {
      ufwCalls.push({ action: p.action, port: p.port, proto: p.proto, from: p.from });
      if (p.action === 'add') {
        throw new Error('restricted rule added, but the unrestricted rule could not be removed');
      }
      return { output: '', status: 'ok' };
    });
    const cookie = await loginAsOwner(h);

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { rcon_port: 21199 },
    });

    expect(res.statusCode).toBe(502);
    expect(ufwCalls).toEqual([
      { action: 'add', port: 21199, proto: 'tcp', from: '172.18.0.0/16' },
      { action: 'remove', port: 21199, proto: 'tcp', from: '172.18.0.0/16' },
    ]);
    const [row] = await h.db
      .select({ rconPort: serverSettings.rconPort })
      .from(serverSettings)
      .where(eq(serverSettings.serverId, serverId));
    expect(row?.rconPort).toBe(21114);
  });

  it('opens no new rule without a configured source but still closes the old open rule', async () => {
    const res = await changeRconPort('settings-rcon-no-source', 21199);

    expect(res.statusCode).toBe(200);
    expect(ufwCalls).toEqual([{ action: 'remove', port: 21114, proto: 'tcp', from: undefined }]);
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/servers/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/servers/:id', () => {
  it('updates display_name and tags → 200', async () => {
    const serverId = await seedServer({ slug: 'patch-meta', status: 'stopped' });
    const cookie = await loginAsOwner(h);

    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { display_name: 'New Name', tags: ['pvp', 'ru'] },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { display_name: string; tags: string[]; id: string };
    expect(body.display_name).toBe('New Name');
    expect(body.tags).toEqual(['pvp', 'ru']);
    expect(body.id).toBe(serverId);

    // verify DB
    const row = await h.db.query.servers.findFirst({ where: eq(servers.id, serverId) });
    expect(row?.displayName).toBe('New Name');
    expect(row?.tags).toEqual(['pvp', 'ru']);

    const audit = await assertAuditRow(h, {
      action: 'server.patch',
      resource: 'server',
      targetId: serverId,
    });
    // PATCH /servers/:id must audit before/after; the license key itself must stay redacted in the snapshot.
    expect(audit.beforeSnapshot).toMatchObject({ display_name: 'Test patch-meta' });
    expect(audit.afterSnapshot).toMatchObject({ display_name: 'New Name', tags: ['pvp', 'ru'] });
    expect(audit.afterSnapshot).not.toHaveProperty('license_key');
  });

  it('updates description (nullable)', async () => {
    const serverId = await seedServer({ slug: 'patch-desc', status: 'stopped' });
    const cookie = await loginAsOwner(h);

    // set description
    const res1 = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { description: 'A cool server' },
    });
    expect(res1.statusCode).toBe(200);
    expect((res1.json() as { description: string }).description).toBe('A cool server');

    // clear description
    const res2 = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { description: null },
    });
    expect(res2.statusCode).toBe(200);
    expect((res2.json() as { description: string | null }).description).toBeNull();
  });

  it('returns 404 for an unknown server id', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${uuidv7()}`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { display_name: 'X' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('returns 401 without authentication', async () => {
    const serverId = await seedServer({ slug: 'patch-unauth', status: 'stopped' });
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/servers/${serverId}`,
      headers: { 'content-type': 'application/json' },
      payload: { display_name: 'X' },
    });
    expect(res.statusCode).toBe(401);
  });
});
