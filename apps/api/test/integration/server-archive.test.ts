import { BridgeError } from '@squad/bridge-client';
import { configVersions, serverCredentials, serverSettings, servers } from '@squad/db/schema';
import { ALLOWED_CONFIG_FILES } from '@squad/shared-config';
import { and, eq, isNull, like } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { softDeleteServer } from '../../src/lib/server-delete.js';
import { restoreConfigsFromArchive } from '../../src/lib/server-restore.js';
import { raceAgainstOpenTransaction } from '../helpers/row-lock.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type FakeBridge,
  type IntegrationHarness,
  loginAsOwner,
} from './harness.js';

const OWNER_STEAM_ID = testSteamId(910);

interface SeededServer {
  id: string;
  slug: string;
}

async function seedServer(h: IntegrationHarness, opts: { slug: string }): Promise<SeededServer> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Test ${opts.slug}`,
    slug: opts.slug,
    description: `desc-${opts.slug}`,
    status: 'running',
    tags: ['ru', 'pvp'],
  });
  await h.db.insert(serverSettings).values({
    serverId: id,
    installPath: `/var/lib/squad-panel/configs/${id}`,
    gamePort: 7787,
    queryPort: 27165,
    beaconPort: 15000,
    rconPort: 21114,
  });
  await h.db.insert(serverCredentials).values({
    serverId: id,
    rconPort: 21114,
    rconPasswordEncrypted: Buffer.alloc(64, 0x01),
  });
  return { id, slug: opts.slug };
}

async function seedAndSoftDelete(
  h: IntegrationHarness,
  slug: string,
  contentByFile?: Map<string, string>,
): Promise<SeededServer> {
  const seeded = await seedServer(h, { slug });
  for (const file of ALLOWED_CONFIG_FILES) {
    const body = contentByFile?.get(file) ?? `# ${file}\nkey=${file}\n`;
    h.bridge.files.set(
      `/var/lib/squad-panel/configs/${seeded.id}/ServerConfig/${file}`,
      Buffer.from(body, 'utf-8'),
    );
  }
  if (!h.seed.ownerPlayerId) {
    throw new Error('seed owner missing; pass seedOwner to buildIntegrationApp');
  }
  await softDeleteServer(
    {
      db: h.db,
      bridge: h.bridge as unknown as FakeBridge,
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      actorPlayerId: h.seed.ownerPlayerId,
      actorIp: '127.0.0.1',
      actorLabel: `player:${h.seed.ownerPlayerId}`,
    },
    seeded.id,
  );
  return seeded;
}

let h: IntegrationHarness;
let originalFileAtomicWrite: FakeBridge['fileAtomicWrite'];
let originalFileRead: FakeBridge['fileRead'];

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
  originalFileAtomicWrite = h.bridge.fileAtomicWrite;
  originalFileRead = h.bridge.fileRead;
});

afterAll(async () => {
  await h.cleanup();
});

// The archive list asserts the exact set of archived servers and restores copy
// the archived ports, so every case starts without servers (children cascade)
// and with the unpatched bridge.
afterEach(async () => {
  h.bridge.fileAtomicWrite = originalFileAtomicWrite;
  h.bridge.fileRead = originalFileRead;
  await h.db.delete(servers);
});

