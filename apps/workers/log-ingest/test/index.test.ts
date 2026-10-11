import { afterAll, beforeAll, describe, expect, it, type MockInstance, vi } from 'vitest';

vi.mock('ioredis', () => {
  const connection = () => ({
    on: vi.fn(),
    quit: vi.fn().mockResolvedValue('OK'),
    xadd: vi.fn().mockResolvedValue('id'),
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn(() => new Promise((resolve) => setTimeout(() => resolve(null), 50))),
    scan: vi.fn().mockResolvedValue(['0', []]),
  });
  return {
    default: vi.fn(function Redis() {
      return { ...connection(), duplicate: vi.fn(connection) };
    }),
  };
});
vi.mock('@squad/db', () => ({
  createMmdbLookup: vi.fn().mockResolvedValue(null),
  createDatabaseClient: vi.fn(() => ({
    select: vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([]),
        // Both reconcile queries chain .innerJoin(...) (twice for log
        // sources) before .where(...); keep every link chainable.
        innerJoin: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]),
          innerJoin: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue([]) }),
        }),
      }),
    }),
  })),
  findConfirmedAltLinks: vi.fn().mockResolvedValue([]),
  moderationActions: { playerId: 'playerId', actionType: 'actionType', revertedAt: 'revertedAt' },
  players: { id: 'id', steamId64: 'steamId64', eosId: 'eosId' },
  raiseAltBanAlert: vi.fn().mockResolvedValue(0),
  servers: { id: 'id', status: 'status', runtime: 'runtime', deletedAt: 'deletedAt' },
  serverLogSources: {
    serverId: 'serverId',
    sshHost: 'sshHost',
    sshPort: 'sshPort',
    sshUser: 'sshUser',
    sshPrivateKeyEncrypted: 'sshPrivateKeyEncrypted',
    logPath: 'logPath',
    hostKeyFingerprint: 'hostKeyFingerprint',
    keyVersion: 'keyVersion',
    enabled: 'enabled',
    kind: 'kind',
  },
  serverSettings: { serverId: 'serverId', logsEnabled: 'logsEnabled' },
}));
vi.mock('../src/geoip/provider.js', () => ({
  GeoIpProvider: vi.fn(function GeoIpProvider() {
    return {
      refreshIfDue: vi.fn().mockResolvedValue(false),
      getLookup: vi.fn().mockResolvedValue(null),
    };
  }),
}));
vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient() {
    return {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      containerLogsFollow: vi.fn().mockResolvedValue({ stop: vi.fn() }),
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
vi.mock('@squad/shared-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@squad/shared-config')>();
  return {
    ...actual,
    redisSinkStream: vi.fn(() => ({ write: vi.fn() })),
    startHeartbeat: vi.fn(() => vi.fn()),
    filterCutoverServers: vi.fn(async (_redis: unknown, ids: string[]) => ({ legacy: ids })),
  };
});
vi.mock('@squad/diag', () => ({
  createDiag: vi.fn(() => ({ emit: vi.fn().mockResolvedValue(undefined) })),
}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  // worker-kit loads the @squad/db schema, which needs the real `sql`/column builders.
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  and: vi.fn(() => ({})),
  eq: vi.fn(() => ({})),
  inArray: vi.fn(() => ({})),
  isNull: vi.fn(() => ({})),
  or: vi.fn(() => ({})),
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
  process.env.PANEL_BRIDGE_SOCKET = '/tmp/fake.sock';
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
});

afterAll(() => {
  exitSpy.mockRestore();
  process.removeAllListeners('SIGTERM');
  process.removeAllListeners('SIGINT');
});

describe('log-ingest index', () => {
  it('is importable without throwing', async () => {
    const mod = await import('../src/index.js');
    expect(mod).toBeDefined();
  });

  it('gates the heartbeat on loop progress: it stops once the worker has been silent for too long', async () => {
    // The progress gates capture `Date.now` when they are created, so the fake
    // clock has to be installed before the module is evaluated.
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await import('../src/index.js');
      const { startHeartbeat } = await import('@squad/shared-config');
      await vi.waitFor(() => expect(startHeartbeat).toHaveBeenCalled());
      const options = vi.mocked(startHeartbeat).mock.calls.at(-1)?.[0];

      expect(options?.name).toBe('log-ingest');
      expect(options?.shouldPublish?.()).toBe(true);

      vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      expect(options?.shouldPublish?.()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
