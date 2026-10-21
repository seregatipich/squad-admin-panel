import { createHash } from 'node:crypto';
/**
 * Regression guard for PANEL_DEPOT_HOST_PATH: `seedConfigs` read the SteamCMD depot defaults through
 * `/var/lib/docker/volumes/squad-depot/_data/...`, which Docker does not populate for bind-mounted named
 * volumes, so the bridge returned ENOENT and every new server got 19 zero-byte cfg files. The API now
 * plumbs PANEL_DEPOT_HOST_PATH so the operator can point at the real bind-mount source.
 * This suite exercises the three shapes that matter:
 *   A) env unset → reads from the historical `/var/lib/docker/volumes/...`
 *      stub; proves we did not change the prod default.
 *   B) env set to a custom path (e.g. `${DATA_DIR}/depot`) → reads from
 *      that path; this is the regression guard for the original bug.
 *   C) one cfg file missing from depot → the existing "creating empty"
 *      fallback still fires and does not crash seedConfigs.
 */
import { BridgeError } from '@squad/bridge-client';
import { adminsCfgSyncOutbox, configVersions, serverSettings, servers } from '@squad/db/schema';
import { DEPOT_VOLUME_NAME } from '@squad/shared-config';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { relaunchSidecar } from '../src/lib/rnsquadjs.js';
import { INSTALL_HEARTBEAT_MS, markServerRunningAndEnqueue } from '../src/routes/server-install.js';
import {
  buildIntegrationApp,
  type FakeBridge,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './integration/harness.js';

// The relaunch helpers write real files under /run; stub them so install tests
// never touch the host's runtime dir. What env the sidecar is launched with is
// covered by test/lib/rnsquadjs.test.ts; here the install-specific behaviour matters:
// the sidecar is launched at all, and its failure never fails the install.
vi.mock('../src/lib/rnsquadjs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/rnsquadjs.js')>()),
  writeSidecarConfig: vi.fn().mockResolvedValue(undefined),
  relaunchSidecar: vi.fn().mockResolvedValue({ containerId: 'rnsquadjs-xyz', mode: 'shadow' }),
}));

const OWNER_STEAM_ID = 76561198000000999n;

const createBody = {
  display_name: 'Depot Seed Test',
  slug: 'depot-seed-test',
  description: 'depot seeding regression fixture',
  game_port: 7787,
  query_port: 27165,
  beacon_port: 15000,
  rcon_port: 21114,
  max_players: 80,
  tickrate: 50,
  multihome: '0.0.0.0',
  extra_args: '',
};

/** Depot templates the install rewrites with the server's own credentials and settings. */
const REWRITTEN_BY_INSTALL = new Set(['Rcon.cfg', 'Server.cfg']);

// Synthetic SteamCMD-shaped contents, sized roughly like the real depot
// templates so the test catches "wrote zero bytes" regressions.
const SYNTHETIC_CONTENTS: Record<string, string> = {
  'Admins.cfg': `// Squad admin groups + assignments\nGroup=SuperAdmin:changemap,kick,ban\n${'// placeholder\n'.repeat(40)}`,
  'Bans.cfg': '// Offline bans file\n',
  'CustomOptions.cfg': `// Custom server options\nCustomString1=""\n${'// filler\n'.repeat(25)}`,
  'ExcludedFactions.cfg': '// factions excluded from matchmaking\n',
  'ExcludedLayers.cfg': '// layers excluded from rotation\n',
  'ExcludedLevels.cfg': '// levels excluded\n',
  'LayerRotation.cfg': `// Layer rotation\n${'AAS:Narva_AAS_v1\n'.repeat(15)}`,
  'LayerVoting.cfg': '// Layer voting pool\n',
  'LayerVotingLowPlayers.cfg': '// Low-player layer voting pool\n',
  'LayerVotingNight.cfg': '// Night-time layer voting pool\n',
  'LevelRotation.cfg': '// Level rotation\n',
  'License.cfg': '// Server license key\n',
  'MOTD.cfg': '// Message of the day\nWelcome!\n',
  'Rcon.cfg': `Port=12345\nPassword=depot-template-placeholder\nIP=0.0.0.0\n// Rcon settings\n${'// filler\n'.repeat(10)}`,
  'RemoteAdminListHosts.cfg': '// Remote admin list HTTPS endpoints\n',
  'RemoteBanListHosts.cfg': '// Remote ban list HTTPS endpoints\n',
  'Server.cfg': `ServerName="Squad Dedicated Server"\nMaxPlayers=80\n${'// filler\n'.repeat(30)}`,
  'ServerMessages.cfg': '// In-game server messages\n',
  'VoteConfig.cfg': '// Voting configuration\n',
};