describe('GET /api/v1/servers/archive', () => {
  it('lists soft-deleted servers only, ordered by deleted_at desc', async () => {
    const a = await seedAndSoftDelete(h, 'archived-a');
    // Stagger deleted_at so ordering is deterministic.
    await h.db
      .update(servers)
      .set({ status: 'stopped', deletedAt: new Date(Date.now() - 60_000) })
      .where(eq(servers.id, a.id));
    const b = await seedAndSoftDelete(h, 'archived-b');
    await seedServer(h, { slug: 'still-active' });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers/archive',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: Array<{
        id: string;
        slug: string;
        deleted_at: string | null;
        deleted_by_player_id: string | null;
        deleted_by_steam_id64: string | null;
      }>;
      total: number;
    };
    expect(body.total).toBe(2);
    expect(body.items.map((i) => i.slug)).toEqual(['archived-b', 'archived-a']);
    expect(body.items[0]?.id).toBe(b.id);
  });

  // The list must return `deleted_by_steam_id64`, which the web archive pages read, not only the internal
  // `deleted_by_player_id` UUID.
  it("includes the deleting admin's steam_id64, joined from deleted_by_player_id", async () => {
    const a = await seedAndSoftDelete(h, 'archived-steamid');
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers/archive',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: Array<{
        id: string;
        deleted_by_player_id: string | null;
        deleted_by_steam_id64: string | null;
      }>;
    };
    const row = body.items.find((i) => i.id === a.id);
    expect(row?.deleted_by_player_id).toBe(h.seed.ownerPlayerId);
    expect(row?.deleted_by_steam_id64).toBe(OWNER_STEAM_ID.toString());
  });
});

