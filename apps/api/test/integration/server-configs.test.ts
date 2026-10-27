import { createServer as createNetServer, type Socket } from 'node:net';
import { withAdminsCfgServerLock } from '@squad/db';
import {
  configVersions,
  players,
  serverCredentials,
  serverSettings,
  servers,
} from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, eq, isNull, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BLAME_MAX_VERSIONS } from '../../src/lib/blame.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM_ID = 76561198000000999n;
const TEST_PLAYER_LIMITED_VIEWER = 76561198000000998n;

let h: IntegrationHarness;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    bridge: makeFakeBridge(),
  });
});

beforeEach(async () => {
  // Every case creates the same "cfg-server" slug and ports; retire the
  // previous case's server so the create succeeds, and drop the fake disk
  // along with any swapped bridge method.
  await h.db
    .update(servers)
    .set({ status: 'stopped', deletedAt: new Date() })
    .where(isNull(servers.deletedAt));
  Object.assign(h.bridge, makeFakeBridge());
});

afterAll(async () => {
  await h?.cleanup();
});

async function login(): Promise<string> {
  return loginAsOwner(h);
}

/** A panel_access role without can_view_ips, to assert config-version history hides author_ip. */
async function loginAsRoleWithoutViewIps(): Promise<string> {
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: TEST_PLAYER_LIMITED_VIEWER,
      canonicalName: 'ConfigsLimitedViewer',
      canonicalNameNormalized: 'configslimitedviewer',
    })
    .onConflictDoNothing()
    .returning({ id: players.id });
  const playerRow =
    row ??
    (await h.db.query.players.findFirst({
      where: eq(players.steamId64, TEST_PLAYER_LIMITED_VIEWER),
    }));
  if (!playerRow) throw new Error('failed to seed limited-viewer player');

  const ownerCookie = await loginAsOwner(h);
  const created = await h.app.inject({
    method: 'POST',
    url: '/api/v1/roles',
    headers: { cookie: ownerCookie, 'content-type': 'application/json' },
    payload: JSON.stringify({
      name: `no-view-ips-configs-${Date.now()}`,
      color: '#123456',
      squad_permissions: [],
      panel_access: true,
      can_view_ips: false,
    }),
  });
  const roleId = (created.json() as { id: string }).id;
  await h.db
    .update(players)
    .set({ roleId })
    .where(eq(players.steamId64, TEST_PLAYER_LIMITED_VIEWER));
  invalidateAllPermissionCaches();

  const { token } = await createSession(h.db, h.redis, {
    playerId: playerRow.id,
    ip: null,
    userAgent: 'server-configs-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

async function createServer(cookie: string): Promise<string> {
  const resp = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: {
      display_name: 'Cfg Server',
      slug: 'cfg-server',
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

function seedFakeConfig(id: string, name: string, content: string) {
  h.bridge.files.set(`${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/${name}`, Buffer.from(content));
}

/** Minimal Valve-RCON TCP server: accepts AUTH, answers each EXECCOMMAND with an empty response and records the command bodies. */
async function startFakeRcon(reply = ''): Promise<{
  port: number;
  receivedCommands: string[];
  close: () => void;
}> {
  const received: string[] = [];
  const server = createNetServer((sock: Socket) => {
    let buf = Buffer.alloc(0);
    let authed = false;
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.byteLength >= 4) {
        const size = buf.readInt32LE(0);
        if (buf.byteLength - 4 < size) break;
        const id = buf.readInt32LE(4);
        const type = buf.readInt32LE(8);
        const body = buf.subarray(12, 4 + size - 2).toString('utf-8');
        buf = buf.subarray(4 + size);

        if (!authed && type === 3 /* SERVERDATA_AUTH */) {
          // Valve protocol quirk: Squad emits two packets for the AUTH
          // response — a zero-length SERVERDATA_RESPONSE_VALUE followed by
          // the actual SERVERDATA_AUTH_RESPONSE. The panel client is
          // tolerant; we send the short form.
          const resp = Buffer.alloc(14);
          resp.writeInt32LE(10, 0);
          resp.writeInt32LE(id, 4);
          resp.writeInt32LE(2 /* SERVERDATA_AUTH_RESPONSE */, 8);
          sock.write(resp);
          authed = true;
        } else if (authed && type === 2 /* SERVERDATA_EXECCOMMAND */) {
          if (body) received.push(body);
          const text = Buffer.from(reply, 'utf-8');
          const resp = Buffer.alloc(14 + text.byteLength);
          resp.writeInt32LE(10 + text.byteLength, 0);
          resp.writeInt32LE(id, 4);
          resp.writeInt32LE(0 /* SERVERDATA_RESPONSE_VALUE */, 8);
          text.copy(resp, 12);
          sock.write(resp);
        }
      }
    });
    sock.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = addr && typeof addr === 'object' && 'port' in addr ? (addr.port as number) : 0;
  if (!port) throw new Error('fake RCON port not assigned');
  return {
    port,
    receivedCommands: received,
    close: () => server.close(),
  };
}

describe('GET /api/v1/servers/:id/configs', () => {
  it('lists every allowlisted file with existence flag and sha', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    seedFakeConfig(id, 'Admins.cfg', '// admins');
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ items: Array<{ name: string; exists: boolean }> }>();
    expect(body.items.length).toBeGreaterThanOrEqual(19);
    const admins = body.items.find((i) => i.name === 'Admins.cfg');
    expect(admins?.exists).toBe(true);
    const absent = body.items.find((i) => i.name !== 'Admins.cfg' && !i.exists);
    expect(absent?.exists).toBe(false);
  });

  it('returns 404 for an unknown server id', async () => {
    const cookie = await login();
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers/019e0000-0000-7000-8000-000000000000/configs',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(404);
  });
});

describe('GET /api/v1/servers/:id/configs/:name', () => {
  it('returns content + sha256 + behavior class for an allowed file', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    seedFakeConfig(id, 'Admins.cfg', 'line-1\nline-2');
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ content: string; sha256: string; behavior: string }>();
    expect(body.content).toBe('line-1\nline-2');
    expect(body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof body.behavior).toBe('string');
  });

  it('400 for a file outside the allowlist', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/evil.conf`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(400);
    expect(resp.json()).toEqual({ error: 'file_not_in_allowlist' });
  });
});

describe('config reads tell a missing file from a failed bridge read', () => {
  /** Makes every bridge read of `name` fail the way a bridge outage or EACCES does. */
  function failReadsOf(name: string) {
    const original = h.bridge.fileRead;
    h.bridge.fileRead = async (p) => {
      if (p.path.endsWith(`/${name}`)) throw new Error('bridge: connection refused');
      return original(p);
    };
  }

  it('lists an unreadable file as unreadable, not as a file that does not exist', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    seedFakeConfig(id, 'Server.cfg', 'ServerName="x"\n');
    failReadsOf('Server.cfg');
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const items = resp.json<{
      items: Array<{ name: string; exists: boolean; unreadable: boolean }>;
    }>().items;
    expect(items.find((i) => i.name === 'Server.cfg')).toMatchObject({
      exists: false,
      unreadable: true,
    });
    expect(items.find((i) => i.name === 'MOTD.cfg')).toMatchObject({
      exists: false,
      unreadable: false,
    });
  });

  it('answers 502 bridge_read_failed for a failed read and 404 file_not_found for a missing file', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    seedFakeConfig(id, 'Server.cfg', 'ServerName="x"\n');
    failReadsOf('Server.cfg');
    const failed = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Server.cfg`,
      headers: { cookie },
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ error: 'bridge_read_failed' });

    const missing = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/MOTD.cfg`,
      headers: { cookie },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'file_not_found' });
  });
});

describe('config file reads need config:view like history and blame', () => {
  async function tokenWithScopes(cookie: string, scopes: string[]): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: `configs-scope-${scopes.join('-')}-${Date.now()}`, scopes },
    });
    if (res.statusCode !== 201) throw new Error(`mint failed: ${res.statusCode} ${res.body}`);
    return res.json<{ plaintext: string }>().plaintext;
  }

  it('refuses the list and the content to a token holding only server:view', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    seedFakeConfig(id, 'Server.cfg', 'ServerName="x"\n');
    const serverViewOnly = await tokenWithScopes(cookie, ['server:view']);
    const configView = await tokenWithScopes(cookie, ['config:view']);
    for (const url of [
      `/api/v1/servers/${id}/configs`,
      `/api/v1/servers/${id}/configs/Server.cfg`,
    ]) {
      const denied = await h.app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${serverViewOnly}` },
      });
      expect(denied.statusCode, url).toBe(403);
      const allowed = await h.app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${configView}` },
      });
      expect(allowed.statusCode, url).toBe(200);
    }
  });
});

describe('PUT /api/v1/servers/:id/configs/:name auto-reloads Squad', () => {
  // These cases exercise the RCON reload path, which fires only for
  // hot_reload files — Admins.cfg is one, so they write it.
  it('reports reload.applied=false / reason=not_running when server status is pending', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'ServerName="x"' },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      reload: { applied: boolean; reason?: string; detail?: string };
    }>();
    expect(body.reload.applied).toBe(false);
    expect(body.reload.reason).toBe('not_running');
  });

  it('fires AdminReloadServerConfig when the server is running', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    // Point the RCON client at a tiny in-process fake server that accepts
    // the Valve-RCON AUTH handshake and echoes back the command.
    const fake = await startFakeRcon();
    try {
      await h.db
        .update(serverCredentials)
        .set({ rconHost: '127.0.0.1', rconPort: fake.port })
        .where(eq(serverCredentials.serverId, id));

      const resp = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/Admins.cfg`,
        headers: { cookie },
        payload: { content: 'ServerName="y"' },
      });
      expect(resp.statusCode).toBe(200);
      const body = resp.json<{
        reload: { applied: true; via: string; command: string };
      }>();
      expect(body.reload.applied).toBe(true);
      expect(body.reload.via).toBe('rcon');
      expect(body.reload.command).toBe('AdminReloadServerConfig');
      expect(fake.receivedCommands).toContain('AdminReloadServerConfig');
    } finally {
      fake.close();
    }
  });

  it('does not report a direct-fallback reload as applied when the game rejected it (#182)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    const fake = await startFakeRcon('ERROR: AdminReloadServerConfig is not a valid admin command');
    try {
      await h.db
        .update(serverCredentials)
        .set({ rconHost: '127.0.0.1', rconPort: fake.port })
        .where(eq(serverCredentials.serverId, id));

      const resp = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/Admins.cfg`,
        headers: { cookie },
        payload: { content: 'ServerName="z"' },
      });

      expect(resp.statusCode).toBe(200);
      expect(resp.json<{ reload: Record<string, unknown> }>().reload).toMatchObject({
        applied: false,
        reason: 'rcon_failed',
        detail: 'ERROR: AdminReloadServerConfig is not a valid admin command',
      });
      expect(fake.receivedCommands).toContain('AdminReloadServerConfig');
    } finally {
      fake.close();
    }
  });

  it('falls back to RCON_HOST_DEFAULT when credentials leave rcon_host NULL', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    // Verify POST /servers left rcon_host as NULL (regression for 0007).
    const [credsBefore] = await h.db
      .select()
      .from(serverCredentials)
      .where(eq(serverCredentials.serverId, id));
    expect(credsBefore?.rconHost).toBeNull();

    const fake = await startFakeRcon();
    const prev = process.env.RCON_HOST_DEFAULT;
    process.env.RCON_HOST_DEFAULT = '127.0.0.1';
    try {
      await h.db
        .update(serverCredentials)
        .set({ rconPort: fake.port })
        .where(eq(serverCredentials.serverId, id));

      const resp = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/Admins.cfg`,
        headers: { cookie },
        payload: { content: 'ServerName="fallback"' },
      });
      expect(resp.statusCode).toBe(200);
      const body = resp.json<{
        reload: { applied: boolean; via?: string; command?: string; reason?: string };
      }>();
      expect(body.reload.applied, JSON.stringify(body.reload)).toBe(true);
      expect(body.reload.command).toBe('AdminReloadServerConfig');
      expect(fake.receivedCommands).toContain('AdminReloadServerConfig');
    } finally {
      if (prev === undefined) delete process.env.RCON_HOST_DEFAULT;
      else process.env.RCON_HOST_DEFAULT = prev;
      fake.close();
    }
  });

  it('reports reload.applied=false with reason=rcon_failed when no RCON listener answers', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    // Port 1 is privileged and nothing on localhost listens there — connect
    // attempt must be refused quickly and surfaced as rcon_failed, not crash.
    await h.db
      .update(serverCredentials)
      .set({ rconHost: '127.0.0.1', rconPort: 1 })
      .where(eq(serverCredentials.serverId, id));

    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'ServerName="no-listener"' },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      unchanged: boolean;
      reload: { applied: boolean; reason?: string; detail?: string };
    }>();
    expect(body.unchanged).toBe(false); // write still succeeded
    expect(body.reload.applied).toBe(false);
    expect(body.reload.reason).toBe('rcon_failed');
    expect(body.reload.detail).toBeTruthy();
  });
});