function seedDepotFiles(bridge: FakeBridge, depotRoot: string): void {
  bridge.files.set(
    `${depotRoot}/SquadGameServer.sh`,
    Buffer.from('#!/bin/sh\nexec ./SquadGameServer "$@"\n', 'utf-8'),
  );
  for (const [name, content] of Object.entries(SYNTHETIC_CONTENTS)) {
    bridge.files.set(`${depotRoot}/SquadGame/ServerConfig/${name}`, Buffer.from(content, 'utf-8'));
  }
}

async function loginAs(h: IntegrationHarness): Promise<string> {
  return loginAsOwner(h);
}

async function createServer(h: IntegrationHarness, cookie: string): Promise<string> {
  const resp = await h.app.inject({
    method: 'POST',
    url: '/api/v1/servers',
    headers: { cookie },
    payload: createBody,
  });
  if (resp.statusCode !== 201) throw new Error(`create failed: ${resp.body}`);
  return resp.json<{ id: string }>().id;
}

async function runInstallAndWaitForDone(
  h: IntegrationHarness,
  cookie: string,
  serverId: string,
): Promise<{ step: string; message: string }[]> {
  const post = await h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${serverId}/install`,
    headers: { cookie },
  });
  if (post.statusCode !== 200) throw new Error(`install post failed: ${post.body}`);

  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const lines = h.app.installProgress.snapshot(serverId);
    if (lines.some((l) => l.step === 'done' || l.step === 'error')) {
      const terminal = lines.find((l) => l.step === 'done' || l.step === 'error');
      // The `some(...)` check above used the identical predicate, so a match exists.
      if (!terminal) throw new Error('expected a terminal install progress line');
      if (terminal.step === 'error') {
        throw new Error(`install errored: ${terminal.message}`);
      }
      return lines;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(
    `install did not complete within 8s; last progress: ${JSON.stringify(
      h.app.installProgress.snapshot(serverId).slice(-5),
    )}`,
  );
}

describe('server install depot seeding', () => {
  let h: IntegrationHarness;
  let bridge: FakeBridge;

  beforeAll(async () => {
    bridge = makeFakeBridge();
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID }, bridge });
  });

  afterAll(async () => {
    await h.cleanup();
  });

  // Every case creates a server with the same slug and ports, which only one
  // active server may hold, and seeds its own depot layout into the fake host
  // filesystem; release both so the next case starts from an empty host.
  afterEach(async () => {
    vi.unstubAllEnvs();
    bridge.files.clear();
    await h.db
      .update(servers)
      .set({ status: 'stopped', deletedAt: new Date() })
      .where(isNull(servers.deletedAt));
  });

  describe('A) PANEL_DEPOT_HOST_PATH unset — legacy /var/lib/docker/volumes/... default', () => {
    const depotRoot = `/var/lib/docker/volumes/${DEPOT_VOLUME_NAME}/_data`;

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', '');
      seedDepotFiles(bridge, depotRoot);
    });

    it('seeds 19 non-empty cfg files + config_versions rows from the default depot root', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      await runInstallAndWaitForDone(h, cookie, serverId);

      const versions = await h.db
        .select()
        .from(configVersions)
        .where(eq(configVersions.serverId, serverId));
      expect(versions).toHaveLength(19);
      for (const v of versions) {
        expect(v.content.length).toBeGreaterThan(0);
      }

      const destDir = `/var/lib/squad-panel/configs/${serverId}/ServerConfig`;
      for (const name of Object.keys(SYNTHETIC_CONTENTS)) {
        const buf = bridge.files.get(`${destDir}/${name}`);
        expect(buf?.length, `${name} should be written`).toBeGreaterThan(0);
        if (!REWRITTEN_BY_INSTALL.has(name)) {
          expect(buf?.toString('utf-8'), `${name} should be copied unchanged`).toBe(
            SYNTHETIC_CONTENTS[name],
          );
        }
      }

      const [row] = await h.db.select().from(servers).where(eq(servers.id, serverId));
      expect(row?.status).toBe('running');
    });

    // the install's first container_run honours the stored limits too.
    it('starts the container with the stored resource limits, and without any when unset', async () => {
      const cookie = await loginAs(h);
      const containerRun = vi.spyOn(bridge, 'containerRun');
      const unlimitedId = await createServer(h, cookie);
      await runInstallAndWaitForDone(h, cookie, unlimitedId);
      expect(containerRun.mock.calls[0]?.[0]).not.toHaveProperty('pids_limit');
      expect(containerRun.mock.calls[0]?.[0]).not.toHaveProperty('memory_mb');

      await h.db
        .update(servers)
        .set({ status: 'stopped', deletedAt: new Date() })
        .where(isNull(servers.deletedAt));
      const limitedId = await createServer(h, cookie);
      await h.db
        .update(serverSettings)
        .set({ memoryMaxMb: 8192, memoryHighMb: 6144, pidsLimit: 2048 })
        .where(eq(serverSettings.serverId, limitedId));
      await runInstallAndWaitForDone(h, cookie, limitedId);

      expect(containerRun.mock.calls[1]?.[0]).toMatchObject({
        server_id: limitedId,
        memory_mb: 8192,
        memory_reservation_mb: 6144,
        pids_limit: 2048,
      });
      containerRun.mockRestore();
    });
  });

  describe('B)PANEL_DEPOT_HOST_PATH=/opt/panel-data/depot — bind-mounted depot regression guard', () => {
    const depotRoot = '/opt/panel-data/depot';

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', depotRoot);
      seedDepotFiles(bridge, depotRoot);
    });

    it('reads depot defaults from the env-override path (not the legacy stub)', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      await runInstallAndWaitForDone(h, cookie, serverId);

      const versions = await h.db
        .select()
        .from(configVersions)
        .where(eq(configVersions.serverId, serverId));
      expect(versions).toHaveLength(19);

      const destDir = `/var/lib/squad-panel/configs/${serverId}/ServerConfig`;
      for (const name of Object.keys(SYNTHETIC_CONTENTS)) {
        const buf = bridge.files.get(`${destDir}/${name}`);
        expect(buf?.length, `${name} should be written under ${destDir}`).toBeGreaterThan(0);
        if (!REWRITTEN_BY_INSTALL.has(name)) {
          expect(buf?.toString('utf-8'), `${name} should be copied unchanged`).toBe(
            SYNTHETIC_CONTENTS[name],
          );
        }
      }

      // Rcon.cfg is a SYNTHETIC_CONTENTS key, so the loop above already
      // asserted it was written; the non-null cast is safe here.
      const rcon = (bridge.files.get(`${destDir}/Rcon.cfg`) as Buffer).toString('utf-8');
      expect(rcon).toMatch(/Password=.+/);
      expect(rcon).toMatch(new RegExp(`Port=${createBody.rcon_port}`));
      expect(rcon).not.toMatch(/depot-template-placeholder/);

      // Server.cfg is likewise a SYNTHETIC_CONTENTS key already asserted above.
      const serverCfg = (bridge.files.get(`${destDir}/Server.cfg`) as Buffer).toString('utf-8');
      expect(serverCfg).toMatch(new RegExp(`ServerName="${createBody.display_name}"`));

      const rconVersion = versions.find((v) => v.filename === 'Rcon.cfg');
      expect(rconVersion?.content).toMatch(new RegExp(`Port=${createBody.rcon_port}`));
      // the history row keeps the RCON password masked while its sha
      // still describes the bytes written to disk.
      const diskPassword = /^Password=(.+)$/m.exec(rcon)?.[1] ?? '';
      expect(diskPassword).not.toBe('********');
      expect(rconVersion?.content).toMatch(/^Password=\*{8}$/m);
      expect(rconVersion?.content).not.toContain(diskPassword);
      expect(Buffer.from(rconVersion?.sha256 as Buffer).toString('hex')).toBe(
        createHash('sha256').update(rcon).digest('hex'),
      );

      const legacyStubDir = `/var/lib/docker/volumes/${DEPOT_VOLUME_NAME}/_data/SquadGame/ServerConfig`;
      expect(bridge.files.get(`${legacyStubDir}/Admins.cfg`)).toBeUndefined();
    });
  });

  describe('C) one depot file missing — "creating empty" fallback still fires', () => {
    const depotRoot = '/opt/panel-data/depot';

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', depotRoot);
      seedDepotFiles(bridge, depotRoot);
      bridge.files.delete(`${depotRoot}/SquadGame/ServerConfig/Admins.cfg`);
    });

    it('writes 0-byte Admins.cfg, logs the fallback, still seeds the other 18', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      const lines = await runInstallAndWaitForDone(h, cookie, serverId);

      const fallbackLine = lines.find(
        (l) => l.step === 'configs' && /Admins\.cfg not in depot/.test(l.message),
      );
      expect(fallbackLine?.message, 'expected a creating-empty log line for Admins.cfg').toMatch(
        /Admins\.cfg not in depot/,
      );

      const destDir = `/var/lib/squad-panel/configs/${serverId}/ServerConfig`;
      const admins = bridge.files.get(`${destDir}/Admins.cfg`);
      expect(admins).toEqual(Buffer.alloc(0));

      const versions = await h.db
        .select()
        .from(configVersions)
        .where(eq(configVersions.serverId, serverId));
      expect(versions).toHaveLength(19);
      const adminsRow = versions.find((v) => v.filename === 'Admins.cfg');
      expect(adminsRow?.content).toBe('');
    });
  });

  describe('D) rnsquadjs sidecar launch', () => {
    const depotRoot = '/opt/panel-data/depot';

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', depotRoot);
      seedDepotFiles(bridge, depotRoot);
    });

    it('launches the sidecar through a bridge that enforces the Go write allowlist (#1352)', async () => {
      vi.mocked(relaunchSidecar).mockClear();
      // Mirror apps/bridge validateWritablePath: file_atomic_write accepts only configs/{uuid}/ServerConfig/*.cfg
      // and the first-owner sentinel; a permissive fake would hide an install writing a path the real bridge refuses.
      const permissive = bridge.fileAtomicWrite;
      bridge.fileAtomicWrite = async (params) => {
        if (
          !/^\/var\/lib\/squad-panel\/configs\/[0-9a-f-]{36}\/ServerConfig\/[A-Za-z]+\.cfg$/.test(
            params.path,
          )
        ) {
          throw new Error(`forbidden: path "${params.path}" not in writable allowlist`);
        }
        return permissive(params);
      };
      try {
        const cookie = await loginAs(h);
        const serverId = await createServer(h, cookie);
        const lines = await runInstallAndWaitForDone(h, cookie, serverId);

        // A fresh id is in neither the engine set nor the cutover set, so install
        // takes the RNSquadJS path in shadow mode.
        expect(relaunchSidecar).toHaveBeenCalledTimes(1);
        expect(relaunchSidecar).toHaveBeenCalledWith(expect.anything(), serverId);
        expect(lines.some((l) => l.message.includes('sidecar launch failed'))).toBe(false);
      } finally {
        bridge.fileAtomicWrite = permissive;
      }
    });

    it('completes the install even when the sidecar launch rejects (non-fatal)', async () => {
      vi.mocked(relaunchSidecar).mockRejectedValueOnce(new Error('rnsquadjs image missing'));

      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      // runInstallAndWaitForDone throws on a terminal 'error' step; the sidecar
      // failure must not produce one — the install still reaches 'done'.
      await runInstallAndWaitForDone(h, cookie, serverId);

      const [row] = await h.db.select().from(servers).where(eq(servers.id, serverId));
      expect(row?.status).toBe('running');
    });
  });

  describe('E) running transition and initial Admins.cfg outbox', () => {
    const depotRoot = '/opt/panel-data/depot';

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', depotRoot);
      seedDepotFiles(bridge, depotRoot);
    });

    it('commits running and exactly one outbox row together', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);

      await markServerRunningAndEnqueue(h.db, serverId, 'container-atomic', {
        reason: 'server.install.completed',
        actor_player_id: null,
        enqueued_at: new Date().toISOString(),
      });

      const [server] = await h.db.select().from(servers).where(eq(servers.id, serverId));
      const tasks = await h.db
        .select()
        .from(adminsCfgSyncOutbox)
        .where(eq(adminsCfgSyncOutbox.serverId, serverId));
      expect(server).toMatchObject({ status: 'running', containerId: 'container-atomic' });
      expect(tasks).toHaveLength(1);
    });

    it('rolls back running when the outbox payload cannot be inserted', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      await h.db.update(servers).set({ status: 'installing' }).where(eq(servers.id, serverId));

      await expect(
        markServerRunningAndEnqueue(h.db, serverId, 'container-must-rollback', {
          reason: 'server.install.completed',
          // A bigint cannot be encoded as JSONB. This forces the outbox insert
          // to fail after the UPDATE has executed inside the real PG transaction.
          actor_player_id: 1n as never,
          enqueued_at: new Date().toISOString(),
        }),
      ).rejects.toThrow();

      const [server] = await h.db.select().from(servers).where(eq(servers.id, serverId));
      const tasks = await h.db
        .select()
        .from(adminsCfgSyncOutbox)
        .where(eq(adminsCfgSyncOutbox.serverId, serverId));
      expect(server).toMatchObject({ status: 'installing', containerId: null });
      expect(tasks).toHaveLength(0);
    });
  });

  describe('F) install is a single atomic claim on a pending or failed server (#290, #292)', () => {
    const depotRoot = '/opt/panel-data/depot';

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', depotRoot);
      seedDepotFiles(bridge, depotRoot);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function postInstall(cookie: string, serverId: string) {
      return h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${serverId}/install`,
        headers: { cookie },
      });
    }

    it('refuses to re-install over an installed server and leaves its configs alone', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, serverId));
      const write = vi.spyOn(bridge, 'fileAtomicWrite');

      const res = await postInstall(cookie, serverId);

      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: 'server_not_installable', status: 'running' });
      // The route replies 409 before it claims the server, so no background
      // install exists that could still write a config.
      expect(write).not.toHaveBeenCalled();
      const [row] = await h.db.select().from(servers).where(eq(servers.id, serverId));
      expect(row?.status).toBe('running');
      write.mockRestore();
    });

    it('lets exactly one of two concurrent POSTs start the install', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      const containerRun = vi.spyOn(bridge, 'containerRun');

      const [a, b] = await Promise.all([
        postInstall(cookie, serverId),
        postInstall(cookie, serverId),
      ]);

      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      expect([a, b].find((r) => r.statusCode === 409)?.json()).toMatchObject({
        error: 'install_in_progress',
      });
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const lines = h.app.installProgress.snapshot(serverId);
        if (lines.some((l) => l.step === 'done' || l.step === 'error')) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(containerRun).toHaveBeenCalledTimes(1);
      const initial = await h.db
        .select({ id: configVersions.id })
        .from(configVersions)
        .where(eq(configVersions.serverId, serverId));
      expect(initial).toHaveLength(19);
      containerRun.mockRestore();
    });

    it('a retry after a failed install starts from a clean progress buffer', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      h.app.installProgress.publish(serverId, {
        ts: new Date().toISOString(),
        step: 'error',
        message: 'previous attempt failed',
      });
      await h.db.update(servers).set({ status: 'failed' }).where(eq(servers.id, serverId));

      const res = await postInstall(cookie, serverId);

      expect(res.statusCode, res.body).toBe(200);
      expect(
        h.app.installProgress
          .snapshot(serverId)
          .some((l) => l.message === 'previous attempt failed'),
      ).toBe(false);
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const lines = h.app.installProgress.snapshot(serverId);
        if (lines.some((l) => l.step === 'done' || l.step === 'error')) break;
        await new Promise((r) => setTimeout(r, 25));
      }
    });

    it('keeps updated_at fresh while a long depot update runs, so the watchdog spares it', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      // An unpopulated depot forces the depot_update step, which hangs here.
      bridge.files.delete(`${depotRoot}/SquadGameServer.sh`);
      let releaseDepot: () => void = () => undefined;
      const depotDone = new Promise<void>((resolve) => {
        releaseDepot = resolve;
      });
      let depotEntered: () => void = () => undefined;
      const depotStarted = new Promise<void>((resolve) => {
        depotEntered = resolve;
      });
      const depotUpdate = bridge.depotUpdate;
      bridge.depotUpdate = async () => {
        depotEntered();
        await depotDone;
        return { exit_code: 0 };
      };
      try {
        const cookie = await loginAs(h);
        const serverId = await createServer(h, cookie);
        const res = await postInstall(cookie, serverId);
        expect(res.statusCode, res.body).toBe(200);
        await depotStarted;

        const stale = new Date(Date.now() - 60 * 60_000);
        await h.db.update(servers).set({ updatedAt: stale }).where(eq(servers.id, serverId));
        vi.advanceTimersByTime(INSTALL_HEARTBEAT_MS);

        let fresh = false;
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline && !fresh) {
          const [row] = await h.db.select().from(servers).where(eq(servers.id, serverId));
          fresh =
            (row?.updatedAt?.getTime() ?? 0) > stale.getTime() && row?.status === 'installing';
          if (!fresh) await new Promise((r) => setTimeout(r, 25));
        }
        expect(fresh).toBe(true);
      } finally {
        releaseDepot();
        bridge.depotUpdate = depotUpdate;
      }
    });
  });

  describe('G) re-installing a failed server keeps unrecorded disk bytes (#200, D2)', () => {
    const depotRoot = '/opt/panel-data/depot';
    const gameBans = '// Offline bans file\n76561198000000001:0 //banned by the game\n';

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', depotRoot);
      seedDepotFiles(bridge, depotRoot);
    });

    /** A crash-looped server: `failed`, with a `Bans.cfg` the game appended to and the panel never recorded. */
    async function createFailedServerWithGameBans(cookie: string) {
      const serverId = await createServer(h, cookie);
      await h.db.update(servers).set({ status: 'failed' }).where(eq(servers.id, serverId));
      const bansPath = `/var/lib/squad-panel/configs/${serverId}/ServerConfig/Bans.cfg`;
      bridge.files.set(bansPath, Buffer.from(gameBans, 'utf-8'));
      return { serverId, bansPath };
    }

    function bansVersions(serverId: string) {
      return h.db
        .select()
        .from(configVersions)
        .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, 'Bans.cfg')))
        .orderBy(asc(configVersions.createdAt));
    }

    it('snapshots the game-written Bans.cfg as a system version before the depot default replaces it', async () => {
      const cookie = await loginAs(h);
      const { serverId, bansPath } = await createFailedServerWithGameBans(cookie);

      await runInstallAndWaitForDone(h, cookie, serverId);

      const versions = await bansVersions(serverId);
      expect(versions.map((v) => v.content)).toEqual([gameBans, SYNTHETIC_CONTENTS['Bans.cfg']]);
      expect(versions[0]).toMatchObject({
        authorLabel: 'system',
        message: 'snapshot of out-of-band disk content before overwrite',
        parentVersionId: null,
      });
      expect(Buffer.from(versions[0]?.sha256 as Buffer).toString('hex')).toBe(
        createHash('sha256').update(gameBans).digest('hex'),
      );
      expect(versions[1]?.parentVersionId).toBe(versions[0]?.id);
      expect(bridge.files.get(bansPath)?.toString('utf-8')).toBe(SYNTHETIC_CONTENTS['Bans.cfg']);
    });

    it('records no snapshot when the disk bytes are already a version', async () => {
      const cookie = await loginAs(h);
      const { serverId } = await createFailedServerWithGameBans(cookie);
      await h.db.insert(configVersions).values({
        serverId,
        filename: 'Bans.cfg',
        content: gameBans,
        sha256: createHash('sha256').update(gameBans).digest(),
        authorLabel: 'system',
        message: 'recorded earlier',
      });

      await runInstallAndWaitForDone(h, cookie, serverId);

      const versions = await bansVersions(serverId);
      expect(versions.map((v) => v.message)).toEqual([
        'recorded earlier',
        'initial install — SteamCMD depot default',
      ]);
    });

    it('aborts the install and leaves the file alone when the disk read fails for another reason than not-found', async () => {
      const cookie = await loginAs(h);
      const { serverId, bansPath } = await createFailedServerWithGameBans(cookie);
      const originalRead = bridge.fileRead;
      bridge.fileRead = async (params) => {
        if (params.path === bansPath) throw new BridgeError('timeout', 'bridge timeout');
        return originalRead(params);
      };
      try {
        const res = await h.app.inject({
          method: 'POST',
          url: `/api/v1/servers/${serverId}/install`,
          headers: { cookie },
        });
        expect(res.statusCode, res.body).toBe(200);
        const deadline = Date.now() + 8_000;
        let terminal: { step: string; message: string } | undefined;
        while (!terminal && Date.now() < deadline) {
          terminal = h.app.installProgress
            .snapshot(serverId)
            .find((l) => l.step === 'done' || l.step === 'error');
          if (!terminal) await new Promise((r) => setTimeout(r, 25));
        }

        expect(terminal).toMatchObject({ step: 'error', message: 'config_disk_unreadable' });
        expect(bridge.files.get(bansPath)?.toString('utf-8')).toBe(gameBans);
        expect(await bansVersions(serverId)).toEqual([]);
        const [row] = await h.db.select().from(servers).where(eq(servers.id, serverId));
        expect(row?.status).toBe('failed');
      } finally {
        bridge.fileRead = originalRead;
      }
    });
  });

  describe('H) Rcon.cfg is seeded owner/group-only (#236)', () => {
    const depotRoot = '/opt/panel-data/depot';

    beforeEach(() => {
      vi.stubEnv('PANEL_DEPOT_HOST_PATH', depotRoot);
      seedDepotFiles(bridge, depotRoot);
    });

    it('writes Rcon.cfg with mode 0640 and every other seeded file with the bridge default', async () => {
      const cookie = await loginAs(h);
      const serverId = await createServer(h, cookie);
      const originalWrite = bridge.fileAtomicWrite;
      const writes = vi.fn(originalWrite);
      bridge.fileAtomicWrite = writes;
      try {
        await runInstallAndWaitForDone(h, cookie, serverId);
      } finally {
        bridge.fileAtomicWrite = originalWrite;
      }

      const destDir = `/var/lib/squad-panel/configs/${serverId}/ServerConfig`;
      const seeded = writes.mock.calls
        .map(([params]) => params)
        .filter((params) => params.path.startsWith(`${destDir}/`));
      expect(seeded).toHaveLength(Object.keys(SYNTHETIC_CONTENTS).length);
      expect(seeded.find((params) => params.path === `${destDir}/Rcon.cfg`)?.mode).toBe(0o640);
      expect(
        seeded.filter(
          (params) => params.path !== `${destDir}/Rcon.cfg` && params.mode !== undefined,
        ),
      ).toEqual([]);
    });
  });
});
