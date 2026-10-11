import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportBundle, streamBundle } from '../src/lib/log-export.js';

// The per-container log tail waits on a real 1.5 s deadline because a follow
// stream never ends on its own; fake timers let the deadline fire instantly.
// Date stays real so the header timestamp and the 24h metrics window do too.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function makeFakeApp(
  overrides: {
    xrangeByStream?: Record<string, Array<Array<[string, string[]]>>>;
    auditRows?: Array<Record<string, unknown>>;
    containerLogsText?: string;
    bridgeClientError?: Error;
    xrangeError?: Error;
  } = {},
) {
  const callsByStream = new Map<string, number>();

  return {
    redis: {
      xrange: vi.fn(async (stream: string) => {
        if (overrides.xrangeError) throw overrides.xrangeError;
        const streamResults = overrides.xrangeByStream?.[stream];
        if (!streamResults) return [];
        const idx = callsByStream.get(stream) ?? 0;
        callsByStream.set(stream, idx + 1);
        return streamResults[idx] ?? [];
      }),
    },
    db: {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue(overrides.auditRows ?? []),
            }),
          }),
        }),
      }),
    },
    log: { warn: vi.fn() },
    makeBridgeClient: vi.fn(() => {
      if (overrides.bridgeClientError) throw overrides.bridgeClientError;
      // Like the real bridge, a follow stream stays open until its client closes.
      let endFollow: () => void = () => undefined;
      const followEnded = new Promise<void>((resolve) => {
        endFollow = resolve;
      });
      return {
        containerLogsFollow: vi.fn(
          async (_opts: unknown, cb: (frame: { stream: string; data: string }) => void) => {
            if (overrides.containerLogsText) {
              cb({ stream: 'stdout', data: overrides.containerLogsText });
            }
            await followEnded;
          },
        ),
        close: vi.fn(async () => {
          endFollow();
        }),
      };
    }),
  };
}

// Drains the bundle while advancing the fake clock through every tail deadline
// the export schedules; all other awaits in the export are microtasks.
async function collectGenerator(gen: AsyncGenerator<string>): Promise<string> {
  const parts: string[] = [];
  const drained = (async () => {
    for await (const chunk of gen) {
      parts.push(chunk);
    }
  })();
  await vi.runAllTimersAsync();
  await drained;
  return parts.join('');
}

