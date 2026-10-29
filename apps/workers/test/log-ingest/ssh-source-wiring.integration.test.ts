import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createDatabaseClient, serverLogSources, serverSettings, servers } from '@squad/db';
import { runWorker, startWorker, type WorkerSpec } from '@squad/worker-kit';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { tailSshSource } from '../../src/log-ingest/ssh-source.js';

/**
 * Starts the real log-ingest worker against real Postgres and Redis and checks that an enabled
 * SSH log source of an external server is handed to `tailSshSource` with its stored parameters,
 * and that the tail is stopped with the worker.
 */
const harness = vi.hoisted(() => ({
  stopTail: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient() {
    return {
      close: vi.fn(),
      squadLogRetentionSweep: vi.fn().mockResolvedValue({
        retention_days: 10,
        cutoff: '2026-06-27T12:00:00Z',
        servers_scanned: 0,
        log_dirs_scanned: 0,
        files_scanned: 0,
        deleted_count: 0,
        deleted_bytes: 0,
        error_count: 0,
        errors: [],
      }),
    };
  }),
}));
vi.mock('../../src/log-ingest/geoip/provider.js', () => ({
  GeoIpProvider: vi.fn(function GeoIpProvider() {
    return {
      refreshIfDue: vi.fn().mockResolvedValue(false),
      getLookup: vi.fn().mockResolvedValue(null),
    };
  }),
}));
vi.mock('@squad/shared-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/shared-config')>()),
  startHeartbeat: vi.fn(() => vi.fn()),
  loadEncryptionKey: vi.fn(() => Buffer.alloc(32)),
  deserializeBlob: vi.fn((blob: Buffer) => blob),
  decryptString: vi.fn(() => 'PEM'),
}));
vi.mock('@squad/diag', () => ({
  createDiag: vi.fn(() => ({ emit: vi.fn().mockResolvedValue(undefined) })),
}));
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('../../src/log-ingest/ssh-source.js', () => ({
  tailSshSource: vi.fn(() => harness.stopTail),
}));

describeIfDbAndRedis('log-ingest SSH source wiring against Postgres and Redis', () => {
  const db = createDatabaseClient(process.env.DATABASE_URL as string);
  const serverId = randomUUID();
  let spec: WorkerSpec;

  beforeAll(async () => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32).toString('base64');
    delete process.env.GEOIP_DB_PATH;
    await import('../../src/log-ingest/index.js');
    spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
    await db.insert(servers).values({
      id: serverId,
      displayName: `ssh wiring ${serverId}`,
      slug: `ssh-wiring-${serverId}`,
      status: 'running',
      runtime: 'external',
    });
    await db.insert(serverSettings).values({
      serverId,
      installPath: `/srv/${serverId}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
    await db.insert(serverLogSources).values({
      serverId,
      sshHost: '203.0.113.7',
      sshPort: 2222,
      sshUser: 'squad',
      sshPrivateKeyEncrypted: Buffer.from('blob'),
      sshPublicKey: 'ssh-rsa AAAA',
      logPath: '/opt/squad1/SquadGame/Saved/Logs/SquadGame.log',
    });
  }, 30_000);

  afterAll(async () => {
    delete process.env.APP_ENCRYPTION_KEY;
    await db.delete(servers).where(eq(servers.id, serverId));
    await db.$client.end();
  }, 30_000);

  it('tails the external server over SSH and stops the tail on shutdown', async () => {
    const signals = new EventEmitter();
    const exit = vi.fn();
    await startWorker(
      { ...spec, log: harness.log as never },
      { signalTarget: signals as never, exit, env: { ...process.env } },
    );

    await vi.waitFor(
      () =>
        expect(tailSshSource).toHaveBeenCalledWith(
          expect.objectContaining({ db: expect.anything(), redis: expect.anything() }),
          expect.objectContaining({
            serverId,
            onLine: expect.any(Function),
            source: expect.objectContaining({
              kind: 'ssh',
              host: '203.0.113.7',
              port: 2222,
              username: 'squad',
              privateKey: 'PEM',
              hostKeyFingerprint: null,
            }),
          }),
        ),
      { timeout: 10_000 },
    );

    signals.emit('SIGTERM', 'SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 15_000 });
    expect(harness.stopTail).toHaveBeenCalled();
  }, 40_000);
});
