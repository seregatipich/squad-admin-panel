import { randomUUID } from 'node:crypto';
import { createDatabaseClient, serverLogSources, servers } from '@squad/db';
import type { Diag } from '@squad/diag';
import { LOG_SOURCE_ERROR_REASONS } from '@squad/shared-config';
import { eq } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import type { SshTailSource } from '../../src/log-ingest/manager.js';
import { tailSshSource } from '../../src/log-ingest/ssh-source.js';
import { type SshTailParams, tailSshLog } from '../../src/log-ingest/ssh-tail.js';

vi.mock('../../src/log-ingest/ssh-tail.js');

const stopTail = vi.fn();
let tailParams: SshTailParams;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(tailSshLog).mockImplementation((params) => {
    tailParams = params;
    return stopTail;
  });
});

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

function makeRedis() {
  return { set: vi.fn().mockResolvedValue('OK'), del: vi.fn().mockResolvedValue(1) };
}

function makeSource(overrides: Partial<SshTailSource> = {}): SshTailSource {
  return {
    kind: 'ssh',
    host: '203.0.113.7',
    port: 2222,
    username: 'squad',
    privateKey: 'PEM',
    logPath: '/opt/squad1/SquadGame/Saved/Logs/SquadGame.log',
    hostKeyFingerprint: null,
    keyVersion: 1,
    ...overrides,
  };
}

function start(overrides: { db?: unknown; source?: SshTailSource } = {}) {
  const diagEmit = vi.fn().mockResolvedValue(undefined);
  const redis = makeRedis();
  const log = makeLogger();
  const onLine = vi.fn();
  const stop = tailSshSource(
    {
      db: (overrides.db ?? {}) as never,
      redis: redis as unknown as Redis,
      log: log as never,
      diag: { emit: diagEmit } as unknown as Diag,
    },
    { serverId: 'srv-1', source: overrides.source ?? makeSource(), onLine },
  );
  return { stop, diagEmit, redis, log, onLine };
}

describe('tailSshSource', () => {
  it('starts the tail with the source parameters and the stored pin', () => {
    const { stop } = start({ source: makeSource({ hostKeyFingerprint: 'SHA256:abc' }) });
    stop();
    expect(tailParams).toMatchObject({
      serverId: 'srv-1',
      host: '203.0.113.7',
      port: 2222,
      username: 'squad',
      privateKey: 'PEM',
      logPath: '/opt/squad1/SquadGame/Saved/Logs/SquadGame.log',
      expectedHostKeyFingerprint: 'SHA256:abc',
    });
  });

  it('hands each line to the worker and counts it in the status key', () => {
    const { onLine, redis, stop } = start();
    tailParams.onLine('a line');
    expect(onLine).toHaveBeenCalledWith('a line');
    tailParams.onStatus?.({ state: 'connected', error: null, hostKeyFingerprint: 'SHA256:x' });
    const written = JSON.parse(redis.set.mock.calls.at(-1)?.[1] as string);
    expect(written).toMatchObject({ state: 'connected', lines: 1 });
    stop();
  });

  it('records the status and emits tail.started when connected', () => {
    const { diagEmit, redis, stop } = start();
    tailParams.onStatus?.({ state: 'connected', error: null, hostKeyFingerprint: 'SHA256:x' });
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining('srv-1'),
      expect.stringContaining('"state":"connected"'),
      'EX',
      expect.any(Number),
    );
    expect(diagEmit).toHaveBeenCalledWith({
      component: 'worker-log-ingest',
      kind: 'tail.started',
      severity: 'info',
      serverId: 'srv-1',
      message: 'ssh tail connected for squad@203.0.113.7:2222',
      payload: { source: 'ssh', host: '203.0.113.7', port: 2222 },
    });
    stop();
  });

  const REFUSED = LOG_SOURCE_ERROR_REASONS.connectionRefused;

  it('emits tail.stopped with the error as a warning when the tail is in error', () => {
    const { diagEmit, stop } = start();
    tailParams.onStatus?.({ state: 'error', error: REFUSED, hostKeyFingerprint: null });
    expect(diagEmit).toHaveBeenCalledWith({
      component: 'worker-log-ingest',
      kind: 'tail.stopped',
      severity: 'warn',
      serverId: 'srv-1',
      message: `ssh tail error for squad@203.0.113.7:2222 (${REFUSED})`,
      payload: { source: 'ssh', host: '203.0.113.7', port: 2222, error: REFUSED },
    });
    stop();
  });

  it('emits one log_ingest.gap warning with the span of the lost lines', () => {
    const { diagEmit, stop } = start();
    tailParams.onGap?.({
      lastLineAt: '2026.10.29-08.00.01:000',
      firstLineAt: '2026.10.29-08.05.00:000',
    });
    expect(diagEmit).toHaveBeenCalledTimes(1);
    expect(diagEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        component: 'worker-log-ingest',
        kind: 'log_ingest.gap',
        severity: 'warn',
        serverId: 'srv-1',
        payload: {
          source: 'ssh',
          host: '203.0.113.7',
          port: 2222,
          last_line_at: '2026.10.29-08.00.01:000',
          first_line_at: '2026.10.29-08.05.00:000',
        },
      }),
    );
    stop();
  });

  it('stops the tail and deletes the status key', () => {
    const { stop, redis } = start();
    stop();
    expect(stopTail).toHaveBeenCalledOnce();
    expect(redis.del).toHaveBeenCalledWith(expect.stringContaining('srv-1'));
  });

  it('logs a warning when the host key pin cannot be written', async () => {
    const failure = new Error('db down');
    const db = {
      update: () => ({
        set: () => ({ where: () => Promise.reject(failure) }),
      }),
    };
    const { log, stop } = start({ db });
    tailParams.onHostKey?.('SHA256:new');
    await vi.waitFor(() =>
      expect(log.warn).toHaveBeenCalledWith(
        { err: 'db down', serverId: 'srv-1' },
        'host key pin failed',
      ),
    );
    stop();
  });
});

