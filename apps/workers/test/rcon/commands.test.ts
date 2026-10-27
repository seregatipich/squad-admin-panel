import {
  RCON_COMMAND_GROUP,
  rconCommandDoneKey,
  rconCommandResultKey,
  rconCommandStream,
} from '@squad/shared-types';
import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { buildOperatorCommand, RconCommandQueue } from '../../src/rcon/commands.js';

function commandRequest(overrides: Record<string, unknown> = {}) {
  return {
    request_id: 'req-1',
    command: 'AdminBroadcast',
    args: ['Server restart in 15 seconds'],
    enqueued_at: '2026-07-07T12:00:00.000Z',
    ...overrides,
  };
}

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as never;
}

function makeRedis(
  entries: Array<[string, string[]]> | null,
  claimedEntries: Array<[string, string[]]> = [],
  existingResults: Record<string, string> = {},
) {
  return {
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi
      .fn()
      .mockResolvedValueOnce(entries ? [[rconCommandStream('srv-1'), entries]] : null),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', claimedEntries, []]),
    get: vi.fn((key: string) => Promise.resolve(existingResults[key] ?? null)),
    set: vi.fn().mockResolvedValue('OK'),
    xack: vi.fn().mockResolvedValue(1),
  } as unknown as Redis & {
    xgroup: ReturnType<typeof vi.fn>;
    xreadgroup: ReturnType<typeof vi.fn>;
    xautoclaim: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    xack: ReturnType<typeof vi.fn>;
  };
}