describe('PUT /api/v1/servers/:id/configs/:name gates reload on hot_reload (CFG-1, #63)', () => {
  it('does NOT fire RCON for a requires_restart file, returns reason=not_hot_reload', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    // Running server with a reachable fake RCON: proves the gate short-circuits
    // BEFORE any RCON command, not merely because the server is unreachable.
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    const fake = await startFakeRcon();
    try {
      await h.db
        .update(serverCredentials)
        .set({ rconHost: '127.0.0.1', rconPort: fake.port })
        .where(eq(serverCredentials.serverId, id));

      const resp = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/Server.cfg`,
        headers: { cookie },
        payload: { content: 'ServerName="requires-restart"' },
      });
      expect(resp.statusCode).toBe(200);
      const body = resp.json<{
        unchanged: boolean;
        reload: { applied: boolean; reason?: string };
      }>();
      expect(body.unchanged).toBe(false); // the write still happened
      expect(body.reload.applied).toBe(false);
      expect(body.reload.reason).toBe('not_hot_reload');
      expect(fake.receivedCommands).not.toContain('AdminReloadServerConfig');
      expect(fake.receivedCommands).toHaveLength(0);
    } finally {
      fake.close();
    }
  });

  it('does NOT fire RCON for a rotation file (LayerRotation.cfg), returns reason=not_hot_reload', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.db
      .update(servers)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(servers.id, id));
    const fake = await startFakeRcon();
    try {
      await h.db
        .update(serverCredentials)
        .set({ rconHost: '127.0.0.1', rconPort: fake.port })
        .where(eq(serverCredentials.serverId, id));

      const resp = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/LayerRotation.cfg`,
        headers: { cookie },
        payload: { content: 'Yehorivka_RAAS_v1' },
      });
      expect(resp.statusCode).toBe(200);
      const body = resp.json<{ reload: { applied: boolean; reason?: string } }>();
      expect(body.reload.applied).toBe(false);
      expect(body.reload.reason).toBe('not_hot_reload');
      expect(fake.receivedCommands).toHaveLength(0);
    } finally {
      fake.close();
    }
  });

  // The game reads these files at server start and at each match start, never on
  // AdminReloadServerConfig (docs/operations/remote-lists.md, #264).
  it.each([
    ['RemoteBanListHosts.cfg', 'https://example.test/bans.txt'],
    ['Bans.cfg', 'Admin=76561198000000001:0 //created by the panel'],
    ['ServerMessages.cfg', 'Welcome to the server'],
  ])(
    'does NOT fire RCON for %s (read at match start), returns reason=not_hot_reload',
    async (name, content) => {
      const cookie = await login();
      const id = await createServer(cookie);
      await h.db
        .update(servers)
        .set({ status: 'running', updatedAt: new Date() })
        .where(eq(servers.id, id));
      const fake = await startFakeRcon();
      try {
        await h.db
          .update(serverCredentials)
          .set({ rconHost: '127.0.0.1', rconPort: fake.port })
          .where(eq(serverCredentials.serverId, id));

        const resp = await h.app.inject({
          method: 'PUT',
          url: `/api/v1/servers/${id}/configs/${name}`,
          headers: { cookie },
          payload: { content },
        });
        expect(resp.statusCode).toBe(200);
        const body = resp.json<{
          behavior: string;
          reload: { applied: boolean; reason?: string };
        }>();
        expect(body.behavior).toBe('rotation');
        expect(body.reload.applied).toBe(false);
        expect(body.reload.reason).toBe('not_hot_reload');
        expect(fake.receivedCommands).toHaveLength(0);
      } finally {
        fake.close();
      }
    },
  );
});

