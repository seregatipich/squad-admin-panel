import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { encrypt, serialize } from '../../../api/src/lib/crypto.js';

/**
 * Runs the real `main()` of the rcon worker with its boundaries replaced (DB
 * query, supervisor, Redis, logger) to prove the two behaviours the shallow
 * `index.test.ts` never reaches: the reconcile pass decrypts the credentials
 * blobs written by the API, and the SIGTERM path stops everything and exits.
 */
const harness = vi.hoisted(() => {
  const supervisors: Array<{
    reconcile: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];
  const redisClients: Array<{ quit: ReturnType<typeof vi.fn> }> = [];
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() };
  return { supervisors, redisClients, log, rows: [] as unknown[], stopHeartbeat: vi.fn() };
});

vi.mock('ioredis', () => {
  function client() {
    const instance = {
      on: vi.fn(),
      quit: vi.fn().mockResolvedValue('OK'),
      xadd: vi.fn().mockResolvedValue('id'),
      set: vi.fn().mockResolvedValue('OK'),
      subscribe: vi.fn().mockResolvedValue(1),
      duplicate: vi.fn(() => client()),
    };
    harness.redisClients.push(instance);
    return instance;
  }
  return { default: vi.fn(client) };
});
vi.mock('@squad/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/db')>()),
  createDatabaseClient: vi.fn(() => ({})),
}));
vi.mock('@squad/diag', () => ({
  createDiag: vi.fn(() => ({ emit: vi.fn().mockResolvedValue(undefined) })),
}));
vi.mock('@squad/shared-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/shared-config')>()),
  redisSinkStream: vi.fn(() => ({ write: vi.fn() })),
  resolveRconHost: vi.fn((host: string) => host),
  startHeartbeat: vi.fn(() => harness.stopHeartbeat),
}));
vi.mock('pino', () => ({
  default: vi.fn(() => harness.log),
  multistream: vi.fn(() => ({})),
}));
vi.mock('../../src/rcon/live-servers.js', () => ({
  listLiveRconServers: vi.fn(async () => harness.rows),
}));
vi.mock('../../src/rcon/supervisor.js', () => ({
  RconSupervisor: vi.fn(function RconSupervisor() {
    const instance = {
      reconcile: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      hint: vi.fn(),
      isPolling: vi.fn(() => true),
      size: vi.fn(() => 0),
      stalledServers: vi.fn(() => 0),
    };
    harness.supervisors.push(instance);
    return instance;
  }),
}));

const KEY = Buffer.alloc(32, 7);

function credentialRow(serverId: string, blob: Buffer) {
  return {
    serverId,
    runtime: 'managed',
    host: '10.0.0.5',
    port: 21114,
    queryPort: 27165,
    tickrate: null,
    seedLiveAt: null,
    seedHysteresis: null,
    blob,
  };
}

let exitSpy: MockInstance<typeof process.exit>;

async function startWorker() {
  await import('../../src/rcon/index.js');
  const supervisor = harness.supervisors.at(-1);
  if (!supervisor) throw new Error('supervisor was not constructed');
  await vi.waitFor(() => expect(supervisor.reconcile).toHaveBeenCalled());
  return supervisor;
}