describe('buildOperatorCommand', () => {
  it.each(['AdminWarn', 'AdminKick'])('rejects a whitespace-bearing %s target', (command) => {
    expect(() =>
      buildOperatorCommand(commandRequest({ command, args: ['Bob Smith', 'reason'] })),
    ).toThrow(/must not contain whitespace/);
  });

  it('rejects a whitespace-bearing AdminBan target', () => {
    expect(() =>
      buildOperatorCommand(commandRequest({ command: 'AdminBan', args: ['Bob Smith', '0', 'r'] })),
    ).toThrow(/must not contain whitespace/);
  });

  it('builds only the whitelisted operator commands', () => {
    expect(buildOperatorCommand(commandRequest())).toBe(
      'AdminBroadcast Server restart in 15 seconds',
    );
    expect(buildOperatorCommand(commandRequest({ command: 'AdminEndMatch', args: [] }))).toBe(
      'AdminEndMatch',
    );
    expect(
      buildOperatorCommand(commandRequest({ command: 'AdminReloadServerConfig', args: [] })),
    ).toBe('AdminReloadServerConfig');
    expect(
      buildOperatorCommand(
        commandRequest({
          command: 'AdminWarn',
          args: ['76561198000000123', 'Please stop teamkilling'],
        }),
      ),
    ).toBe('AdminWarn 76561198000000123 Please stop teamkilling');
    expect(
      buildOperatorCommand(
        commandRequest({
          command: 'AdminKick',
          args: ['76561198000000123', 'Banned nickname'],
        }),
      ),
    ).toBe('AdminKick 76561198000000123 Banned nickname');
    expect(
      buildOperatorCommand(
        commandRequest({
          command: 'AdminBan',
          args: ['76561198000000123', '0', 'Cheating'],
        }),
      ),
    ).toBe('AdminBan 76561198000000123 0 Cheating');
    expect(
      buildOperatorCommand(
        commandRequest({
          command: 'AdminBan',
          args: ['76561198000000123', '3d', 'Toxic behavior'],
        }),
      ),
    ).toBe('AdminBan 76561198000000123 3d Toxic behavior');
  });

  it('rejects unsupported commands and unsafe broadcast text', () => {
    expect(() => buildOperatorCommand(commandRequest({ command: 'AdminNuke' }))).toThrow(
      /unsupported/i,
    );
    expect(() =>
      buildOperatorCommand(commandRequest({ args: ['first line\nsecond line'] })),
    ).toThrow(/unsafe/i);
  });

  it('rejects AdminKick with the wrong argument count', () => {
    expect(() =>
      buildOperatorCommand(commandRequest({ command: 'AdminKick', args: ['target-only'] })),
    ).toThrow(/exactly two arguments/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminKick', args: ['target', 'reason', 'extra'] }),
      ),
    ).toThrow(/exactly two arguments/i);
  });

  it('rejects AdminKick with unsafe target or reason text', () => {
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminKick', args: ['target\nid', 'reason'] }),
      ),
    ).toThrow(/unsafe/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminKick', args: ['target', 'line one\nline two'] }),
      ),
    ).toThrow(/unsafe/i);
    expect(() =>
      buildOperatorCommand(commandRequest({ command: 'AdminKick', args: ['', 'reason'] })),
    ).toThrow(/is required/i);
  });

  it('rejects AdminWarn with the wrong argument count', () => {
    expect(() =>
      buildOperatorCommand(commandRequest({ command: 'AdminWarn', args: ['target-only'] })),
    ).toThrow(/exactly two arguments/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminWarn', args: ['target', 'msg', 'extra'] }),
      ),
    ).toThrow(/exactly two arguments/i);
  });

  it('rejects AdminWarn with unsafe target or message text', () => {
    expect(() =>
      buildOperatorCommand(commandRequest({ command: 'AdminWarn', args: ['target\nid', 'hello'] })),
    ).toThrow(/unsafe/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminWarn', args: ['target', 'line one\nline two'] }),
      ),
    ).toThrow(/unsafe/i);
    expect(() =>
      buildOperatorCommand(commandRequest({ command: 'AdminWarn', args: ['', 'hello'] })),
    ).toThrow(/is required/i);
  });

  it('rejects AdminBan with the wrong argument count', () => {
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminBan', args: ['76561198000000123', '0'] }),
      ),
    ).toThrow(/exactly three arguments/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({
          command: 'AdminBan',
          args: ['76561198000000123', '0', 'reason', 'extra'],
        }),
      ),
    ).toThrow(/exactly three arguments/i);
  });

  it('rejects AdminBan with an invalid ban length', () => {
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminBan', args: ['76561198000000123', 'abc', 'reason'] }),
      ),
    ).toThrow(/invalid AdminBan length/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminBan', args: ['76561198000000123', '-1', 'reason'] }),
      ),
    ).toThrow(/invalid AdminBan length/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminBan', args: ['76561198000000123', '1 d', 'reason'] }),
      ),
    ).toThrow(/invalid AdminBan length/i);
  });

  it('rejects AdminBan with unsafe target or reason text', () => {
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminBan', args: ['target\nid', '0', 'reason'] }),
      ),
    ).toThrow(/unsafe/i);
    expect(() =>
      buildOperatorCommand(
        commandRequest({ command: 'AdminBan', args: ['target', '0', 'line one\nline two'] }),
      ),
    ).toThrow(/unsafe/i);
  });

  it.each(['AdminChangeLayer', 'AdminSetNextLayer'] as const)(
    '%s passes a Squad layer id through verbatim, including digits, underscores and hyphens',
    (command) => {
      for (const layerId of ['Kohat_RAAS_v2', 'AlBasrah_AAS_v3_CL', 'JensensRange_ADF-PLAAGF']) {
        expect(buildOperatorCommand(commandRequest({ command, args: [layerId] }))).toBe(
          `${command} ${layerId}`,
        );
      }
    },
  );

  it.each(['AdminChangeLayer', 'AdminSetNextLayer'] as const)(
    '%s rejects a display name or any character a layer id never contains',
    (command) => {
      const spaced = 'Yehorivka_RAAS_v11'.replaceAll('_', ' ');
      for (const displayName of [spaced, "Fool'sRoad_AAS_v1", 'Kohat.RAAS']) {
        expect(() =>
          buildOperatorCommand(commandRequest({ command, args: [displayName] })),
        ).toThrow(/unsafe layer name/i);
      }
    },
  );

  it.each(['AdminChangeLayer', 'AdminSetNextLayer'] as const)(
    '%s rejects zero or multiple arguments',
    (command) => {
      expect(() => buildOperatorCommand(commandRequest({ command, args: [] }))).toThrow(
        /exactly one layer argument/i,
      );
      expect(() =>
        buildOperatorCommand(commandRequest({ command, args: ['Yehorivka_RAAS_v1', 'extra'] })),
      ).toThrow(/exactly one layer argument/i);
    },
  );

  it.each(['AdminChangeLayer', 'AdminSetNextLayer'] as const)(
    '%s rejects an empty layer name',
    (command) => {
      expect(() => buildOperatorCommand(commandRequest({ command, args: [''] }))).toThrow(
        /is required/i,
      );
      expect(() => buildOperatorCommand(commandRequest({ command, args: ['   '] }))).toThrow(
        /is required/i,
      );
    },
  );

  it.each(['AdminChangeLayer', 'AdminSetNextLayer'] as const)(
    '%s rejects CR/LF/NUL and command-injection-style layer names',
    (command) => {
      expect(() =>
        buildOperatorCommand(commandRequest({ command, args: ['Yehorivka\nAdminBroadcast x'] })),
      ).toThrow(/unsafe/i);
      expect(() =>
        buildOperatorCommand(commandRequest({ command, args: ['Yehorivka\rRAAS'] })),
      ).toThrow(/unsafe/i);
      expect(() =>
        buildOperatorCommand(commandRequest({ command, args: ['Yehorivka\0RAAS'] })),
      ).toThrow(/unsafe/i);
      expect(() =>
        buildOperatorCommand(commandRequest({ command, args: ['x; AdminBroadcast y'] })),
      ).toThrow(/unsafe/i);
    },
  );

  it.each(['AdminChangeLayer', 'AdminSetNextLayer'] as const)(
    '%s rejects a layer name over 128 characters',
    (command) => {
      expect(() =>
        buildOperatorCommand(commandRequest({ command, args: ['A'.repeat(129)] })),
      ).toThrow(/exceeds 128 characters/i);
    },
  );
});

