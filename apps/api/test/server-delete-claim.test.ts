import { BridgeError } from '@squad/bridge-client';
import { createDatabaseClient } from '@squad/db';
import { adminsCfgSyncOutbox, serverCredentials, serverSettings, servers } from '@squad/db/schema';
import { ALLOWED_CONFIG_FILES } from '@squad/shared-config';
import { eq, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ServerDeleteConflictError, softDeleteServer } from '../src/lib/server-delete.js';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type FakeBridge,
  type IntegrationHarness,
} from './integration/harness.js';

const silentLogger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };

let h: IntegrationHarness;

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(901) } });
});

afterAll(async () => {
  await h?.cleanup();
});

async function seedServer(slug: string): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({ id, displayName: `Test ${slug}`, slug, status: 'running' });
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
  for (const file of ALLOWED_CONFIG_FILES) {
    h.bridge.files.set(
      `/var/lib/squad-panel/configs/${id}/ServerConfig/${file}`,
      Buffer.from(`# ${file}\nkey=value\n`, 'utf-8'),
    );
  }
  return id;
}

function teardownBridge(overrides: Record<string, unknown> = {}): FakeBridge {
  return {
    ...h.bridge,
    directoryDelete: vi.fn(async () => ({ removed: true })),
    ufwRule: vi.fn(async () => ({ output: '', status: 'ok' })),
    containerStop: vi.fn(async () => ({ status: 'ok' })),
    containerRm: vi.fn(async () => ({ status: 'ok' })),
    ...overrides,
  } as unknown as FakeBridge;
}

function deleteContext(overrides: { db?: typeof h.db; bridge?: FakeBridge } = {}) {
  return {
    db: overrides.db ?? h.db,
    bridge: overrides.bridge ?? teardownBridge(),
    log: silentLogger,
    actorPlayerId: h.seed.ownerPlayerId as string,
    actorIp: null,
    actorLabel: `player:${h.seed.ownerPlayerId}`,
  };
}

async function readClaim(serverId: string) {
  const [row] = await h.db.execute<{ deleted_at: Date | null; deleting_at: Date | null }>(
    sql`SELECT deleted_at, deleting_at FROM servers WHERE id = ${serverId}`,
  );
  return row;
}

describe('softDeleteServer claims the server instead of holding a transaction', () => {
  it('finishes a delete whose bridge calls outlast the idle-in-transaction timeout', async () => {
    const id = await seedServer('claim-idle-timeout');
    const shortIdleDb = createDatabaseClient(h.url, {
      timeouts: {
        statementTimeoutMs: 60_000,
        lockTimeoutMs: 60_000,
        idleInTransactionSessionTimeoutMs: 1_000,
      },
    });
    const slowBridge = teardownBridge({
      containerStop: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return { status: 'ok' };
      }),
    });

    try {
      await expect(
        softDeleteServer(deleteContext({ db: shortIdleDb, bridge: slowBridge }), id),
      ).resolves.toBeDefined();
    } finally {
      await shortIdleDb.$client.end({ timeout: 5 });
    }

    const row = await readClaim(id);
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.deleting_at).toBeNull();
  }, 30_000);

  it('refuses a fresh claim and takes over a stale one', async () => {
    const id = await seedServer('claim-lease');

    await h.db.execute(sql`UPDATE servers SET deleting_at = now() WHERE id = ${id}`);
    await expect(softDeleteServer(deleteContext(), id)).rejects.toBeInstanceOf(
      ServerDeleteConflictError,
    );

    await h.db.execute(
      sql`UPDATE servers SET deleting_at = now() - interval '11 minutes' WHERE id = ${id}`,
    );
    await softDeleteServer(deleteContext(), id);
    const row = await readClaim(id);
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.deleting_at).toBeNull();
  });

  it('releases the claim when the teardown fails', async () => {
    const id = await seedServer('claim-release');
    const failingBridge = teardownBridge({
      fileRead: vi.fn(async () => {
        throw new BridgeError('timeout', 'bridge call file_read timed out after 30000ms');
      }),
    });

    await expect(softDeleteServer(deleteContext({ bridge: failingBridge }), id)).rejects.toThrow(
      /could not back up/,
    );

    const row = await readClaim(id);
    expect(row?.deleted_at).toBeNull();
    expect(row?.deleting_at).toBeNull();
    expect(
      await h.db.query.servers.findFirst({ where: eq(servers.id, id), columns: { id: true } }),
    ).toBeDefined();
  });

  it('does not finish over a newer claim when its own lease ran out', async () => {
    const id = await seedServer('claim-takeover');
    await h.db.insert(adminsCfgSyncOutbox).values({ serverId: id, payload: { reason: 'pending' } });
    const takeoverBridge = teardownBridge({
      containerStop: vi.fn(async () => {
        await h.db.execute(
          sql`UPDATE servers SET deleting_at = now() + interval '1 second' WHERE id = ${id}`,
        );
        return { status: 'ok' };
      }),
    });

    await expect(
      softDeleteServer(deleteContext({ bridge: takeoverBridge }), id),
    ).rejects.toBeInstanceOf(ServerDeleteConflictError);

    const row = await readClaim(id);
    expect(row?.deleted_at).toBeNull();
    expect(row?.deleting_at).not.toBeNull();
    const outbox = await h.db
      .select({ appliedAt: adminsCfgSyncOutbox.appliedAt })
      .from(adminsCfgSyncOutbox)
      .where(eq(adminsCfgSyncOutbox.serverId, id));
    expect(outbox).toEqual([{ appliedAt: null }]);
  });

  it('reports the teardown error when releasing the claim fails too', async () => {
    const id = await seedServer('claim-release-fails');
    const warn = vi.fn();
    const failingBridge = teardownBridge({
      fileRead: vi.fn(async () => {
        throw new BridgeError('timeout', 'bridge call file_read timed out after 30000ms');
      }),
    });
    let calls = 0;
    const brokenRelease = new Proxy(h.db, {
      get(target, prop, receiver) {
        if (prop !== 'update') return Reflect.get(target, prop, receiver);
        return (...args: Parameters<typeof target.update>) => {
          calls += 1;
          if (calls > 1) throw new Error('release failed');
          return target.update(...args);
        };
      },
    }) as typeof h.db;

    await expect(
      softDeleteServer(
        {
          ...deleteContext({ db: brokenRelease, bridge: failingBridge }),
          log: { ...silentLogger, warn },
        },
        id,
      ),
    ).rejects.toThrow(/could not back up/);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: id }),
      'server-delete: could not release the claim',
    );
  });
});