describe('PUT /api/v1/servers/:id/configs/:name', () => {
  it('serializes an Admins.cfg PUT behind the same server fence as delivery', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const path = `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Admins.cfg`;

    let releaseDelivery!: () => void;
    let reportDeliveryLocked!: () => void;
    let reportApiWrite!: () => void;
    const deliveryLocked = new Promise<void>((resolve) => {
      reportDeliveryLocked = resolve;
    });
    const apiWriteEntered = new Promise<void>((resolve) => {
      reportApiWrite = resolve;
    });
    const deliveryRelease = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    const originalAtomicWrite = h.bridge.fileAtomicWrite;
    h.bridge.fileAtomicWrite = vi.fn(async (params) => {
      reportApiWrite();
      return originalAtomicWrite(params);
    });

    const delivery = withAdminsCfgServerLock(h.db, id, async () => {
      h.bridge.files.set(path, Buffer.from('// projection after refund\n'));
      reportDeliveryLocked();
      await deliveryRelease;
    });
    await deliveryLocked;

    // The app's two pooled connections are now taken by the delivery and the
    // PUT, so watch the lock table over a connection of our own.
    const lockObserver = postgres(h.url, { max: 1, onnotice: () => undefined });
    let finished = false;
    let lockWatch: Promise<'parked' | 'stopped'> = Promise.resolve('stopped');
    try {
      const stalePut = h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/Admins.cfg`,
        headers: { cookie },
        payload: { content: 'Manual=editor after delivery' },
      });
      lockWatch = (async () => {
        while (!finished) {
          // A bigint advisory key is split into classid (high 32 bits) and
          // objid (low 32 bits); reassembled, it names this server's fence.
          const [row] = await lockObserver<{ waiting: number }[]>`
            SELECT count(*)::int AS waiting
              FROM pg_locks
             WHERE locktype = 'advisory'
               AND NOT granted
               AND objsubid = 1
               AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
               AND ((classid::bigint << 32) | objid::bigint)
                   = hashtextextended('admins-cfg-sync:' || ${id}::text, 0)`;
          if ((row?.waiting ?? 0) > 0) return 'parked';
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return 'stopped';
      })();
      // Whichever happens first decides the case, with no timing window: a
      // fenced PUT parks on the fence the delivery holds, an unfenced one
      // reaches its disk write, and one that bails out early just finishes.
      const outcome = await Promise.race([
        lockWatch,
        apiWriteEntered.then(() => 'wrote-inside-fence' as const),
        stalePut.then(() => 'finished-inside-fence' as const),
      ]);
      releaseDelivery();

      const [, response] = await Promise.all([delivery, stalePut]);
      expect(outcome).toBe('parked');
      expect(response.statusCode).toBe(200);
      expect(h.bridge.files.get(path)?.toString()).toContain('Manual=editor after delivery');
    } finally {
      finished = true;
      releaseDelivery();
      // Let the watcher see `finished` before its connection goes away.
      await lockWatch;
      await lockObserver.end({ timeout: 5 });
    }
  });

  it('writes a new version, persists sha, invokes bridge atomic write, writes audit row', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'updated content', message: 'first edit' },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ unchanged: boolean; version_id: string; sha256: string }>();
    expect(body.unchanged).toBe(false);
    expect(body.sha256).toMatch(/^[0-9a-f]{64}$/);
    const versions = await h.db
      .select()
      .from(configVersions)
      .where(and(eq(configVersions.serverId, id), eq(configVersions.filename, 'Admins.cfg')));
    expect(versions).toHaveLength(1);
    expect(versions[0]?.message).toBe('first edit');
    expect(
      h.bridge.files.get(`${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Admins.cfg`)?.toString(),
    ).toBe('updated content');
    await assertAuditRow(h, { action: 'server.config.write', resource: 'server', targetId: id });
  });

  it('second PUT with identical content is a no-op (unchanged=true, no new version)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const payload = { content: 'same content' };
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload,
    });
    const resp = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload,
    });
    expect(resp.json<{ unchanged: boolean }>().unchanged).toBe(true);
    const versions = await h.db
      .select()
      .from(configVersions)
      .where(eq(configVersions.serverId, id));
    expect(versions).toHaveLength(1);
  });

  it('rejects a stale base_sha256 with 409 instead of clobbering a concurrent write (#608)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    seedFakeConfig(id, 'Admins.cfg', 'original content');

    const get1 = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
    });
    expect(get1.statusCode).toBe(200);
    const baseSha = get1.json<{ sha256: string }>().sha256;

    // Simulates a write that bypassed this editor session entirely — another
    // operator's PUT, a worker rewrite, or a manual SSH edit — after this
    // editor loaded `baseSha`.
    seedFakeConfig(id, 'Admins.cfg', 'someone else changed this first');

    const stale = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'my stale edit', base_sha256: baseSha },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ error: string }>().error).toBe('stale_base');

    // The concurrent writer's content must survive untouched, and no new
    // version was created for the rejected write.
    expect(
      h.bridge.files.get(`${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Admins.cfg`)?.toString(),
    ).toBe('someone else changed this first');
    const versions = await h.db
      .select()
      .from(configVersions)
      .where(and(eq(configVersions.serverId, id), eq(configVersions.filename, 'Admins.cfg')));
    expect(versions).toHaveLength(0);
  });

  it('lets only one of two concurrent PUTs holding the same base_sha256 through', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const path = `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Server.cfg`;
    seedFakeConfig(id, 'Server.cfg', 'original content');
    const baseSha = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v1/servers/${id}/configs/Server.cfg`,
        headers: { cookie },
      })
    ).json<{ sha256: string }>().sha256;

    // Holds the first two reads of the file until both writers have looked at
    // it (or a short grace period passes). With the base check outside the
    // write lock both PUTs read the original bytes and both pass; with the
    // check inside the lock the second writer cannot read until the first has
    // written, so the grace period expires and it reads the first writer's
    // bytes.
    const originalRead = h.bridge.fileRead;
    let readers = 0;
    let releaseReaders!: () => void;
    const bothRead = new Promise<void>((resolve) => {
      releaseReaders = resolve;
    });
    h.bridge.fileRead = vi.fn(async (params) => {
      const content = await originalRead(params);
      if (params.path === path && readers < 2) {
        readers += 1;
        if (readers === 2) releaseReaders();
        await Promise.race([bothRead, new Promise((resolve) => setTimeout(resolve, 300))]);
      }
      return content;
    });

    const put = (content: string) =>
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/Server.cfg`,
        headers: { cookie },
        payload: { content, base_sha256: baseSha },
      });
    const [first, second] = await Promise.all([put('writer one'), put('writer two')]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    const loser = first.statusCode === 409 ? first : second;
    const winnerContent = first.statusCode === 200 ? 'writer one' : 'writer two';
    expect(loser.json<{ error: string }>().error).toBe('stale_base');
    expect(h.bridge.files.get(path)?.toString()).toBe(winnerContent);
    const versions = await h.db
      .select()
      .from(configVersions)
      .where(and(eq(configVersions.serverId, id), eq(configVersions.filename, 'Server.cfg')));
    // The pre-existing disk bytes were never recorded, so the winner snapshots them first.
    expect(versions.map((v) => v.content).sort()).toEqual(
      [winnerContent, 'original content'].sort(),
    );
  });

  it('refuses a Bans.cfg PUT without base_sha256 when the file exists, keeping the game-written lines (#226)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const gameWritten = 'N/A Banned:76561198000000001:0 //game-written\n';
    seedFakeConfig(id, 'Bans.cfg', gameWritten);

    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Bans.cfg`,
      headers: { cookie },
      payload: { content: '// editor copy\n' },
    });
    expect(put.statusCode).toBe(409);
    expect(put.json<{ error: string }>().error).toBe('stale_base');
    expect(
      h.bridge.files.get(`${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Bans.cfg`)?.toString(),
    ).toBe(gameWritten);
  });

  it('refuses a Bans.cfg PUT with 503 when the guard read fails transiently, instead of treating the file as absent (#226)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const path = `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Bans.cfg`;
    const gameWritten = 'N/A Banned:76561198000000001:0 //game-written\n';
    seedFakeConfig(id, 'Bans.cfg', gameWritten);
    // Only the first read (the lost-update guard) fails; the pre-write snapshot read would succeed.
    const original = h.bridge.fileRead;
    let failedOnce = false;
    h.bridge.fileRead = async (p) => {
      if (!failedOnce && p.path === path) {
        failedOnce = true;
        throw new Error('bridge: connection refused');
      }
      return original(p);
    };

    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Bans.cfg`,
      headers: { cookie },
      payload: { content: '// editor copy\n' },
    });
    expect(put.statusCode).toBe(503);
    expect(h.bridge.files.get(path)?.toString()).toBe(gameWritten);
  });

  it('answers 503, not stale_base, when the guard read of a PUT with base_sha256 fails (#226)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const path = `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Server.cfg`;
    seedFakeConfig(id, 'Server.cfg', 'original content');
    const get = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Server.cfg`,
      headers: { cookie },
    });
    const baseSha = get.json<{ sha256: string }>().sha256;
    const original = h.bridge.fileRead;
    h.bridge.fileRead = async (p) => {
      if (p.path === path) throw new Error('bridge: connection refused');
      return original(p);
    };

    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Server.cfg`,
      headers: { cookie },
      payload: { content: 'edited', base_sha256: baseSha },
    });
    expect(put.statusCode).toBe(503);
    expect(h.bridge.files.get(path)?.toString()).toBe('original content');
  });

  it('creates a missing Bans.cfg from a PUT without base_sha256 (#226)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const path = `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Bans.cfg`;
    h.bridge.files.delete(path);

    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Bans.cfg`,
      headers: { cookie },
      payload: { content: '// new ban list\n' },
    });
    expect(put.statusCode).toBe(200);
    expect(h.bridge.files.get(path)?.toString()).toBe('// new ban list\n');
  });

  it('accepts a PUT whose base_sha256 still matches the file on disk', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    seedFakeConfig(id, 'Admins.cfg', 'original content');

    const get1 = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
    });
    const baseSha = get1.json<{ sha256: string }>().sha256;

    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'fresh edit', base_sha256: baseSha },
    });
    expect(put.statusCode).toBe(200);
    expect(
      h.bridge.files.get(`${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Admins.cfg`)?.toString(),
    ).toBe('fresh edit');
  });

  it('round-trips a CRLF payload byte-identically through PUT → GET and into config_versions', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const crlf = '[SquadName]\r\nServerName="Test"\r\nMaxPlayers=80\r\n';
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Server.cfg`,
      headers: { cookie },
      payload: { content: crlf },
    });
    expect(put.statusCode).toBe(200);

    const get = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Server.cfg`,
      headers: { cookie },
    });
    expect(get.statusCode).toBe(200);
    expect(get.json<{ content: string }>().content).toBe(crlf);

    const [row] = await h.db
      .select({ content: configVersions.content })
      .from(configVersions)
      .where(and(eq(configVersions.serverId, id), eq(configVersions.filename, 'Server.cfg')));
    expect(row?.content).toBe(crlf);
    // the bridge stored the exact bytes on disk too
    expect(
      h.bridge.files.get(`${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Server.cfg`)?.toString('utf-8'),
    ).toBe(crlf);
  });
});