describe('exportBundle', () => {
  it('emits header section with timestamp', async () => {
    const app = makeFakeApp();
    const output = await collectGenerator(exportBundle(app as never, []));
    expect(output).toContain('===== EXPORT panel-logs');
    expect(output).toContain('===== BRIDGE =====');
  });

  it('emits sections for each server (RCON + LOG-INGEST + SQUAD GAME LOGS)', async () => {
    const servers = [
      { id: 'srv-1', display_name: 'Server Alpha' },
      { id: 'srv-2', display_name: 'Server Beta' },
    ];
    const app = makeFakeApp();
    const output = await collectGenerator(exportBundle(app as never, servers));
    expect(output).toContain('RCON server "Server Alpha" (srv-1)');
    expect(output).toContain('RCON server "Server Beta" (srv-2)');
    expect(output).toContain('LOG-INGEST server "Server Alpha" (srv-1)');
    expect(output).toContain('LOG-INGEST server "Server Beta" (srv-2)');
    expect(output).toContain('SQUAD GAME LOGS server "Server Alpha" (srv-1)');
    expect(output).toContain('SQUAD GAME LOGS server "Server Beta" (srv-2)');
  });

  it('emits WORKERS, DEPOT / INSTALL, and API sections', async () => {
    const app = makeFakeApp();
    const output = await collectGenerator(exportBundle(app as never, []));
    expect(output).toContain('===== WORKERS =====');
    expect(output).toContain('===== DEPOT / INSTALL =====');
    expect(output).toContain('===== API =====');
  });

  it('emits HOST METRICS 24h CSV header', async () => {
    const app = makeFakeApp();
    const output = await collectGenerator(exportBundle(app as never, []));
    expect(output).toContain('===== HOST METRICS 24h (CSV) =====');
    expect(output).toContain('ts_iso,cpu_pct,ram_used,disk_used,rx_bps,tx_bps,la1,la5,la15');
  });

  it('formats log entries from redis xrange with correct ISO timestamps', async () => {
    const ts = '1714838400000';
    const app = makeFakeApp({
      xrangeByStream: {
        'panel:logs': [[[`${ts}-0`, ['s', 'B', 'l', 'I', 'm', 'bridge connected']]], []],
      },
    });
    const output = await collectGenerator(exportBundle(app as never, []));
    expect(output).toContain('2024-05-04');
    expect(output).toContain('INF');
    expect(output).toContain('[bridge]');
    expect(output).toContain('bridge connected');
  });

  it('includes audit log rows in the AUDIT section', async () => {
    const auditRows = [
      {
        id: 1n,
        createdAt: new Date('2026-05-04T10:00:00Z'),
        actorKind: 'user',
        actionType: 'server.create',
        targetType: 'server',
        targetId: 'srv-1',
        statusCode: 201,
      },
    ];
    const app = makeFakeApp({ auditRows });
    const output = await collectGenerator(exportBundle(app as never, []));
    expect(output).toContain('===== AUDIT (last 24h) =====');
    expect(output).toContain('user server.create server/srv-1 201');
  });

  it('tails a game server container until the deadline, then closes its bridge client', async () => {
    const servers = [{ id: 'srv-1', display_name: 'Server Alpha' }];
    const app = makeFakeApp({ containerLogsText: 'LogSquad: match started\n' });

    const output = await collectGenerator(exportBundle(app as never, servers));

    const section = output.indexOf('SQUAD GAME LOGS server "Server Alpha" (srv-1)');
    expect(section).toBeGreaterThanOrEqual(0);
    expect(output.indexOf('LogSquad: match started\n')).toBeGreaterThan(section);
    const client = app.makeBridgeClient.mock.results[0]?.value;
    expect(client.containerLogsFollow).toHaveBeenCalledWith(
      { name: 'squad-srv-1', tail: 5000 },
      expect.any(Function),
    );
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it('collects up to three game-server tails at once and keeps the sections in server order', async () => {
    const servers = Array.from({ length: 5 }, (_, index) => ({
      id: `srv-${index}`,
      display_name: `Server ${index}`,
    }));
    const app = makeFakeApp({ containerLogsText: 'LogSquad: tail\n' });
    const parts: string[] = [];
    const drained = (async () => {
      for await (const chunk of exportBundle(app as never, servers)) parts.push(chunk);
    })();

    // No tail deadline has fired yet: three are already running side by side.
    await vi.advanceTimersByTimeAsync(1);
    expect(app.makeBridgeClient).toHaveBeenCalledTimes(3);

    await vi.runAllTimersAsync();
    await drained;
    expect(app.makeBridgeClient).toHaveBeenCalledTimes(5);
    const output = parts.join('');
    const positions = servers.map((s) =>
      output.indexOf(`SQUAD GAME LOGS server "${s.display_name}" (${s.id})`),
    );
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(output.match(/LogSquad: tail/g)).toHaveLength(5);
  });

  it('handles bridge client creation error gracefully', async () => {
    const servers = [{ id: 'srv-err', display_name: 'Broken' }];
    const app = makeFakeApp({ bridgeClientError: new Error('socket unavailable') });
    const output = await collectGenerator(exportBundle(app as never, servers));
    expect(output).toContain('[squad-srv-err: socket unavailable]');
  });

  it('formats host metrics CSV rows from packed arrays', async () => {
    const ts = String(Date.now() - 1000);
    const packed = JSON.stringify([5000, 1073741824, 53687091200, 1000, 2000, 150, 120, 110]);
    const app = makeFakeApp({
      xrangeByStream: {
        'host:metrics': [[[`${ts}-0`, ['v', packed]]]],
      },
    });
    const output = await collectGenerator(exportBundle(app as never, []));
    expect(output).toContain('50.00');
    expect(output).toContain('1073741824');
  });

  it('reads panel:logs in a single pass and buckets entries per section (#36 finding 28)', async () => {
    const servers = [
      { id: 'srv-1', display_name: 'Server Alpha' },
      { id: 'srv-2', display_name: 'Server Beta' },
    ];
    const ts = '1714838400000';
    const app = makeFakeApp({
      xrangeByStream: {
        'panel:logs': [
          [
            [`${ts}-0`, ['s', 'B', 'l', 'I', 'm', 'bridge up']],
            [`${ts}-1`, ['s', 'R', 'l', 'I', 'm', 'rcon beta', 'i', 'srv-2']],
            [`${ts}-2`, ['s', 'R', 'l', 'W', 'm', 'rcon alpha', 'i', 'srv-1']],
            [`${ts}-3`, ['s', 'L', 'l', 'I', 'm', 'ingest alpha', 'i', 'srv-1']],
            [`${ts}-4`, ['s', 'W', 'l', 'I', 'm', 'worker tick']],
            [`${ts}-5`, ['s', 'I', 'l', 'I', 'm', 'install step']],
            [`${ts}-6`, ['s', 'A', 'l', 'E', 'm', 'api boom']],
            [`${ts}-7`, ['s', 'R', 'l', 'I', 'm', 'rcon unknown server', 'i', 'srv-gone']],
          ],
          [],
        ],
      },
    });

    const output = await collectGenerator(exportBundle(app as never, servers));

    const panelLogCalls = app.redis.xrange.mock.calls.filter(([stream]) => stream === 'panel:logs');
    expect(panelLogCalls).toHaveLength(2);
    const between = (from: string, to: string) =>
      output.slice(output.indexOf(from), output.indexOf(to, output.indexOf(from)));
    expect(between('RCON server "Server Alpha"', 'RCON server "Server Beta"')).toContain(
      '[rcon] [Server Alpha] rcon alpha',
    );
    expect(between('RCON server "Server Beta"', 'LOG-INGEST server "Server Alpha"')).toContain(
      '[rcon] [Server Beta] rcon beta',
    );
    expect(
      between('LOG-INGEST server "Server Alpha"', 'LOG-INGEST server "Server Beta"'),
    ).toContain('ingest alpha');
    expect(between('===== WORKERS', '===== DEPOT')).toContain('worker tick');
    expect(between('===== DEPOT / INSTALL', '===== API')).toContain('install step');
    expect(between('===== API', '===== HOST METRICS')).toContain('api boom');
    expect(between('===== BRIDGE', 'RCON server')).toContain('bridge up');
    expect(output).not.toContain('rcon unknown server');
  });

  it('puts config-sync worker lines into the workers section', async () => {
    const ts = '1714838400000';
    const app = makeFakeApp({
      xrangeByStream: {
        'panel:logs': [
          [
            [`${ts}-0`, ['s', 'W', 'l', 'I', 'm', 'worker tick']],
            [`${ts}-1`, ['s', 'C', 'l', 'W', 'm', 'config sync drift']],
          ],
          [],
        ],
      },
    });

    const output = await collectGenerator(exportBundle(app as never, []));

    const workers = output.slice(
      output.indexOf('===== WORKERS'),
      output.indexOf('===== DEPOT', output.indexOf('===== WORKERS')),
    );
    expect(workers).toContain('[config-sync] config sync drift');
    expect(workers).toContain('worker tick');
  });
});

describe('exportBundle filtering', () => {
  const ts = '1714838400000';
  const entries: Array<[string, string[]]> = [
    [`${ts}-0`, ['s', 'B', 'l', 'I', 'm', 'bridge up']],
    [`${ts}-1`, ['s', 'R', 'l', 'W', 'm', 'rcon alpha warn', 'i', 'srv-1']],
    [`${ts}-2`, ['s', 'R', 'l', 'I', 'm', 'rcon beta info', 'i', 'srv-2']],
    [`${ts}-3`, ['s', 'A', 'l', 'E', 'm', 'api boom']],
  ];
  const servers = [
    { id: 'srv-1', display_name: 'Server Alpha' },
    { id: 'srv-2', display_name: 'Server Beta' },
  ];

  it('keeps only the panel:logs entries the filter accepts and still emits every section', async () => {
    const app = makeFakeApp({ xrangeByStream: { 'panel:logs': [entries, []] } });

    const output = await collectGenerator(
      exportBundle(app as never, servers, (entry) => entry.level === 'warn'),
    );

    expect(output).toContain('rcon alpha warn');
    expect(output).not.toContain('bridge up');
    expect(output).not.toContain('rcon beta info');
    expect(output).not.toContain('api boom');
    expect(output).toContain('===== HOST METRICS 24h (CSV) =====');
    expect(output).toContain('===== AUDIT (last 24h) =====');
  });

  it('exports every entry when no filter is given', async () => {
    const app = makeFakeApp({ xrangeByStream: { 'panel:logs': [entries, []] } });

    const output = await collectGenerator(exportBundle(app as never, servers));

    expect(output).toContain('bridge up');
    expect(output).toContain('api boom');
  });
});

describe('streamBundle', () => {
  it('destroys the gzip stream instead of crashing when the export fails (#36 finding 27)', async () => {
    vi.useRealTimers();
    const failure = new Error('redis down');
    const app = makeFakeApp({ xrangeError: failure });
    const gz = streamBundle(app as never, []);

    await expect(
      new Promise((resolve, reject) => {
        gz.on('error', reject);
        gz.on('end', resolve);
        gz.resume();
      }),
    ).rejects.toThrow('redis down');
    expect(app.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure }),
      expect.any(String),
    );
  });
});