describe('GET /api/v1/servers/archive/:id', () => {
  it('returns 404 when the server is not soft-deleted', async () => {
    const live = await seedServer(h, { slug: 'live-only' });
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/archive/${live.id}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it('includes backup file list with sha256 hex', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-detail');
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/archive/${archived.id}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      server: {
        id: string;
        slug: string;
        deleted_at: string | null;
        deleted_by_player_id: string | null;
        deleted_by_steam_id64: string | null;
      };
      backups: Array<{ filename: string; sha256_hex: string }>;
    };
    expect(body.server.id).toBe(archived.id);
    // The detail endpoint must expose deleted_by_steam_id64 too.
    expect(body.server.deleted_by_player_id).toBe(h.seed.ownerPlayerId);
    expect(body.server.deleted_by_steam_id64).toBe(OWNER_STEAM_ID.toString());
    const filenames = body.backups.map((b) => b.filename);
    expect(filenames).toContain('Admins.cfg');
    expect(filenames).toContain('Server.cfg');
    expect(filenames).toContain('Rcon.cfg');
    for (const b of body.backups) {
      expect(b.sha256_hex).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('GET /api/v1/servers/archive/:id/configs/:filename', () => {
  it('returns content + sha256_hex of the latest backup row', async () => {
    const customs = new Map<string, string>([['Admins.cfg', 'Admin=12345:Member\n']]);
    const archived = await seedAndSoftDelete(h, 'archived-readcfg', customs);
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/archive/${archived.id}/configs/Admins.cfg`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      filename: string;
      content: string;
      sha256_hex: string;
    };
    expect(body.filename).toBe('Admins.cfg');
    expect(body.content).toBe('Admin=12345:Member\n');
    expect(body.sha256_hex).toMatch(/^[0-9a-f]{64}$/);
  });

  it('returns 404 for a filename without a backup in the archive', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-readcfg-404');
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/archive/${archived.id}/configs/NotBackedUp.cfg`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('POST /api/v1/servers/archive/:id/restore', () => {
  it('rejects with 409 when slug is already in use by an active server', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-conflict');
    await seedServer(h, { slug: 'taken-slug' });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/archive/${archived.id}/restore`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { slug: 'taken-slug' },
    });
    expect(res.statusCode).toBe(409);
    const body = res.json() as { error: string };
    expect(body.error).toBe('slug_in_use');
  });

  it('rejects with 409 port_conflict when an active server now holds the archived ports (#269)', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-ports');
    // seedServer reuses the archived server's game/query/beacon/rcon ports.
    await seedServer(h, { slug: 'port-squatter' });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/archive/${archived.id}/restore`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { slug: 'restored-ports' },
    });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: string }).error).toBe('port_conflict');
    const created = await h.db.query.servers.findFirst({
      where: and(eq(servers.slug, 'restored-ports'), isNull(servers.deletedAt)),
    });
    expect(created).toBeUndefined();
  });

  it('restores next to an active server when the request picks free ports (#269)', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-free-ports');
    await seedServer(h, { slug: 'port-holder' });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/archive/${archived.id}/restore`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: {
        slug: 'restored-free-ports',
        game_port: 7797,
        query_port: 27175,
        beacon_port: 15010,
        rcon_port: 21124,
      },
    });
    expect(res.statusCode).toBe(201);
  });

  it('answers 409 slug_in_use when a concurrent create takes the slug mid-restore (#270)', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-race');
    const cookie = await loginAsOwner(h);
    const res = await raceAgainstOpenTransaction(
      h.url,
      async (tx) => {
        await tx
          .insert(servers)
          .values({ id: uuidv7(), displayName: 'Concurrent', slug: 'raced-slug' });
      },
      () =>
        h.app.inject({
          method: 'POST',
          url: `/api/v1/servers/archive/${archived.id}/restore`,
          headers: { cookie },
          payload: { slug: 'raced-slug' },
        }),
    );
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: string }).error).toBe('slug_in_use');
  });

  it('creates a new pending server and returns next_steps', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-restore');
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/archive/${archived.id}/restore`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { slug: 'fresh-slug' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      id: string;
      archive_id: string;
      slug: string;
      display_name: string;
      status: string;
      next_steps: string[];
    };
    expect(body.archive_id).toBe(archived.id);
    expect(body.slug).toBe('fresh-slug');
    expect(body.status).toBe('pending');
    expect(body.next_steps.length).toBe(3);
    expect(body.display_name).toMatch(/restored/);

    const fresh = await h.db.query.servers.findFirst({
      where: and(eq(servers.slug, 'fresh-slug'), isNull(servers.deletedAt)),
    });
    expect(fresh?.id).toBe(body.id);
    expect(fresh?.status).toBe('pending');
  });

  it('carries the resource limits of the archived server over to the restored one (#157)', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-limits');
    await h.db
      .update(serverSettings)
      .set({ memoryMaxMb: 8192, memoryHighMb: 6144, pidsLimit: 2048 })
      .where(eq(serverSettings.serverId, archived.id));
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/archive/${archived.id}/restore`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { slug: 'restored-limits' },
    });
    expect(res.statusCode).toBe(201);

    const restored = await h.db.query.serverSettings.findFirst({
      where: eq(serverSettings.serverId, res.json<{ id: string }>().id),
    });
    expect(restored).toMatchObject({ memoryMaxMb: 8192, memoryHighMb: 6144, pidsLimit: 2048 });
  });
});

describe('POST /api/v1/servers/:newId/restore-configs', () => {
  it('overlays backup configs (skipping License.cfg and Rcon.cfg) and writes new config_versions rows', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-overlay');

    // Create a fresh active server destined to receive overlays.
    const newId = uuidv7();
    await h.db.insert(servers).values({
      id: newId,
      displayName: 'Restored',
      slug: 'overlay-target',
      status: 'ready',
    });
    await h.db.insert(serverSettings).values({
      serverId: newId,
      installPath: `/var/lib/squad-panel/configs/${newId}`,
      gamePort: 7790,
      queryPort: 27170,
      beaconPort: 15010,
      rconPort: 21120,
    });

    const fileAtomicWrite = vi.fn(async ({ path, content }: { path: string; content: string }) => {
      h.bridge.files.set(path, Buffer.from(content, 'utf-8'));
      return { status: 'ok' };
    });
    h.bridge.fileAtomicWrite = fileAtomicWrite;

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${newId}/restore-configs`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { from_archive_id: archived.id },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      ok: boolean;
      archive_server_id: string;
      files_restored: number;
      files_skipped: string[];
      files_missing: string[];
      config_version_ids: string[];
      errors: Array<{ file: string; error: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.archive_server_id).toBe(archived.id);
    expect(body.files_skipped).toEqual(['License.cfg', 'Rcon.cfg']);
    expect(body.files_missing).toEqual([]);
    expect(body.errors).toEqual([]);
    expect(body.files_restored).toBe(ALLOWED_CONFIG_FILES.length - 2);
    expect(body.config_version_ids.length).toBe(body.files_restored);

    expect(fileAtomicWrite).toHaveBeenCalledTimes(ALLOWED_CONFIG_FILES.length - 2);
    for (const call of fileAtomicWrite.mock.calls) {
      expect(call[0].path).not.toContain('Rcon.cfg');
      expect(call[0].path).not.toContain('License.cfg');
      expect(call[0].path.startsWith(`/var/lib/squad-panel/configs/${newId}/ServerConfig/`)).toBe(
        true,
      );
    }

    const restoredRows = await h.db
      .select({ id: configVersions.id, filename: configVersions.filename })
      .from(configVersions)
      .where(
        and(
          eq(configVersions.serverId, newId),
          like(configVersions.message, 'restored from server%'),
        ),
      );
    expect(restoredRows.length).toBe(ALLOWED_CONFIG_FILES.length - 2);
    expect(restoredRows.find((r) => r.filename === 'Rcon.cfg')).toBeUndefined();
    expect(restoredRows.find((r) => r.filename === 'License.cfg')).toBeUndefined();
  });

  describe('keeps unrecorded disk bytes before the overlay (#200)', () => {
    const GAME_BANS =
      'Banned:76561198000000001:0 //panel-era ban\nBanned:76561198000000002:1760000000 //added by the game\r\n';

    async function seedOverlayTarget(slug: string, diskByFile: Map<string, string>) {
      const newId = uuidv7();
      await h.db
        .insert(servers)
        .values({ id: newId, displayName: 'Restored', slug, status: 'running' });
      for (const [file, body] of diskByFile) {
        h.bridge.files.set(
          `/var/lib/squad-panel/configs/${newId}/ServerConfig/${file}`,
          Buffer.from(body, 'utf-8'),
        );
      }
      return newId;
    }

    async function restoreInto(newId: string, archiveId: string) {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${newId}/restore-configs`,
        headers: { cookie: await loginAsOwner(h), 'content-type': 'application/json' },
        payload: { from_archive_id: archiveId },
      });
      expect(res.statusCode).toBe(200);
      return res.json() as {
        errors: Array<{ file: string; error: string }>;
        files_restored: number;
      };
    }

    async function versionsOf(serverId: string, filename: string) {
      return h.db
        .select({
          content: configVersions.content,
          authorLabel: configVersions.authorLabel,
          message: configVersions.message,
        })
        .from(configVersions)
        .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, filename)))
        .orderBy(configVersions.createdAt);
    }

    it('records no duplicate history row when the restored bytes are already the file tip (#217 L5)', async () => {
      const archived = await seedAndSoftDelete(
        h,
        'archived-chain',
        new Map([['Server.cfg', 'ServerName="archived"\n']]),
      );
      const newId = await seedOverlayTarget('chain-target', new Map());

      await restoreInto(newId, archived.id);
      await restoreInto(newId, archived.id);

      expect(await versionsOf(newId, 'Server.cfg')).toHaveLength(1);
    });

    it('refuses to overlay a server that was deleted after the route checked it (#217 L5)', async () => {
      const archived = await seedAndSoftDelete(
        h,
        'archived-gone-target',
        new Map([['Server.cfg', 'ServerName="archived"\n']]),
      );
      const newId = await seedOverlayTarget('gone-target', new Map());
      await h.db
        .update(servers)
        .set({ status: 'stopped', deletedAt: new Date() })
        .where(eq(servers.id, newId));

      const result = await restoreConfigsFromArchive(
        {
          db: h.db,
          bridge: h.bridge as unknown as FakeBridge,
          log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
          actorPlayerId: h.seed.ownerPlayerId ?? null,
          actorIp: '127.0.0.1',
          actorLabel: 'system',
        },
        newId,
        archived.id,
      );

      expect(result.files_restored).toBe(0);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(
        h.bridge.files.has(`/var/lib/squad-panel/configs/${newId}/ServerConfig/Server.cfg`),
      ).toBe(false);
    });

    it.each(['Bans.cfg', 'Admins.cfg'])(
      'snapshots the %s the game or a hand edit left on the destination, then overlays the archive',
      async (file) => {
        const archivedBody = `# archived ${file}\nkey=archived\n`;
        const archived = await seedAndSoftDelete(
          h,
          `archived-drift-${file.slice(0, 4).toLowerCase()}`,
          new Map([[file, archivedBody]]),
        );
        const newId = await seedOverlayTarget(
          `drift-target-${file.slice(0, 4).toLowerCase()}`,
          new Map([[file, GAME_BANS]]),
        );

        const body = await restoreInto(newId, archived.id);
        expect(body.errors).toEqual([]);

        const diskPath = `/var/lib/squad-panel/configs/${newId}/ServerConfig/${file}`;
        expect(h.bridge.files.get(diskPath)?.toString('utf-8')).toBe(archivedBody);
        const versions = await versionsOf(newId, file);
        expect(versions.map((v) => v.content)).toEqual([GAME_BANS, archivedBody]);
        expect(versions[0]?.authorLabel).toBeNull();
        expect(versions[0]?.message).toBe('snapshot of out-of-band disk content before overwrite');
        expect(versions[1]?.message).toMatch(/^restored from server /);
      },
    );

    it('records no snapshot when the destination file is missing or its bytes are already in history', async () => {
      const archived = await seedAndSoftDelete(
        h,
        'archived-clean-dest',
        new Map([['Bans.cfg', '# archived Bans.cfg\nBanned:76561198000000009:0\n']]),
      );
      const newId = await seedOverlayTarget('clean-dest-target', new Map());

      await restoreInto(newId, archived.id);
      // The second restore finds the first one's bytes on disk, already recorded, and the file tip
      // already holds them, so no second history row is appended.
      await restoreInto(newId, archived.id);

      const versions = await versionsOf(newId, 'Bans.cfg');
      expect(versions.map((v) => v.message)).toEqual([
        expect.stringMatching(/^restored from server /),
      ]);
    });

    it('rolls the snapshot back with the overlay when the disk write fails', async () => {
      const archived = await seedAndSoftDelete(
        h,
        'archived-write-fails',
        new Map([['Bans.cfg', '# archived\n']]),
      );
      const newId = await seedOverlayTarget(
        'write-fails-target',
        new Map([['Bans.cfg', GAME_BANS]]),
      );
      h.bridge.fileAtomicWrite = vi.fn(async () => {
        throw new Error('disk full');
      });

      const body = await restoreInto(newId, archived.id);

      expect(body.files_restored).toBe(0);
      expect(body.errors).toContainEqual({ file: 'Bans.cfg', error: 'disk full' });
      expect(await versionsOf(newId, 'Bans.cfg')).toEqual([]);
      expect(
        h.bridge.files
          .get(`/var/lib/squad-panel/configs/${newId}/ServerConfig/Bans.cfg`)
          ?.toString('utf-8'),
      ).toBe(GAME_BANS);
    });

    it('keeps the file untouched and reports it in errors when the destination read fails (D3)', async () => {
      const archived = await seedAndSoftDelete(
        h,
        'archived-read-fails',
        new Map([['Bans.cfg', '# archived\n']]),
      );
      const newId = await seedOverlayTarget(
        'read-fails-target',
        new Map([['Bans.cfg', GAME_BANS]]),
      );
      const bansPath = `/var/lib/squad-panel/configs/${newId}/ServerConfig/Bans.cfg`;
      h.bridge.fileRead = async (params) => {
        if (params.path === bansPath) throw new BridgeError('timeout', 'bridge timeout');
        return originalFileRead(params);
      };

      const body = await restoreInto(newId, archived.id);

      expect(body.errors).toEqual([{ file: 'Bans.cfg', error: 'config_disk_unreadable' }]);
      expect(h.bridge.files.get(bansPath)?.toString('utf-8')).toBe(GAME_BANS);
      expect(await versionsOf(newId, 'Bans.cfg')).toEqual([]);
      expect(body.files_restored).toBeGreaterThan(0);
    });
  });

  it('never restores a user-written row that merely carries the backup message prefix (#66)', async () => {
    const forgedFile = 'MOTD.cfg';
    const seeded = await seedServer(h, { slug: 'forged-backup-source' });
    // Everything but MOTD.cfg is on disk, so the real backup has no MOTD.cfg row.
    for (const file of ALLOWED_CONFIG_FILES) {
      if (file === forgedFile) continue;
      h.bridge.files.set(
        `/var/lib/squad-panel/configs/${seeded.id}/ServerConfig/${file}`,
        Buffer.from(`# ${file}\n`, 'utf-8'),
      );
    }
    // A config:edit user can pick any version message, including the prefix.
    await h.db.insert(configVersions).values({
      serverId: seeded.id,
      filename: forgedFile,
      content: 'FORGED',
      sha256: Buffer.alloc(32, 7),
      authorPlayerId: h.seed.ownerPlayerId,
      message: 'deletion-backup-marker forged',
    });
    await softDeleteServer(
      {
        db: h.db,
        bridge: h.bridge as unknown as FakeBridge,
        log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        actorPlayerId: h.seed.ownerPlayerId ?? null,
        actorIp: '127.0.0.1',
        actorLabel: 'test',
      },
      seeded.id,
    );

    const newId = uuidv7();
    await h.db
      .insert(servers)
      .values({ id: newId, displayName: 'Restored', slug: 'forged-target', status: 'ready' });
    const writes: string[] = [];
    h.bridge.fileAtomicWrite = vi.fn(
      async ({ path, content }: { path: string; content: string }) => {
        writes.push(`${path}=${content}`);
        return { status: 'ok' };
      },
    );

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${newId}/restore-configs`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { from_archive_id: seeded.id },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { files_missing: string[] }).files_missing).toEqual([forgedFile]);
    expect(writes.some((w) => w.includes('FORGED'))).toBe(false);

    const archived = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/archive/${seeded.id}/configs/${forgedFile}`,
      headers: { cookie },
    });
    expect(archived.statusCode).toBe(404);
  });

  it('rejects an external-runtime target with 409 external_server and writes nothing (#271)', async () => {
    const archived = await seedAndSoftDelete(h, 'archived-external-target');
    const externalId = uuidv7();
    await h.db.insert(servers).values({
      id: externalId,
      displayName: 'Remote box',
      slug: 'external-restore-target',
      status: 'running',
      runtime: 'external',
    });
    const fileAtomicWrite = vi.fn(async () => ({ status: 'ok' }));
    h.bridge.fileAtomicWrite = fileAtomicWrite;

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${externalId}/restore-configs`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { from_archive_id: archived.id },
    });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: string }).error).toBe('external_server');
    expect(fileAtomicWrite).not.toHaveBeenCalled();
    const rows = await h.db
      .select({ id: configVersions.id })
      .from(configVersions)
      .where(eq(configVersions.serverId, externalId));
    expect(rows).toHaveLength(0);
  });

  it('returns 404 when from_archive_id is not soft-deleted', async () => {
    const live = await seedServer(h, { slug: 'live-archive-source' });
    const newId = uuidv7();
    await h.db.insert(servers).values({
      id: newId,
      displayName: 'Restored',
      slug: 'overlay-target-2',
      status: 'ready',
    });

    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${newId}/restore-configs`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { from_archive_id: live.id },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { error: string };
    expect(body.error).toBe('archive_not_found');
  });
});
