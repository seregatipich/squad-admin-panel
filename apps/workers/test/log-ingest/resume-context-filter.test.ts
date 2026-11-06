import { describe, expect, it, vi } from 'vitest';
import { tailContainerLogs } from '../../src/log-ingest/tail.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const CURSOR = '2026-10-29T10:00:01.1Z';

interface Run {
  lines: string[];
  context: string[];
  gaps: Array<{ cursor: string; firstLineAt: string }>;
}

/** Resumes a tail from {@link CURSOR} over one stdout frame of `framed` lines and collects what it hands over. */
function resume(framed: string[]): Promise<Run> {
  const data = framed.map((line) => `${line}\n`).join('');
  const result: Run = { lines: [], context: [], gaps: [] };
  return new Promise((resolve) => {
    tailContainerLogs({
      openBridge: () =>
        ({
          containerLogsFollow: async (_params: unknown, cb: (frame: object) => void) => {
            cb({ stream: 'stdout', data });
          },
          close: async () => undefined,
        }) as never,
      name: 'squad-context',
      log,
      since: CURSOR,
      onLine: (line) => result.lines.push(line),
      onContextLine: (line) => result.context.push(line),
      onGap: (gap) => result.gaps.push(gap),
      onStopped: () => resolve(result),
    });
  });
}

describe('container tail resume context window', () => {
  it('hands the window up to the cursor line to onContextLine and the rest to onLine', async () => {
    const { lines, context, gaps } = await resume([
      '2026-10-29T09:50:01.1Z window start',
      '2026-10-29T09:59:59Z before',
      '2026-10-29T10:00:01.100000000Z cursor',
      '2026-10-29T10:00:02Z after',
      '2026-10-29T10:00:03Z later',
    ]);

    expect(context).toEqual(['window start', 'before', 'cursor']);
    expect(lines).toEqual(['after', 'later']);
    expect(gaps).toEqual([]);
  });

  it('drops lines older than the window, which a bridge that ignored since replays, without a gap', async () => {
    const { lines, context, gaps } = await resume([
      '2026-10-29T09:00:00Z hour old',
      '2026-10-29T09:50:01.099999999Z just outside',
      '2026-10-29T09:55:00Z inside',
      '2026-10-29T10:00:05Z fresh',
    ]);

    expect(context).toEqual(['inside']);
    expect(lines).toEqual(['fresh']);
    expect(gaps).toEqual([]);
  });

  it('reports a gap when the first line comes after the cursor, and no context precedes it', async () => {
    const { lines, context, gaps } = await resume(['2026-10-29T10:00:04Z first']);

    expect(context).toEqual([]);
    expect(lines).toEqual(['first']);
    expect(gaps).toEqual([{ cursor: CURSOR, firstLineAt: '2026-10-29T10:00:04Z' }]);
  });
});