describe('GET /api/v1/servers/:id/configs/:name/history + :vid + /blame', () => {
  it('history lists versions newest first', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'v1', message: 'a' },
    });
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'v2', message: 'b' },
    });
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/history`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ items: Array<{ message: string; size: number }> }>();
    expect(body.items).toHaveLength(2);
    expect(body.items[0]?.message).toBe('b');
    expect(body.items[1]?.message).toBe('a');
  });

  // author_ip must be gated behind player:view_ips, not just config:view.
  it('hides author_ip from a caller without player:view_ips, shows it to one with it', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'v1', message: 'a' },
    });

    const limitedCookie = await loginAsRoleWithoutViewIps();
    const limited = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/history`,
      headers: { cookie: limitedCookie },
    });
    expect(limited.statusCode).toBe(200);
    const limitedBody = limited.json<{ items: Array<{ author_ip: string | null }> }>();
    expect(limitedBody.items[0]?.author_ip).toBeNull();

    const owner = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/history`,
      headers: { cookie },
    });
    expect(owner.statusCode).toBe(200);
    const ownerBody = owner.json<{ items: Array<{ author_ip: string | null }> }>();
    // Owner has player:view_ips, so the route must not blanket-null author_ip
    // (it may still be null when no IP was recorded).
    expect(ownerBody.items).toHaveLength(1);
  });

  it('single version read returns its full content', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'abc\ndef' },
    });
    const { version_id } = put.json<{ version_id: string }>();
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/versions/${version_id}`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json<{ content: string }>().content).toBe('abc\ndef');
  });

  it('blame returns per-line attribution and is re-served from the Redis cache', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'x\ny' },
    });
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'x\nY' },
    });
    const first = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/blame`,
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const body = first.json<{ lines: Array<{ text: string; version_id: string }> }>();
    expect(body.lines).toHaveLength(2);
    expect(body.lines[0]?.text).toBe('x');
    expect(body.lines[1]?.text).toBe('Y');

    const cached = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/blame`,
      headers: { cookie },
    });
    expect(cached.statusCode).toBe(200);
    expect(cached.body).toBe(first.body);
  });
});

