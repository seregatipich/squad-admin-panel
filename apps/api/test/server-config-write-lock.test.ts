/**
 * `writeVersion` serializes the writers of one config file with a session-level advisory lock on a
 * reserved connection and holds no transaction while it calls the bridge (finding A-API-5d), so a
 * slow bridge cannot trip the API's `idle_in_transaction_session_timeout`.
 */

import { configFileLockName, createDatabaseClient, type DatabaseClient } from '@squad/db';
import { configVersions, serverSettings, servers } from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { sha256 } from '../src/lib/server-configs/common.js';
import { writeVersion } from '../src/lib/server-configs/write.js';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type FakeBridge,
  type IntegrationHarness,
} from './integration/harness.js';

let h: IntegrationHarness;

describeIfDb('writeVersion holds no transaction across bridge IO', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(964) } });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function seedServer(slug: string): Promise<string> {
    const id = uuidv7();
    await h.db.insert(servers).values({ id, displayName: `Test ${slug}`, slug, status: 'stopped' });
    await h.db.insert(serverSettings).values({
      serverId: id,
      installPath: `${PANEL_CONFIGS_ROOT}/${id}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
    return id;
  }

  function appWith(db: DatabaseClient, bridge: FakeBridge): FastifyInstance {
    return Object.create(h.app, {
      db: { value: db },
      bridge: { value: bridge },
    }) as FastifyInstance;
  }

  function bridgeWith(overrides: Partial<FakeBridge>): FakeBridge {
    return { ...h.bridge, ...overrides } as FakeBridge;
  }

  function diskBytes(serverId: string, file: string): string | undefined {
    return h.bridge.files.get(`${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/${file}`)?.toString();
  }

  async function versionRows(serverId: string, file: string) {
    return h.db
      .select({
        content: configVersions.content,
        sha256: configVersions.sha256,
        authorLabel: configVersions.authorLabel,
      })
      .from(configVersions)
      .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, file)))
      .orderBy(configVersions.createdAt);
  }

  async function tryAdvisoryLock(lockName: string): Promise<boolean> {
    const connection = await h.db.$client.reserve();
    try {
      const [row] = await connection<{ acquired: boolean }[]>`
        SELECT pg_try_advisory_lock(hashtextextended(${lockName}, 0)) AS acquired`;
      if (row?.acquired) {
        await connection`SELECT pg_advisory_unlock(hashtextextended(${lockName}, 0))`;
      }
      return Boolean(row?.acquired);
    } finally {
      connection.release();
    }
  }

  it('writes through a slow bridge without an open transaction', async () => {
    const id = await seedServer('lock-slow-bridge');
    const shortIdleDb = createDatabaseClient(h.url, {
      timeouts: {
        statementTimeoutMs: 0,
        lockTimeoutMs: 0,
        idleInTransactionSessionTimeoutMs: 1_000,
      },
    });
    const slowBridge = bridgeWith({
      fileAtomicWrite: async (params) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return h.bridge.fileAtomicWrite(params);
      },
    });

    try {
      const result = await writeVersion(
        appWith(shortIdleDb, slowBridge),
        id,
        'LayerRotation.cfg',
        'Layer1\n',
        null,
        null,
        null,
      );
      expect(result.unchanged).toBe(false);
    } finally {
      await shortIdleDb.$client.end({ timeout: 5 });
    }

    expect(await versionRows(id, 'LayerRotation.cfg')).toHaveLength(1);
    expect(diskBytes(id, 'LayerRotation.cfg')).toBe('Layer1\n');
  }, 30_000);

  it('leaves no history row when the disk write fails', async () => {
    const id = await seedServer('lock-failed-write');
    const failingBridge = bridgeWith({
      fileAtomicWrite: async () => {
        throw new Error('disk full');
      },
    });

    await expect(
      writeVersion(
        appWith(h.db, failingBridge),
        id,
        'LayerRotation.cfg',
        'Layer1\n',
        null,
        null,
        null,
      ),
    ).rejects.toThrow('disk full');

    expect(await versionRows(id, 'LayerRotation.cfg')).toHaveLength(0);
  });

  it('waits for a transaction holding the Admins.cfg server lock', async () => {
    const id = await seedServer('lock-admins-xact');
    let writeStartedAt = 0;
    const observingBridge = bridgeWith({
      fileAtomicWrite: async (params) => {
        writeStartedAt = Date.now();
        return h.bridge.fileAtomicWrite(params);
      },
    });
    let commitAt = 0;
    let lockHeld!: () => void;
    const lockIsHeld = new Promise<void>((resolve) => {
      lockHeld = resolve;
    });

    const holder = h.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`admins-cfg-sync:${id}`}, 0))`,
      );
      lockHeld();
      await new Promise((resolve) => setTimeout(resolve, 600));
      commitAt = Date.now();
    });
    await lockIsHeld;

    const writing = writeVersion(
      appWith(h.db, observingBridge),
      id,
      'Admins.cfg',
      'Group=Admin:kick\n',
      null,
      null,
      null,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(writeStartedAt).toBe(0);

    await holder;
    await writing;
    expect(writeStartedAt).toBeGreaterThanOrEqual(commitAt);
    expect(await versionRows(id, 'Admins.cfg')).toHaveLength(1);
  }, 30_000);

  it('records the disk bytes of a write whose history insert failed on the next write', async () => {
    const id = await seedServer('lock-insert-fails');
    const app = appWith(h.db, h.bridge);
    await writeVersion(app, id, 'LayerRotation.cfg', 'Layer1\n', null, null, null);

    const triggerName = `fail_layer2_${id.replaceAll('-', '')}`;
    await h.db.execute(
      sql.raw(`CREATE FUNCTION ${triggerName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.server_id = '${id}' AND NEW.content = E'Layer2\\n' THEN
            RAISE EXCEPTION 'connection lost';
          END IF;
          RETURN NEW;
        END $$`),
    );
    await h.db.execute(
      sql.raw(
        `CREATE TRIGGER ${triggerName} BEFORE INSERT ON config_versions FOR EACH ROW EXECUTE FUNCTION ${triggerName}()`,
      ),
    );
    try {
      await expect(
        writeVersion(app, id, 'LayerRotation.cfg', 'Layer2\n', null, null, null),
      ).rejects.toThrow(/Failed query: insert into "config_versions"/);
    } finally {
      await h.db.execute(sql.raw(`DROP TRIGGER ${triggerName} ON config_versions`));
      await h.db.execute(sql.raw(`DROP FUNCTION ${triggerName}()`));
    }
    expect(diskBytes(id, 'LayerRotation.cfg')).toBe('Layer2\n');
    expect(await versionRows(id, 'LayerRotation.cfg')).toHaveLength(1);

    await writeVersion(app, id, 'LayerRotation.cfg', 'Layer3\n', null, null, null);

    const rows = await versionRows(id, 'LayerRotation.cfg');
    expect(rows.map((row) => row.content)).toEqual(['Layer1\n', 'Layer2\n', 'Layer3\n']);
    expect(rows[1]?.authorLabel).toBe('system');
    expect(Buffer.from(rows[1]?.sha256 ?? [])).toEqual(sha256('Layer2\n'));
  });

  it('serializes two writers of one file on a single-connection pool', async () => {
    const id = await seedServer('lock-one-connection');
    vi.stubEnv('DATABASE_POOL_MAX', '1');
    const singleConnectionDb = createDatabaseClient(h.url);
    vi.unstubAllEnvs();
    const app = appWith(singleConnectionDb, h.bridge);

    try {
      await Promise.all([
        writeVersion(app, id, 'LayerRotation.cfg', 'Layer1\n', null, null, null),
        writeVersion(app, id, 'LayerRotation.cfg', 'Layer2\n', null, null, null),
      ]);
    } finally {
      await singleConnectionDb.$client.end({ timeout: 5 });
    }

    const rows = await versionRows(id, 'LayerRotation.cfg');
    expect(rows).toHaveLength(2);
    expect(diskBytes(id, 'LayerRotation.cfg')).toBe(rows[1]?.content);
  }, 5_000);

  /** Terminates the session holding `lockName` and waits until the server no longer lists it. */
  async function terminateLockHolder(lockName: string): Promise<void> {
    const [holder] = await h.db.$client<{ pid: number }[]>`
      SELECT pid FROM pg_locks
       WHERE locktype = 'advisory' AND granted
         AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(${lockName}, 0)`;
    if (!holder) throw new Error(`no session holds ${lockName}`);
    await h.db.$client`SELECT pg_terminate_backend(${holder.pid})`;
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await h.db.$client`SELECT 1 FROM pg_stat_activity WHERE pid = ${holder.pid}`;
      if (rows.length === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`backend ${holder.pid} still listed in pg_stat_activity`);
  }

  it('drops a lost connection and lets the next writer reuse its pool slot', async () => {
    const id = await seedServer('lock-connection-lost');
    const lockName = configFileLockName(id, 'LayerRotation.cfg');
    vi.stubEnv('DATABASE_POOL_MAX', '1');
    const singleConnectionDb = createDatabaseClient(h.url);
    vi.unstubAllEnvs();
    let writeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    let resumeWrite!: () => void;
    const resumed = new Promise<void>((resolve) => {
      resumeWrite = resolve;
    });
    const waitingBridge = bridgeWith({
      fileAtomicWrite: async (params) => {
        writeStarted();
        await resumed;
        return h.bridge.fileAtomicWrite(params);
      },
    });

    try {
      const interrupted = writeVersion(
        appWith(singleConnectionDb, waitingBridge),
        id,
        'LayerRotation.cfg',
        'Layer1\n',
        null,
        null,
        null,
      );
      await started;
      try {
        await terminateLockHolder(lockName);
      } finally {
        resumeWrite();
      }
      await expect(interrupted).rejects.toThrow();

      await writeVersion(
        appWith(singleConnectionDb, h.bridge),
        id,
        'LayerRotation.cfg',
        'Layer2\n',
        null,
        null,
        null,
      );
      await expect(singleConnectionDb.execute(sql`SELECT 1 AS ok`)).resolves.toBeDefined();
    } finally {
      await singleConnectionDb.$client.end({ timeout: 5 });
    }
    const rows = await versionRows(id, 'LayerRotation.cfg');
    expect(rows.map((row) => row.content)).toEqual(['Layer1\n', 'Layer2\n']);
    expect(await tryAdvisoryLock(lockName)).toBe(true);
  }, 15_000);

  it('releases the lock when the write throws', async () => {
    const id = await seedServer('lock-released');
    const failingBridge = bridgeWith({
      fileAtomicWrite: async () => {
        throw new Error('disk full');
      },
    });
    await expect(
      writeVersion(
        appWith(h.db, failingBridge),
        id,
        'LayerRotation.cfg',
        'Layer1\n',
        null,
        null,
        null,
      ),
    ).rejects.toThrow('disk full');

    expect(await tryAdvisoryLock(configFileLockName(id, 'LayerRotation.cfg'))).toBe(true);
  });
});
