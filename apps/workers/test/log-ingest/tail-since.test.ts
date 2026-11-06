import { describe, expect, it, vi } from 'vitest';
import { tailContainerLogs } from '../../src/log-ingest/tail.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const SQUAD_LINE = '[2026.10.29-10.00.01:100][1]LogSquad: a line';

interface Run {
  dials: unknown[];
  lines: Array<[string, string | undefined]>;
  gaps: Array<{ cursor: string; firstLineAt: string }>;
}

function run(data: string, since?: string): Promise<Run> {
  const result: Run = { dials: [], lines: [], gaps: [] };
  return new Promise((resolve) => {
    tailContainerLogs({
      openBridge: () =>
        ({
          containerLogsFollow: async (params: unknown, cb: (frame: object) => void) => {
            result.dials.push(params);
            cb({ stream: 'stdout', data });
          },
          close: async () => undefined,
        }) as never,
      name: 'squad-since',
      log,
      since,
      onLine: (line, dockerTs) => result.lines.push([line, dockerTs]),
      onGap: (gap) => result.gaps.push(gap),
      onStopped: () => resolve(result),
    });
  });
}

describe('container tail resume cursor', () => {
  it('dials the last 100 lines without since when there is no cursor', async () => {
    const { dials, gaps } = await run(`2026-10-29T10:00:01.1Z ${SQUAD_LINE}\n`);
    expect(dials).toEqual([{ name: 'squad-since', tail: 100 }]);
    expect(gaps).toEqual([]);
  });

  it('hands the Docker timestamp of a UTC line to onLine, and none for an offset or missing one', async () => {
    const { lines } = await run(
      `2026-10-29T10:00:01.1Z ${SQUAD_LINE}\n2026-10-29T13:00:02+03:00 ${SQUAD_LINE}\n${SQUAD_LINE}\n`,
    );
    expect(lines).toEqual([
      [SQUAD_LINE, '2026-10-29T10:00:01.1Z'],
      [SQUAD_LINE, undefined],
      [SQUAD_LINE, undefined],
    ]);
  });

  it('dials 5000 lines since ten minutes before the cursor', async () => {
    const { dials } = await run('', '2026-10-29T10:00:01.1Z');
    expect(dials).toEqual([
      { name: 'squad-since', tail: 5000, since: '2026-10-29T09:50:01.100000000Z' },
    ]);
  });

  it('skips the replayed cursor line without a gap, comparing trimmed fractions as numbers', async () => {
    const { lines, gaps } = await run(
      `2026-10-29T10:00:01.100000000Z ${SQUAD_LINE}\n2026-10-29T10:00:01.15Z next\n`,
      '2026-10-29T10:00:01.1Z',
    );
    expect(lines).toEqual([['next', '2026-10-29T10:00:01.15Z']]);
    expect(gaps).toEqual([]);
  });

  it('reports one gap when the first timestamped line is later than the cursor, and keeps the line', async () => {
    const { lines, gaps } = await run(
      `${SQUAD_LINE}\n2026-10-29T10:00:02.5Z first\n2026-10-29T10:00:03Z second\n`,
      '2026-10-29T10:00:01.1Z',
    );
    expect(gaps).toEqual([
      { cursor: '2026-10-29T10:00:01.1Z', firstLineAt: '2026-10-29T10:00:02.5Z' },
    ]);
    expect(lines.map(([line]) => line)).toEqual([SQUAD_LINE, 'first', 'second']);
  });

  it('drops lines older than the cursor and reports no gap when the bridge ignored since', async () => {
    const { lines, gaps } = await run(
      '2026-10-29T10:00:00.5Z old one\n2026-10-29T10:00:00.9Z old two\n2026-10-29T10:00:03Z fresh\n',
      '2026-10-29T10:00:01.1Z',
    );
    expect(gaps).toEqual([]);
    expect(lines).toEqual([['fresh', '2026-10-29T10:00:03Z']]);
  });

  it('skips the cursor line after older lines without a gap', async () => {
    const { lines, gaps } = await run(
      '2026-10-29T10:00:00.5Z old\n2026-10-29T10:00:01.1Z cursor\n2026-10-29T10:00:02Z next\n',
      '2026-10-29T10:00:01.1Z',
    );
    expect(gaps).toEqual([]);
    expect(lines.map(([line]) => line)).toEqual(['next']);
  });

  it('hands the bridge error code of a refused follow to onStopped', async () => {
    const stopped = await new Promise((resolve) => {
      tailContainerLogs({
        openBridge: () =>
          ({
            containerLogsFollow: async () => {
              throw Object.assign(new Error('bad since'), { code: 'invalid_args' });
            },
            close: async () => undefined,
          }) as never,
        name: 'squad-since',
        log,
        since: '2026-10-29T10:00:01.1Z',
        onLine: () => undefined,
        onStopped: resolve,
      });
    });
    expect(stopped).toEqual({ reason: 'stream-error', error: 'bad since', code: 'invalid_args' });
  });
});
