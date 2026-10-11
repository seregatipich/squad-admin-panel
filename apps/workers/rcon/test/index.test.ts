import { afterAll, beforeAll, describe, expect, it, type MockInstance, vi } from 'vitest';

vi.mock('ioredis', () => {
  const client = () => ({
    on: vi.fn(),
    quit: vi.fn().mockResolvedValue('OK'),
    xadd: vi.fn().mockResolvedValue('id'),
    set: vi.fn().mockResolvedValue('OK'),
    get: vi.fn().mockResolvedValue(null),
    del: vi.fn().mockResolvedValue(1),
    subscribe: vi.fn().mockResolvedValue(1),
    duplicate: vi.fn(() => client()),
  });
  return {
    default: vi.fn(function Redis() {
      return client();
    }),
  };
});
vi.mock('@squad/db', () => {
  const query = {
    innerJoin: vi.fn(() => query),
    where: vi.fn().mockResolvedValue([]),
  };
  return {
    createDatabaseClient: vi.fn(() => ({
      select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue(query) }),
    })),
    servers: { id: 'id', status: 'status', deletedAt: 'deletedAt', runtime: 'runtime' },
    serverCredentials: { serverId: 'serverId', rconPasswordEncrypted: 'rconPasswordEncrypted' },
    serverSettings: { serverId: 'serverId' },
  };
});
vi.mock('@squad/shared-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/shared-config')>()),
  redisSinkStream: vi.fn(() => ({ write: vi.fn() })),
  resolveRconHost: vi.fn(() => '127.0.0.1'),
  startHeartbeat: vi.fn(() => vi.fn()),
  parseRconRefreshHint: vi.fn(() => null),
  RCON_REFRESH_CHANNEL: 'rcon:refresh',
}));
vi.mock('@squad/diag', () => ({
  createDiag: vi.fn(() => ({ emit: vi.fn().mockResolvedValue(undefined) })),
}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  // The real module stays underneath: `@squad/worker-kit` pulls in the real
  // `@squad/db` schema, which calls `sql` while it loads.
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  and: vi.fn(() => ({})),
  eq: vi.fn(() => ({})),
  inArray: vi.fn(() => ({})),
  isNull: vi.fn(() => ({})),
}));
vi.mock('pino', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() };
  const pinoFn = vi.fn(() => logger);
  (pinoFn as unknown as Record<string, unknown>).multistream = vi.fn(() => ({}));
  return { default: pinoFn, multistream: vi.fn(() => ({})) };
});

let exitSpy: MockInstance<typeof process.exit>;

beforeAll(() => {
  process.env.DATABASE_URL = 'postgres://localhost/test';
  process.env.REDIS_URL = 'redis://localhost:6379/15';
  process.env.APP_ENCRYPTION_KEY = '0'.repeat(64);
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
});

afterAll(() => {
  exitSpy.mockRestore();
  process.removeAllListeners('SIGTERM');
  process.removeAllListeners('SIGINT');
});

describe('rcon index', () => {
  it('is importable without throwing', async () => {
    const mod = await import('../src/index.js');
    expect(mod).toBeDefined();
  });

  it('gates the heartbeat on the reconcile pass: it stops once the pass has been silent for too long', async () => {
    // The progress gate captures `Date.now` when it is created, so the fake
    // clock has to be installed before the module is evaluated.
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await import('../src/index.js');
      const { startHeartbeat } = await import('@squad/shared-config');
      await vi.waitFor(() => expect(startHeartbeat).toHaveBeenCalled());
      const options = vi.mocked(startHeartbeat).mock.calls.at(-1)?.[0];

      expect(options?.name).toBe('rcon');
      expect(options?.shouldPublish?.()).toBe(true);

      vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      expect(options?.shouldPublish?.()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