describe('RconCommandQueue', () => {
  it('creates the consumer group from the beginning of the stream', async () => {
    const redis = makeRedis(null);
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute: vi.fn(),
    });

    await queue.ensureGroup();

    expect(redis.xgroup).toHaveBeenCalledWith(
      'CREATE',
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '0',
      'MKSTREAM',
    );
  });

  it('swallows BUSYGROUP when the consumer group already exists', async () => {
    const redis = makeRedis(null);
    redis.xgroup.mockRejectedValueOnce(new Error('BUSYGROUP Consumer Group name already exists'));
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute: vi.fn(),
    });

    await expect(queue.ensureGroup()).resolves.toBeUndefined();
  });

  it('executes one stream command, stores the result and acknowledges the entry', async () => {
    const redis = makeRedis([['1700-0', ['request', JSON.stringify(commandRequest())]]]);
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      consumerName: 'test-consumer',
    });

    const processed = await queue.processOnce();

    expect(processed).toBe(1);
    expect(redis.xreadgroup).toHaveBeenCalledWith(
      'GROUP',
      RCON_COMMAND_GROUP,
      'test-consumer',
      'COUNT',
      '10',
      'BLOCK',
      '1',
      'STREAMS',
      rconCommandStream('srv-1'),
      '>',
    );
    expect(execute).toHaveBeenCalledWith(
      'AdminBroadcast Server restart in 15 seconds',
      expect.objectContaining({ requestId: 'req-1' }),
    );
    expect(redis.set).toHaveBeenCalledWith(
      rconCommandResultKey('req-1'),
      expect.stringContaining('"ok":true'),
      'EX',
      120,
    );
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-0',
    );
  });

  it('acknowledges without a failure result when only the result write fails after execution', async () => {
    const redis = makeRedis([['1700-9', ['request', JSON.stringify(commandRequest())]]]);
    redis.set.mockImplementation((key: string) =>
      key === rconCommandResultKey('req-1')
        ? Promise.reject(new Error('redis write failed'))
        : Promise.resolve('OK'),
    );
    const execute = vi.fn().mockResolvedValue('done');
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).toHaveBeenCalledOnce();
    expect(redis.set).toHaveBeenCalledTimes(2); // done-marker claim, then the failed result write
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-9',
    );
  });

  it('reuses one consumer name per server across queue instances', async () => {
    const consumers = new Set<string>();
    for (let i = 0; i < 2; i++) {
      const redis = makeRedis(null);
      const queue = new RconCommandQueue({
        redis,
        log: makeLogger(),
        serverId: 'srv-1',
        execute: vi.fn(),
        blockMs: 1,
      });
      await queue.processOnce();
      consumers.add(redis.xreadgroup.mock.calls[0]![2] as string);
    }
    expect(consumers.size).toBe(1);
  });

  it('stores a failed result and acknowledges when RCON execution throws', async () => {
    const redis = makeRedis([['1700-1', ['request', JSON.stringify(commandRequest())]]]);
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute: vi.fn().mockRejectedValue(new Error('rcon exec timeout')),
      blockMs: 1,
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    const stored = JSON.parse(
      String(redis.set.mock.calls.find((call) => call[0] === rconCommandResultKey('req-1'))?.[1]),
    );
    expect(stored).toMatchObject({
      ok: false,
      server_id: 'srv-1',
      request_id: 'req-1',
      error: 'rcon exec timeout',
    });
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-1',
    );
  });

  it('drops a request past its deadline without executing it (#36 findings 1337/39)', async () => {
    const redis = makeRedis([
      [
        '1700-5',
        [
          'request',
          JSON.stringify(
            commandRequest({ command: 'AdminBan', args: ['76561198000000001', '0', 'x'] }),
          ),
          'deadline_at',
          new Date(Date.parse('2026-07-07T12:00:05.000Z') - 1_000).toISOString(),
        ],
      ],
    ]);
    const execute = vi.fn().mockResolvedValue('Banned');
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).not.toHaveBeenCalled();
    const stored = JSON.parse(String(redis.set.mock.calls[0]?.[1]));
    expect(stored).toMatchObject({ ok: false, request_id: 'req-1', error: 'expired' });
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-5',
    );
  });

  it('drops an expired request reclaimed after a restart', async () => {
    const redis = makeRedis(null, [
      [
        '1700-6',
        [
          'request',
          JSON.stringify(commandRequest()),
          'deadline_at',
          new Date(Date.parse('2026-07-07T12:00:05.000Z') - 60_000).toISOString(),
        ],
      ],
    ]);
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
    });

    await expect(queue.reclaimPendingOnce()).resolves.toBe(1);
    expect(execute).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-6',
    );
  });

  it('executes a request whose deadline is still ahead, or that carries none', async () => {
    const redis = makeRedis([
      [
        '1700-7',
        [
          'request',
          JSON.stringify(commandRequest()),
          'deadline_at',
          new Date(Date.parse('2026-07-07T12:00:05.000Z') + 60_000).toISOString(),
        ],
      ],
      ['1700-8', ['request', JSON.stringify(commandRequest({ request_id: 'req-2' }))]],
    ]);
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
    });

    await expect(queue.processOnce()).resolves.toBe(2);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed operator commands with a result instead of executing them', async () => {
    const redis = makeRedis([
      ['1700-2', ['request', JSON.stringify(commandRequest({ command: 'AdminNuke' }))]],
    ]);
    const execute = vi.fn();
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).not.toHaveBeenCalled();
    const stored = JSON.parse(
      String(redis.set.mock.calls.find((call) => call[0] === rconCommandResultKey('req-1'))?.[1]),
    );
    expect(stored.ok).toBe(false);
    expect(stored.error).toMatch(/unsupported/i);
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-2',
    );
  });

  it('reclaims idle pending entries and processes them through the same executor', async () => {
    const redis = makeRedis(null, [
      [
        '1700-9',
        [
          'request',
          JSON.stringify(commandRequest({ request_id: 'req-claim', args: ['Reclaimed'] })),
        ],
      ],
    ]);
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      consumerName: 'consumer-b',
      reclaimMinIdleMs: 60_000,
    });

    const processed = await queue.reclaimPendingOnce();

    expect(processed).toBe(1);
    expect(redis.xautoclaim).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      'consumer-b',
      60_000,
      '0-0',
      'COUNT',
      '10',
    );
    expect(execute).toHaveBeenCalledWith(
      'AdminBroadcast Reclaimed',
      expect.objectContaining({ requestId: 'req-claim' }),
    );
    expect(redis.set).toHaveBeenCalledWith(
      rconCommandResultKey('req-claim'),
      expect.stringContaining('"ok":true'),
      'EX',
      120,
    );
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-9',
    );
  });

  it('acknowledges claimed entries without executing again when the result already exists', async () => {
    const existingResult = JSON.stringify({
      ok: true,
      server_id: 'srv-1',
      request_id: 'req-done',
      command: 'AdminEndMatch',
      response: '',
      completed_at: '2026-07-07T12:00:01.000Z',
      duration_ms: 12,
    });
    const redis = makeRedis(
      null,
      [
        [
          '1700-10',
          [
            'request',
            JSON.stringify(commandRequest({ request_id: 'req-done', command: 'AdminEndMatch' })),
          ],
        ],
      ],
      { [rconCommandResultKey('req-done')]: existingResult },
    );
    const execute = vi.fn();
    const queue = new RconCommandQueue({
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      consumerName: 'consumer-b',
    });

    await expect(queue.reclaimPendingOnce()).resolves.toBe(1);

    expect(execute).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-10',
    );
  });

  it('drops a command older than the staleness threshold instead of executing it late (#1293, #968)', async () => {
    const redis = makeRedis([
      [
        '1700-20',
        ['request', JSON.stringify(commandRequest({ enqueued_at: '2026-07-07T11:00:00.000Z' }))],
      ],
    ]);
    const execute = vi.fn();
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      maxCommandAgeMs: 45_000,
      now: () => Date.parse('2026-07-07T12:00:00.000Z'), // an hour after enqueued_at
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).not.toHaveBeenCalled();
    const stored = JSON.parse(String(redis.set.mock.calls[0]?.[1]));
    expect(stored).toMatchObject({ ok: false, request_id: 'req-1', error: 'stale' });
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-20',
    );
  });

  it('reports every command that never reached the game through onNotSent (#192)', async () => {
    const deadline = new Date(Date.parse('2026-07-07T12:00:05.000Z') - 1_000).toISOString();
    const redis = makeRedis([
      [
        '1700-30',
        [
          'request',
          JSON.stringify(
            commandRequest({ request_id: 'stale-1', enqueued_at: '2026-07-07T11:00:00.000Z' }),
          ),
        ],
      ],
      [
        '1700-31',
        [
          'request',
          JSON.stringify(commandRequest({ request_id: 'expired-1' })),
          'deadline_at',
          deadline,
        ],
      ],
      ['1700-32', ['request', JSON.stringify(commandRequest({ request_id: 'offline-1' }))]],
      ['1700-33', ['request', JSON.stringify(commandRequest({ request_id: 'timeout-1' }))]],
    ]);
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error('rcon not connected'))
      .mockRejectedValueOnce(new Error('rcon exec timeout: AdminBroadcast hi'));
    const onNotSent = vi.fn();
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      onNotSent,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await queue.processOnce();

    expect(onNotSent.mock.calls.map(([info]) => [info.requestId, info.reason])).toEqual([
      ['stale-1', 'stale'],
      ['expired-1', 'expired'],
      ['offline-1', 'not_connected'],
    ]);
  });

  it('keeps processing when the onNotSent hook throws', async () => {
    const redis = makeRedis([
      [
        '1700-34',
        ['request', JSON.stringify(commandRequest({ enqueued_at: '2026-07-07T11:00:00.000Z' }))],
      ],
    ]);
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute: vi.fn(),
      blockMs: 1,
      onNotSent: () => {
        throw new Error('diag down');
      },
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await expect(queue.processOnce()).resolves.toBe(1);
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-34',
    );
  });

  it('falls back to the stream entry id timestamp when enqueued_at is absent', async () => {
    const request: Record<string, unknown> = commandRequest();
    request.enqueued_at = undefined;
    // Stream id `<ms>-<seq>`: one hour before `now` below.
    const staleStreamId = `${Date.parse('2026-07-07T11:00:00.000Z')}-0`;
    const redis = makeRedis([[staleStreamId, ['request', JSON.stringify(request)]]]);
    const execute = vi.fn();
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      maxCommandAgeMs: 45_000,
      now: () => Date.parse('2026-07-07T12:00:00.000Z'),
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).not.toHaveBeenCalled();
    const stored = JSON.parse(String(redis.set.mock.calls[0]?.[1]));
    expect(stored).toMatchObject({ ok: false, error: 'stale' });
  });

  it('still executes a command comfortably inside the staleness window', async () => {
    const redis = makeRedis([['1700-21', ['request', JSON.stringify(commandRequest())]]]);
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      maxCommandAgeMs: 45_000,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'), // 5s after enqueued_at
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).toHaveBeenCalledWith(
      'AdminBroadcast Server restart in 15 seconds',
      expect.objectContaining({ requestId: 'req-1' }),
    );
  });

  it('writes a long-TTL done marker alongside the result, and reuses it to dedup a redelivery after the ephemeral result key is gone', async () => {
    // Simulates the API's `redis.del(resultKey)` right after it reads the
    // result: the ephemeral key is already gone, but the done marker
    // (never deleted by the API) still remembers the command ran (#1293).
    const doneMarkers: Record<string, string> = {
      [rconCommandDoneKey('req-1')]: '1',
    };
    const redis = makeRedis(
      null,
      [['1700-22', ['request', JSON.stringify(commandRequest())]]],
      doneMarkers,
    );
    const execute = vi.fn();
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await expect(queue.reclaimPendingOnce()).resolves.toBe(1);

    expect(execute).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-22',
    );
  });

  it('writes the done marker on a successful execution, with a TTL the API never clears', async () => {
    const redis = makeRedis([['1700-23', ['request', JSON.stringify(commandRequest())]]]);
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(redis.set).toHaveBeenCalledWith(rconCommandDoneKey('req-1'), '1', 'EX', 24 * 3_600);
  });
  it('claims the done marker with SET NX before executing, so a crash after execute cannot cause a re-run (#969)', async () => {
    const redis = makeRedis([['1700-24', ['request', JSON.stringify(commandRequest())]]]);
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await queue.processOnce();

    const claimIndex = redis.set.mock.calls.findIndex(
      (call) => call[0] === rconCommandDoneKey('req-1') && call.includes('NX'),
    );
    expect(claimIndex).toBeGreaterThanOrEqual(0);
    expect(redis.set.mock.invocationCallOrder[claimIndex]).toBeLessThan(
      execute.mock.invocationCallOrder[0] as number,
    );
  });

  it('skips execution and acknowledges when another delivery already claimed the request id', async () => {
    const redis = makeRedis([['1700-25', ['request', JSON.stringify(commandRequest())]]]);
    redis.set.mockResolvedValue(null);
    const execute = vi.fn();
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith(
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '1700-25',
    );
  });

  it('leaves the entry pending without executing when the claim itself fails', async () => {
    const redis = makeRedis([['1700-26', ['request', JSON.stringify(commandRequest())]]]);
    redis.set.mockRejectedValue(new Error('redis down'));
    const execute = vi.fn();
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await expect(queue.processOnce()).resolves.toBe(0);

    expect(execute).not.toHaveBeenCalled();
    expect(redis.xack).not.toHaveBeenCalled();
  });

  it('keeps working through a batch when one entry fails, leaving only that entry pending', async () => {
    const stream = rconCommandStream('srv-1');
    const redis = makeRedis([
      ['1700-30', ['request', JSON.stringify(commandRequest({ request_id: 'req-bad' }))]],
      ['1700-31', ['request', JSON.stringify(commandRequest({ request_id: 'req-good' }))]],
    ]);
    redis.set.mockRejectedValueOnce(new Error('redis blip'));
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const log = makeLogger() as unknown as { error: ReturnType<typeof vi.fn> };
    const queue = new RconCommandQueue({
      redis,
      log: log as never,
      serverId: 'srv-1',
      execute,
      blockMs: 1,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await expect(queue.processOnce()).resolves.toBe(1);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(redis.xack).toHaveBeenCalledTimes(1);
    expect(redis.xack).toHaveBeenCalledWith(stream, RCON_COMMAND_GROUP, '1700-31');
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ streamId: '1700-30', err: 'redis blip' }),
      expect.stringContaining('left pending'),
    );
  });

  it('keeps working through a reclaimed batch when one entry fails', async () => {
    const redis = makeRedis(null, [
      ['1700-40', ['request', JSON.stringify(commandRequest({ request_id: 'req-bad' }))]],
      ['1700-41', ['request', JSON.stringify(commandRequest({ request_id: 'req-good' }))]],
    ]);
    redis.set.mockRejectedValueOnce(new Error('redis blip'));
    const execute = vi.fn().mockResolvedValue('Broadcast sent');
    const queue = new RconCommandQueue({
      redis,
      log: makeLogger(),
      serverId: 'srv-1',
      execute,
      now: () => Date.parse('2026-07-07T12:00:05.000Z'),
    });

    await expect(queue.reclaimPendingOnce()).resolves.toBe(1);

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('re-creates the consumer group when Redis answers NOGROUP (the stream was deleted)', async () => {
    const redis = makeRedis(null);
    redis.xreadgroup
      .mockReset()
      .mockRejectedValueOnce(new Error('NOGROUP No such key or consumer group'))
      .mockResolvedValue(null);
    const log = makeLogger();
    const queue = new RconCommandQueue({
      redis,
      log,
      serverId: 'srv-1',
      execute: vi.fn(),
      blockMs: 1,
    });

    await queue.start();
    await vi.waitFor(() => expect(redis.xgroup).toHaveBeenCalledTimes(2));
    await queue.stop();

    expect(redis.xgroup).toHaveBeenLastCalledWith(
      'CREATE',
      rconCommandStream('srv-1'),
      RCON_COMMAND_GROUP,
      '0',
      'MKSTREAM',
    );
  });
});

