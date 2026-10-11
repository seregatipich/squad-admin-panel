import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const SERVER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
}));
const relayOutboxMock = vi.hoisted(() => vi.fn());
const syncMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ state: 'in_sync', groupsCount: 0, adminsCount: 0 }),
);
let releaseStalledRelay: (() => void) | undefined;
const bridgeCloseMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

let selectedServers: Array<{ id: string }> = [];

const selectMock = vi.fn().mockReturnValue({
  from: vi.fn().mockReturnValue({
    where: vi.fn().mockImplementation(() => Promise.resolve(selectedServers)),
  }),
});

vi.mock('@squad/db', () => ({
  createDatabaseClient: vi.fn(() => ({
    select: selectMock,
  })),
  getAdminsCfgSyncOutboxState: vi.fn(),
  markAdminsCfgSyncApplied: vi.fn(),
  markAdminsCfgSyncFailed: vi.fn(),
  relayAdminsCfgSyncOutbox: relayOutboxMock,
  servers: { id: 'id', deletedAt: 'deletedAt' },
}));

const redisMock = vi.hoisted(() => ({
  xgroup: vi.fn().mockResolvedValue('OK'),
  xreadgroup: vi
    .fn()
    .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(null), 50))),
}));

vi.mock('ioredis', () => ({
  default: vi.fn(() => ({
    duplicate: vi.fn(() => ({
      on: vi.fn(),
      quit: vi.fn().mockReturnValue(Promise.resolve('OK')),
      xreadgroup: redisMock.xreadgroup,
    })),
    on: vi.fn(),
    quit: vi.fn().mockReturnValue(Promise.resolve('OK')),
    xgroup: redisMock.xgroup,
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    xack: vi.fn().mockResolvedValue(1),
    eval: vi.fn().mockResolvedValue([1, 1]),
  })),
}));

vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(() => ({
    connect: vi.fn().mockResolvedValue(undefined),
    close: bridgeCloseMock,
    fileRead: vi.fn().mockResolvedValue({ content: '' }),
    fileAtomicWrite: vi.fn().mockResolvedValue({ written: true }),
  })),
}));

vi.mock('@squad/shared-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@squad/shared-config')>();
  return {
    ...actual,
    redisSinkStream: vi.fn(() => ({ write: vi.fn() })),
    startHeartbeat: vi.fn(() => vi.fn()),
    // Consumed by src/config-drift.ts (CFG-2 #64); the sweep itself only runs on
    // its interval (default 5 min), so it never fires within this test's window.
    ALLOWED_CONFIG_FILES: ['Admins.cfg', 'LayerRotation.cfg', 'License.cfg', 'Server.cfg'],
    PANEL_CONFIGS_ROOT: '/var/lib/squad-panel/configs',
  };
});

vi.mock('drizzle-orm', () => ({
  and: vi.fn(() => ({})),
  eq: vi.fn(() => ({})),
  isNull: vi.fn(() => ({})),
  sql: vi.fn(() => ({})),
}));

vi.mock('pino', () => {
  const pinoFn = vi.fn(() => mockLogger);
  (pinoFn as unknown as Record<string, unknown>).multistream = vi.fn(() => ({}));
  return { default: pinoFn, multistream: vi.fn(() => ({})) };
});

vi.mock('../src/syncer.js', () => ({
  syncServerAdminsCfg: syncMock,
  withAdminsCfgSyncLease: vi.fn(async (ctx, serverId, work) =>
    work({
      db: ctx.db,
      sync: (opts: unknown) => syncMock(ctx, serverId, opts),
    }),
  ),
}));

let exitSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  relayOutboxMock.mockResolvedValueOnce({ relayed: 0 }).mockImplementation(
    () =>
      new Promise<{ relayed: number }>((resolve) => {
        releaseStalledRelay = () => resolve({ relayed: 0 });
      }),
  );
  selectedServers = [{ id: SERVER_ID }];
  process.env.DATABASE_URL = 'postgres://localhost/test';
  process.env.REDIS_URL = 'redis://localhost:6379/15';
  process.env.PANEL_BRIDGE_SOCKET = '/tmp/fake.sock';
  process.env.ADMINS_CFG_DRIFT_INTERVAL_MS = '10';
  process.env.ADMINS_CFG_RELAY_INTERVAL_MS = '10';
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
});

afterAll(async () => {
  releaseStalledRelay?.();
  process.emit('SIGTERM', 'SIGTERM');
  await new Promise((r) => setTimeout(r, 20));
  exitSpy.mockRestore();
  process.removeAllListeners('SIGTERM');
  process.removeAllListeners('SIGINT');
  delete process.env.ADMINS_CFG_DRIFT_INTERVAL_MS;
  delete process.env.ADMINS_CFG_RELAY_INTERVAL_MS;
});