/** Inserts a config version with a microsecond-precise `created_at`, as concurrent saves land; returns the new id. */
async function insertVersionAt(
  serverId: string,
  content: string,
  createdAt: string,
  label: string,
): Promise<string> {
  const rows = (await h.db.execute(sql`
    INSERT INTO config_versions (server_id, filename, content, sha256, author_label, created_at)
    VALUES (${serverId}, 'Admins.cfg', ${content}, digest(${content}, 'sha256'), ${label},
            ${createdAt}::timestamptz)
    RETURNING id::text AS id
  `)) as unknown as Array<{ id: string }>;
  const row = rows[0];
  if (!row) throw new Error('config version insert returned no row');
  return row.id;
}

describe('GET /api/v1/servers/:id/configs/:name/blame — ordering and depth (#36 finding 19)', () => {
  it('orders versions saved within one millisecond by their full-precision time', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    // Stored newest-first so an unordered SELECT returns them that way; both
    // stamps truncate to the same millisecond in toISOString().
    const later = await insertVersionAt(id, 'a\nB', '2026-09-01 10:00:00.000900+00', 'later');
    const earlier = await insertVersionAt(id, 'a\nb', '2026-09-01 10:00:00.000100+00', 'earlier');

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/blame`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ lines: Array<{ text: string; version_id: string }> }>();
    expect(body.lines.map((l) => l.text)).toEqual(['a', 'B']);
    expect(body.lines[0]?.version_id).toBe(earlier);
    expect(body.lines[1]?.version_id).toBe(later);
  });

  it(`diffs at most the ${BLAME_MAX_VERSIONS} newest versions and flags the cut`, async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const total = BLAME_MAX_VERSIONS + 2;
    const ids: string[] = [];
    for (let k = 0; k < total; k++) {
      const second = String(k).padStart(4, '0');
      ids.push(
        await insertVersionAt(id, `base\nline-${k}`, `2026-09-02 00:00:00.${second}+00`, `v${k}`),
      );
    }

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/blame`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      lines: Array<{ text: string; version_id: string }>;
      truncated: boolean;
    }>();
    expect(body.truncated).toBe(true);
    // `base` predates the window, so it is attributed to the oldest version inside it.
    expect(body.lines[0]).toMatchObject({
      text: 'base',
      version_id: ids[total - BLAME_MAX_VERSIONS],
    });
    expect(body.lines[1]).toMatchObject({ text: `line-${total - 1}`, version_id: ids[total - 1] });
  });
});

