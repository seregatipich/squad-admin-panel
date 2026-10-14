import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  MANUAL_GROUP,
  MANUAL_STREAM,
  runManualQueueLoop,
} from '../../src/ban-sync/manual-queue.js';
import type { SyncReport } from '../../src/ban-sync/sync-source.js';
import type { DueSource } from '../../src/ban-sync/tick.js';

const silentLog = pino({ enabled: false });

const OK_REPORT: SyncReport = {
  ok: true,
  added: 1,
  updated: 0,
  revoked: 0,
  skipped: 0,
  durationMs: 1,
  bytes: 1,
};

function source(id: string): DueSource {
  return {
    id,
    name: 'RuBans',
    url: 'https://example.com/bans.cfg',
    format: 'squad_bans_cfg',
    authHeaderEncrypted: null,
    parserConfig: {},
    consecutiveFailures: 0,
    lastSyncAt: null,
    pollIntervalMinutes: 15,
  };
}

function job(sourceId: string): string[] {
  return ['job', JSON.stringify({ source_id: sourceId })];
}

/** Serves one XREADGROUP with `entries`, then empty reads. */
function fakeRedis(entries: Array<[string, string[]]> = []) {
  let served = false;
  return {
    xgroup: vi.fn(async (..._args: unknown[]) => 'OK'),
    xack: vi.fn(async (..._args: unknown[]) => 1),
    xautoclaim: vi.fn(
      async (..._args: unknown[]): Promise<[string, Array<[string, string[]]>, string[]]> => [
        '0-0',
        [],
        [],
      ],
    ),
    xpending: vi.fn(async (_stream: string, _group: string, id: string) => [
      [id, 'dead-consumer', 61_000, 1],
    ]),
    xreadgroup: vi.fn(async () => {
      if (served || entries.length === 0) return null;
      served = true;
      return [[MANUAL_STREAM, entries]];
    }),
  };
}

function deps(redis: ReturnType<typeof fakeRedis>) {
  let checks = 0;
  return {
    // biome-ignore lint/suspicious/noExplicitAny: fake exposes only the commands the loop calls
    redis: redis as any,
    consumer: 'test',
    blockMs: 1,
    loadSource: vi.fn(async (id: string): Promise<DueSource | null> => source(id)),
    syncOne: vi.fn(async () => OK_REPORT),
    inFlight: new Set<string>(),
    log: silentLog,
    shouldStop: () => checks++ >= 1,
  };
}

describe('runManualQueueLoop', () => {
  it('syncs the requested source and acks the job', async () => {
    const redis = fakeRedis([['1-0', job('s1')]]);
    const d = deps(redis);
    const onSynced = vi.fn();

    await runManualQueueLoop({ ...d, onSynced });

    expect(d.syncOne).toHaveBeenCalledWith(source('s1'));
    expect(onSynced).toHaveBeenCalledWith(source('s1'), OK_REPORT);
    expect(redis.xack).toHaveBeenCalledWith(MANUAL_STREAM, MANUAL_GROUP, '1-0');
  });

  it('creates its group at the start of the stream, so jobs queued before it existed still run', async () => {
    const redis = fakeRedis();

    await runManualQueueLoop(deps(redis));

    expect(redis.xgroup).toHaveBeenCalledWith(
      'CREATE',
      MANUAL_STREAM,
      MANUAL_GROUP,
      '0',
      'MKSTREAM',
    );
  });

  it('skips a source the scheduled tick is already syncing (#853)', async () => {
    const redis = fakeRedis([['1-0', job('s1')]]);
    const d = deps(redis);
    d.inFlight.add('s1');

    await runManualQueueLoop(d);

    expect(d.syncOne).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith(MANUAL_STREAM, MANUAL_GROUP, '1-0');
    expect(d.inFlight.has('s1')).toBe(true);
  });

  it('acks a job whose source lookup fails and moves on', async () => {
    const redis = fakeRedis([['1-0', job('s1')]]);
    const d = deps(redis);
    d.loadSource.mockRejectedValueOnce(new Error('db down'));

    await runManualQueueLoop(d);

    expect(redis.xack).toHaveBeenCalledWith(MANUAL_STREAM, MANUAL_GROUP, '1-0');
  });

  it('acks malformed jobs and jobs for unknown sources without syncing', async () => {
    const redis = fakeRedis([
      ['1-0', ['other', 'x']],
      ['2-0', ['job', '{not json']],
      ['3-0', ['job', '{}']],
      ['4-0', job('gone')],
    ]);
    const d = deps(redis);
    d.loadSource.mockResolvedValueOnce(null);

    await runManualQueueLoop(d);

    expect(d.syncOne).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['a numeric source_id', { source_id: 7 }],
    ['an empty source_id', { source_id: '' }],
    ['a JSON null', null],
  ])('acks a job with %s without loading or syncing a source', async (_name, payload) => {
    const redis = fakeRedis([['1-0', ['job', JSON.stringify(payload)]]]);
    const d = deps(redis);

    await runManualQueueLoop(d);

    expect(d.loadSource).not.toHaveBeenCalled();
    expect(d.syncOne).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith(MANUAL_STREAM, MANUAL_GROUP, '1-0');
  });

  it('reclaims a job a dead consumer left pending and runs it', async () => {
    const redis = fakeRedis();
    redis.xautoclaim.mockResolvedValueOnce(['0-0', [['1-0', job('s1')]], []]);
    const d = deps(redis);

    await runManualQueueLoop(d);

    expect(redis.xautoclaim).toHaveBeenCalledWith(
      MANUAL_STREAM,
      MANUAL_GROUP,
      'test',
      60_000,
      '0-0',
      'COUNT',
      20,
    );
    expect(d.syncOne).toHaveBeenCalledWith(source('s1'));
  });

  it('acks a replayed job a later sync already satisfied without syncing again', async () => {
    const queued = [
      'job',
      JSON.stringify({ source_id: 's1', enqueued_at: '2026-10-01T10:00:00Z' }),
    ];
    const redis = fakeRedis([['1-0', queued]]);
    const d = deps(redis);
    d.loadSource.mockResolvedValueOnce({
      ...source('s1'),
      lastSyncAt: new Date('2026-10-01T10:05:00Z'),
    });

    await runManualQueueLoop(d);

    expect(d.syncOne).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith(MANUAL_STREAM, MANUAL_GROUP, '1-0');
  });

  it('syncs a job queued after the source last synced', async () => {
    const queued = [
      'job',
      JSON.stringify({ source_id: 's1', enqueued_at: '2026-10-01T10:00:00Z' }),
    ];
    const redis = fakeRedis([['1-0', queued]]);
    const d = deps(redis);
    const stale = { ...source('s1'), lastSyncAt: new Date('2026-10-01T09:00:00Z') };
    d.loadSource.mockResolvedValueOnce(stale);

    await runManualQueueLoop(d);

    expect(d.syncOne).toHaveBeenCalledWith(stale);
  });
});