describe('rcon worker main()', () => {
  beforeEach(() => {
    vi.resetModules();
    harness.supervisors.length = 0;
    harness.redisClients.length = 0;
    harness.rows = [];
    vi.clearAllMocks();
    process.env.DATABASE_URL = 'postgres://localhost/test';
    process.env.REDIS_URL = 'redis://localhost:6379/15';
    process.env.APP_ENCRYPTION_KEY = KEY.toString('base64');
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
  });

  it('decrypts the blob the API stored into the supervisor target password', async () => {
    harness.rows = [
      credentialRow('srv-a', serialize(encrypt(KEY, 'пароль-rcon'))),
      credentialRow('srv-b', serialize(encrypt(KEY, 'second-password'))),
    ];

    const supervisor = await startWorker();

    const targets = supervisor.reconcile.mock.calls[0]?.[0] as Array<{
      serverId: string;
      password: string;
      host: string;
    }>;
    expect(targets.map((t) => [t.serverId, t.password])).toEqual([
      ['srv-a', 'пароль-rcon'],
      ['srv-b', 'second-password'],
    ]);
    expect(harness.log.error).not.toHaveBeenCalled();
  });

  it('skips a server whose blob cannot be decrypted, logs it without the secret, and keeps the rest', async () => {
    const wrongKey = Buffer.alloc(32, 9);
    const wrongIv = encrypt(KEY, 'wrong-iv-secret');
    wrongIv.iv = Buffer.alloc(16, 1).toString('base64');
    const wrongTag = encrypt(KEY, 'wrong-tag-secret');
    wrongTag.tag = Buffer.alloc(8, 1).toString('base64');
    harness.rows = [
      credentialRow('bad-key', serialize(encrypt(wrongKey, 'other-key-secret'))),
      credentialRow('bad-iv', serialize(wrongIv)),
      credentialRow('bad-tag', serialize(wrongTag)),
      credentialRow('not-json', Buffer.from('this is not json')),
      credentialRow('bad-shape', Buffer.from(JSON.stringify({ v: 2, kv: 1 }))),
      credentialRow('good', serialize(encrypt(KEY, 'good-password'))),
    ];

    const supervisor = await startWorker();

    const targets = supervisor.reconcile.mock.calls[0]?.[0] as Array<{
      serverId: string;
      password: string;
    }>;
    expect(targets.map((t) => [t.serverId, t.password])).toEqual([['good', 'good-password']]);

    const failedServers = harness.log.error.mock.calls
      .filter(([, message]) => message === 'rcon credentials decrypt failed')
      .map(([fields]) => (fields as { serverId: string }).serverId);
    expect(failedServers).toEqual(['bad-key', 'bad-iv', 'bad-tag', 'not-json', 'bad-shape']);

    const logged = JSON.stringify(harness.log.error.mock.calls);
    for (const secret of [
      'other-key-secret',
      'wrong-iv-secret',
      'wrong-tag-secret',
      'good-password',
    ]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('refuses to start when APP_ENCRYPTION_KEY does not decode to 32 bytes', async () => {
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(16, 7).toString('base64');

    await import('../../src/rcon/index.js');

    await vi.waitFor(() =>
      expect(harness.log.fatal).toHaveBeenCalledWith('APP_ENCRYPTION_KEY must decode to 32 bytes'),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('stops the heartbeat, the supervisor and both Redis connections on SIGTERM, then exits 0', async () => {
    const supervisor = await startWorker();
    const [main, hints] = harness.redisClients;

    const [onSigterm] = process.listeners('SIGTERM');
    expect(onSigterm).toBeTypeOf('function');
    await (onSigterm as (signal: NodeJS.Signals) => Promise<void>)('SIGTERM');

    expect(harness.stopHeartbeat).toHaveBeenCalledTimes(1);
    expect(supervisor.stop).toHaveBeenCalledTimes(1);
    expect(hints?.quit).toHaveBeenCalledTimes(1);
    expect(main?.quit).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('runs the shutdown sequence once when two signals arrive', async () => {
    const supervisor = await startWorker();

    const [onSigterm] = process.listeners('SIGTERM');
    const shutdown = onSigterm as (signal: NodeJS.Signals) => Promise<void>;
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGTERM')]);

    expect(supervisor.stop).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledTimes(1);
  });

  it('still exits cleanly when the supervisor or Redis fail to stop', async () => {
    const supervisor = await startWorker();
    supervisor.stop.mockRejectedValue(new Error('supervisor stuck'));
    for (const client of harness.redisClients) client.quit.mockRejectedValue(new Error('gone'));

    const [onSigint] = process.listeners('SIGINT');
    await (onSigint as (signal: NodeJS.Signals) => Promise<void>)('SIGINT');

    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