describe('buildOperatorCommand squad actions', () => {
  it.each([
    ['AdminForceTeamChangeById', ['12'], 'AdminForceTeamChangeById 12'],
    ['AdminRemovePlayerFromSquadById', ['0'], 'AdminRemovePlayerFromSquadById 0'],
    ['AdminDisbandSquad', ['2', '14'], 'AdminDisbandSquad 2 14'],
  ])('builds %s', (command, args, expected) => {
    expect(buildOperatorCommand(commandRequest({ command, args }))).toBe(expected);
  });

  it.each([
    ['AdminForceTeamChangeById', []],
    ['AdminForceTeamChangeById', ['1', '2']],
    ['AdminRemovePlayerFromSquadById', []],
    ['AdminDisbandSquad', ['1']],
    ['AdminDisbandSquad', ['1', '2', '3']],
  ])('rejects %s with %j arguments', (command, args) => {
    expect(() => buildOperatorCommand(commandRequest({ command, args }))).toThrow(/exactly/i);
  });

  it.each([
    ['AdminForceTeamChangeById', ['abc']],
    ['AdminForceTeamChangeById', ['1 2']],
    ['AdminForceTeamChangeById', ['-1']],
    ['AdminForceTeamChangeById', ['12345']],
    ['AdminRemovePlayerFromSquadById', ['1;AdminKillServer 1']],
    ['AdminDisbandSquad', ['1', 'abc']],
    ['AdminDisbandSquad', ['1', '2\nAdminEndMatch']],
  ])('rejects %s with the non-numeric argument %j', (command, args) => {
    expect(() => buildOperatorCommand(commandRequest({ command, args }))).toThrow(/whole number/i);
  });

  it.each(['0', '3', 'x', ''])('rejects AdminDisbandSquad for team %j', (team) => {
    expect(() =>
      buildOperatorCommand(commandRequest({ command: 'AdminDisbandSquad', args: [team, '1'] })),
    ).toThrow(/team must be 1 or 2/i);
  });
});