describeIfDbAndRedis('tailSshSource host key pin against Postgres', () => {
  const db = createDatabaseClient(process.env.DATABASE_URL as string);
  const serverIds: string[] = [];

  afterAll(async () => {
    for (const id of serverIds) await db.delete(servers).where(eq(servers.id, id));
    await db.$client.end();
  });

  async function createSource(hostKeyFingerprint: string | null) {
    const id = randomUUID();
    serverIds.push(id);
    await db
      .insert(servers)
      .values({ id, displayName: `ssh ${id}`, slug: `ssh-${id}`, status: 'running' });
    await db.insert(serverLogSources).values({
      serverId: id,
      sshHost: '203.0.113.7',
      sshPort: 2222,
      sshUser: 'squad',
      sshPrivateKeyEncrypted: Buffer.from('blob'),
      sshPublicKey: 'ssh-rsa AAAA',
      hostKeyFingerprint,
      logPath: '/opt/squad1/SquadGame/Saved/Logs/SquadGame.log',
    });
    return id;
  }

  async function pinned(serverId: string) {
    const [row] = await db
      .select({ fingerprint: serverLogSources.hostKeyFingerprint })
      .from(serverLogSources)
      .where(eq(serverLogSources.serverId, serverId));
    return row?.fingerprint;
  }

  function startFor(serverId: string, host = '203.0.113.7', port = 2222) {
    return tailSshSource(
      {
        db,
        redis: makeRedis() as unknown as Redis,
        log: makeLogger() as never,
        diag: { emit: vi.fn().mockResolvedValue(undefined) } as unknown as Diag,
      },
      { serverId, source: makeSource({ host, port }), onLine: vi.fn() },
    );
  }

  it('pins the fingerprint presented on first use', async () => {
    const serverId = await createSource(null);
    const stop = startFor(serverId);
    tailParams.onHostKey?.('SHA256:first');
    await vi.waitFor(async () => expect(await pinned(serverId)).toBe('SHA256:first'));
    stop();
  });

  it('never overwrites an existing pin', async () => {
    const serverId = await createSource('SHA256:kept');
    const stop = startFor(serverId);
    tailParams.onHostKey?.('SHA256:other');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await pinned(serverId)).toBe('SHA256:kept');
    stop();
  });

  it('does not pin the key of a host the source no longer points at', async () => {
    const serverId = await createSource(null);
    const stop = startFor(serverId, '198.51.100.9');
    tailParams.onHostKey?.('SHA256:stale');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await pinned(serverId)).toBeNull();
    stop();
  });

  it('does not pin the key of a port the source no longer points at', async () => {
    const serverId = await createSource(null);
    const stop = startFor(serverId, '203.0.113.7', 2200);
    tailParams.onHostKey?.('SHA256:stale-port');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await pinned(serverId)).toBeNull();
    stop();
  });
});