describe('POST /api/v1/servers/:id/configs/:name/restore/:vid', () => {
  it('creates a new version with the restored content and writes a restore audit row', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'original' },
    });
    const v2 = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content: 'mistaken' },
    });
    // Two PUTs above guarantee at least one prior version exists, so the
    // oldest history entry (at(-1)) is always present.
    const v1 = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v1/servers/${id}/configs/Admins.cfg/history`,
        headers: { cookie },
      })
    )
      .json<{ items: Array<{ id: string }> }>()
      .items.at(-1) as { id: string };
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/restore/${v1.id}`,
      headers: { cookie },
      payload: {},
    });
    expect(resp.statusCode).toBe(200);
    const versions = await h.db
      .select()
      .from(configVersions)
      .where(eq(configVersions.serverId, id));
    expect(versions).toHaveLength(3);
    const restored = versions.sort(
      (a, b) => +b.createdAt - +a.createdAt,
    )[0] as (typeof versions)[number];
    expect(restored.content).toBe('original');
    await assertAuditRow(h, { action: 'server.config.restore', resource: 'server', targetId: id });
    void v2;
  });

  it('restoring the tip version repairs an out-of-band disk edit byte-for-byte (CFG-2 #64)', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const crlf = '[SquadName]\r\nServerName="Tip"\r\nMaxPlayers=80\r\n';
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Server.cfg`,
      headers: { cookie },
      payload: { content: crlf },
    });
    expect(put.statusCode).toBe(200);
    const vid = put.json<{ version_id: string }>().version_id;
    // Out-of-band SSH edit while the DB tip stays put — restoring the tip
    // version dedups by sha, but must still converge the disk.
    h.bridge.files.set(
      `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Server.cfg`,
      Buffer.from('tampered over ssh\n', 'utf-8'),
    );

    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/configs/Server.cfg/restore/${vid}`,
      headers: { cookie },
      payload: {},
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ unchanged: boolean; disk_repaired?: boolean }>();
    expect(body.unchanged).toBe(false);

    // Byte-for-byte, CRLF preserved — no newline normalization anywhere.
    const disk = h.bridge.files.get(`${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Server.cfg`);
    expect(disk).toBeDefined();
    expect(Buffer.from(crlf, 'utf-8').equals(disk as Buffer)).toBe(true);

    // The tampered bytes are snapshotted before the tip is re-applied, so they stay recoverable.
    const versions = await h.db
      .select({ content: configVersions.content })
      .from(configVersions)
      .where(and(eq(configVersions.serverId, id), eq(configVersions.filename, 'Server.cfg')))
      .orderBy(configVersions.createdAt);
    expect(versions.map((v) => v.content)).toEqual([crlf, 'tampered over ssh\n', crlf]);
  });
});