describe('config-sync index.ts', () => {
  it('is importable and calls syncer on import', async () => {
    const { syncServerAdminsCfg } = await import('../src/syncer.js');
    await import('../src/index.js');
    await new Promise((r) => setTimeout(r, 100));
    expect(syncServerAdminsCfg).toBeDefined();
    expect(typeof syncServerAdminsCfg).toBe('function');
  });

  it('logs passive drift as awaiting force-sync', async () => {
    const { syncServerAdminsCfg } = await import('../src/syncer.js');
    vi.mocked(syncServerAdminsCfg).mockResolvedValueOnce({
      state: 'drift',
      serverId: SERVER_ID,
      expectedHash: 'expected',
      actualHash: 'actual',
      groupsCount: 0,
      adminsCount: 0,
    });

    await new Promise((r) => setTimeout(r, 30));

    expect(mockLogger.warn).toHaveBeenCalledWith(
      { serverId: SERVER_ID, expected: 'expected', actual: 'actual' },
      'admins.cfg drift detected — awaiting force-sync',
    );
  });

  it('keeps relay interval single-flight while Redis delivery is stalled', async () => {
    await new Promise((r) => setTimeout(r, 80));
    expect(relayOutboxMock).toHaveBeenCalledTimes(2);
  });

  it('refreshes the server list immediately on a NOGROUP xreadgroup error (SYNC-5)', async () => {
    // A destroyed per-server stream/group (server soft-deleted) makes the
    // multiplexed XREADGROUP reject NOGROUP for the whole batch. The worker
    // must re-query the server list at once and resume, not stall.
    const selectCallsBefore = selectMock.mock.calls.length;
    redisMock.xreadgroup.mockImplementationOnce(() =>
      Promise.reject(new Error("NOGROUP No such key 'events:admins-cfg-sync:x' or consumer group")),
    );

    await new Promise((r) => setTimeout(r, 200));

    // refreshServerList() re-queried the DB in direct response to the NOGROUP.
    expect(selectMock.mock.calls.length).toBeGreaterThan(selectCallsBefore);

    // The run loop resumes polling after its 1 s NOGROUP pause (#873) — the
    // read recovered rather than stalling.
    const readsAfter = redisMock.xreadgroup.mock.calls.length;
    await new Promise((r) => setTimeout(r, 1_200));
    expect(redisMock.xreadgroup.mock.calls.length).toBeGreaterThan(readsAfter);
  });

  it('re-creates the lost group of a still-active server and pauses instead of spinning (#873)', async () => {
    // Redis lost the group (or the whole stream) of a server that is still
    // active: the refreshed server list is unchanged, so only an explicit
    // re-create brings the reads back.
    const defaultRead = redisMock.xreadgroup.getMockImplementation();
    redisMock.xreadgroup.mockImplementation(() =>
      Promise.reject(new Error(`NOGROUP No such key 'events:admins-cfg-sync:${SERVER_ID}'`)),
    );
    const groupCallsBefore = redisMock.xgroup.mock.calls.length;
    const readsBefore = redisMock.xreadgroup.mock.calls.length;

    await new Promise((r) => setTimeout(r, 1_500));
    const readsDuringOutage = redisMock.xreadgroup.mock.calls.length - readsBefore;
    redisMock.xreadgroup.mockImplementation(defaultRead as never);

    expect(redisMock.xgroup.mock.calls.slice(groupCallsBefore)).toContainEqual([
      'CREATE',
      `events:admins-cfg-sync:${SERVER_ID}`,
      'config-sync',
      '0',
      'MKSTREAM',
    ]);
    expect(readsDuringOutage).toBeLessThanOrEqual(2);
  });

  it('waits for an in-flight drift sweep before closing the bridge on shutdown', async () => {
    let releaseSweep: (() => void) | undefined;
    const sweepStarted = new Promise<void>((started) => {
      syncMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            started();
            releaseSweep = () => resolve({ state: 'in_sync', groupsCount: 0, adminsCount: 0 });
          }),
      );
    });
    await sweepStarted;
    releaseStalledRelay?.();

    process.emit('SIGTERM', 'SIGTERM');
    await new Promise((r) => setTimeout(r, 100));
    expect(bridgeCloseMock).not.toHaveBeenCalled();

    releaseSweep?.();
    await new Promise((r) => setTimeout(r, 50));
    expect(bridgeCloseMock).toHaveBeenCalledOnce();
  });
});
