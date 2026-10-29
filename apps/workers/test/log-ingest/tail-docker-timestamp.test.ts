import { describe, expect, it, vi } from 'vitest';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';
import { tailContainerLogs } from '../../src/log-ingest/tail.js';

// The bridge runs `docker logs --follow --timestamps`, so every frame line starts with Docker's
// RFC 3339 nano timestamp and a space before the Squad line (captured from a stand container).
const SQUAD_LINE =
  '[2026.10.25-22.03.37:115][991]LogSquadOnlineServices: Icmp ping failed, FIcmpEchoResult: 4, Reported Ping: -1.000000';
const DOCKER_LINE = `2026-10-25T22:03:37.152080971Z ${SQUAD_LINE}`;

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

function linesOf(data: string): Promise<string[]> {
  const lines: string[] = [];
  return new Promise((resolve) => {
    tailContainerLogs({
      openBridge: () =>
        ({
          containerLogsFollow: async (_params: unknown, cb: (frame: object) => void) => {
            cb({ stream: 'stdout', data });
          },
          close: async () => undefined,
        }) as never,
      name: 'squad-srv-docker-ts',
      log,
      onLine: (line) => lines.push(line),
      onStopped: () => resolve(lines),
    });
  });
}

describe('container tail and Docker log timestamps', () => {
  it('hands the Squad line without the Docker timestamp, so the parser reads it', async () => {
    const [line] = await linesOf(`${DOCKER_LINE}\n`);
    expect(line).toBe(SQUAD_LINE);
    expect(parseLine(line ?? '')?.category).toBe('LogSquadOnlineServices');
  });

  it.each([
    ['a short fraction', '2026-10-25T22:03:37.15Z '],
    ['no fraction', '2026-10-25T22:03:37Z '],
    ['a local-time offset', '2026-10-25T22:03:37.152080971+03:00 '],
  ])('strips a Docker timestamp with %s', async (_case, prefix) => {
    expect(await linesOf(`${prefix}${SQUAD_LINE}\n`)).toEqual([SQUAD_LINE]);
  });

  it('drops a Docker timestamp with nothing after it, with or without the space', async () => {
    expect(await linesOf('2026-10-25T22:03:37Z\n2026-10-25T22:03:38Z \n')).toEqual([]);
  });

  it('keeps a line without a Docker timestamp and a blank Docker line as they are', async () => {
    const lines = await linesOf(`${SQUAD_LINE}\n2026-10-26T16:24:07.376729394Z \n`);
    expect(lines).toEqual([SQUAD_LINE]);
  });
});