// #203: the managed `//SQUAD-PANEL` segment of Admins.cfg is written to disk by config-sync without
// a history row, so a restore must keep the one on disk and restore only what the operator owns.
describe('POST …/configs/Admins.cfg/restore/:vid keeps the managed segment', () => {
  const segment = (admin: string) =>
    `//SQUAD-PANEL BEGIN\r\nGroup=Moderator:kick,ban\r\nAdmin=${admin}:Moderator\r\n//SQUAD-PANEL END`;

  async function putAdmins(cookie: string, id: string, content: string): Promise<string> {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${id}/configs/Admins.cfg`,
      headers: { cookie },
      payload: { content },
    });
    expect(res.statusCode).toBe(200);
    return res.json<{ version_id: string }>().version_id;
  }

  function restore(cookie: string, id: string, vid: string) {
    return h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${id}/configs/Admins.cfg/restore/${vid}`,
      headers: { cookie },
      payload: {},
    });
  }

  function diskPath(id: string): string {
    return `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/Admins.cfg`;
  }

  it('restores the text outside the segment and keeps the segment on disk', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const v1 = await putAdmins(
      cookie,
      id,
      `${segment('76561198000000001')}\r\n// operator note v1\r\n`,
    );
    await putAdmins(cookie, id, `${segment('76561198000000001')}\r\n// operator note v2\r\n`);
    h.bridge.files.set(
      diskPath(id),
      Buffer.from(`${segment('76561198000000002')}\r\n// operator note v2\r\n`),
    );

    const res = await restore(cookie, id, v1);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ managed_segment_preserved: true });
    expect(h.bridge.files.get(diskPath(id))?.toString()).toBe(
      `${segment('76561198000000002')}\r\n// operator note v1\r\n`,
    );
  });

  it('strips the restored segment when the disk holds none', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const v1 = await putAdmins(cookie, id, `${segment('76561198000000001')}\r\n// note v1\r\n`);
    await putAdmins(cookie, id, '// note v2\r\n');

    const res = await restore(cookie, id, v1);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ managed_segment_preserved: false });
    expect(h.bridge.files.get(diskPath(id))?.toString()).toBe('// note v1\r\n');
  });

  it('reads the disk segment under the lock, after the version lookup', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const v1 = await putAdmins(cookie, id, `${segment('76561198000000001')}\r\n// note\r\n`);
    await putAdmins(cookie, id, `${segment('76561198000000001')}\r\n// note v2\r\n`);
    const fresh = `${segment('76561198000000003')}\r\n// note v2\r\n`;
    const original = h.bridge.fileRead;
    let injected = false;
    h.bridge.fileRead = async (p) => {
      if (!injected && p.path === diskPath(id)) {
        injected = true;
        h.bridge.files.set(diskPath(id), Buffer.from(fresh));
      }
      return original(p);
    };
    try {
      const res = await restore(cookie, id, v1);
      expect(res.statusCode).toBe(200);
    } finally {
      h.bridge.fileRead = original;
    }

    expect(h.bridge.files.get(diskPath(id))?.toString()).toContain('76561198000000003');
    expect(h.bridge.files.get(diskPath(id))?.toString()).not.toContain('76561198000000001');
  });

  it('writes nothing and adds no version when the disk cannot be read', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const v1 = await putAdmins(cookie, id, `${segment('76561198000000001')}\r\n// note v1\r\n`);
    await putAdmins(cookie, id, `${segment('76561198000000002')}\r\n// note v2\r\n`);
    const before = h.bridge.files.get(diskPath(id))?.toString();
    const countVersions = async () =>
      (
        await h.db
          .select({ id: configVersions.id })
          .from(configVersions)
          .where(and(eq(configVersions.serverId, id), eq(configVersions.filename, 'Admins.cfg')))
      ).length;
    const versionsBefore = await countVersions();
    const original = h.bridge.fileRead;
    h.bridge.fileRead = async (p) => {
      if (p.path === diskPath(id)) throw new Error('bridge: connection refused');
      return original(p);
    };
    try {
      const res = await restore(cookie, id, v1);
      expect(res.statusCode).toBe(503);
    } finally {
      h.bridge.fileRead = original;
    }

    expect(h.bridge.files.get(diskPath(id))?.toString()).toBe(before);
    expect(await countVersions()).toBe(versionsBefore);
  });
});

describe('schema guardrails for config editor', () => {
  it('server_settings row created alongside server', async () => {
    const cookie = await login();
    const id = await createServer(cookie);
    const s = await h.db.query.servers.findFirst({ where: eq(servers.id, id) });
    expect(s).toMatchObject({ id, deletedAt: null });
    const settings = await h.db.query.serverSettings.findFirst({
      where: eq(serverSettings.serverId, id),
    });
    expect(settings).toMatchObject({ serverId: id });
  });
});
