import { generateKeyPairSync, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import ssh2 from 'ssh2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostKeyFingerprint, tailSshLog } from '../../src/log-ingest/ssh-tail.js';
import { waitFor } from '../_shared/wait-for.js';

const { Server, utils } = ssh2;

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as never;
}

function rsaPem(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  }).privateKey;
}

const HOST_KEY = rsaPem();
const CLIENT_KEY = rsaPem();

function parsedKey(pem: string) {
  const parsed = utils.parseKey(pem);
  if (parsed instanceof Error) throw parsed;
  return Array.isArray(parsed) ? (parsed[0] as NonNullable<(typeof parsed)[0]>) : parsed;
}

interface FakeHost {
  port: number;
  fingerprint: string;
  execs: string[];
  connections: number;
  close(): Promise<void>;
}

/**
 * In-process sshd: accepts exactly `CLIENT_KEY` for user `squad`, answers one
 * exec per session by streaming `script(sessionIndex)` lines, then ends the
 * channel (which is what a killed `tail -F` looks like to the client). A
 * `Buffer` in the script is written as-is, without a newline, and in a packet
 * of its own, to split a multi-byte character across network chunks.
 */
async function startFakeHost(
  script: (session: number) => Array<string | Buffer> | Promise<Array<string | Buffer>>,
  opts: { hostKey?: string; closeAfterLines?: boolean } = {},
): Promise<FakeHost> {
  const allowed = parsedKey(CLIENT_KEY);
  const execs: string[] = [];
  let sessions = 0;
  let connections = 0;
  const server = new Server({ hostKeys: [opts.hostKey ?? HOST_KEY] }, (client) => {
    connections += 1;
    client.on('authentication', (ctx) => {
      if (ctx.method !== 'publickey' || ctx.username !== 'squad') return ctx.reject();
      const presented = ctx.key.data;
      const expected = allowed.getPublicSSH();
      if (
        ctx.key.algo !== allowed.type ||
        presented.length !== expected.length ||
        !timingSafeEqual(presented, expected) ||
        (ctx.signature && allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) !== true)
      ) {
        return ctx.reject();
      }
      ctx.accept();
    });
    client.on('ready', () => {
      client.on('session', (acceptSession) => {
        const session = acceptSession();
        session.once('exec', async (acceptExec, _reject, info) => {
          execs.push(info.command);
          const stream = acceptExec();
          const index = sessions++;
          for (const line of await script(index)) {
            if (typeof line === 'string') {
              stream.write(`${line}\n`);
              continue;
            }
            stream.write(line);
            await sleep(30);
          }
          if (opts.closeAfterLines !== false) {
            stream.exit(0);
            stream.end();
          }
        });
      });
    });
    client.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const hostPub = parsedKey(opts.hostKey ?? HOST_KEY).getPublicSSH();
  return {
    port,
    fingerprint: hostKeyFingerprint(hostPub),
    execs,
    get connections() {
      return connections;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const LOG_PATH = '/opt/squad1/SquadGame/Saved/Logs/SquadGame.log';

const STAMP_1 = '2026.10.29-08.00.00:000';
const STAMP_2 = '2026.10.29-08.00.01:000';
const STAMP_LATE = '2026.10.29-08.05.00:000';
const stamped = (stamp: string, text = 'LogSquad: x') => `[${stamp}][  1]${text}`;

describe('tailSshLog gap detection', () => {
  const stops: Array<() => void> = [];
  const hosts: FakeHost[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) stop();
    for (const host of hosts.splice(0)) await host.close();
  });

  /** Runs a tail against a host whose sessions send `sessions[i]`, until every session was served. */
  async function run(sessions: Array<Array<string | Buffer>>, expectedLines?: number) {
    const host = await startFakeHost((index) => sessions[index] ?? [], {
      closeAfterLines: true,
    });
    hosts.push(host);
    const log = makeLogger();
    const lines: string[] = [];
    const gaps: Array<{ lastLineAt: string; firstLineAt: string }> = [];
    stops.push(
      tailSshLog({
        serverId: 'srv-gap',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log,
        onLine: (line) => lines.push(line),
        onGap: (gap) => gaps.push(gap),
        initialBackoffMs: 10,
        maxBackoffMs: 20,
      }),
    );
    const expected = expectedLines ?? sessions.reduce((sum, session) => sum + session.length, 0);
    await waitFor(() => lines.length === expected);
    await sleep(100);
    return { gaps, lines, log };
  }

  it('(a) reports one gap when the reconnect replay starts after the last delivered line', async () => {
    const { gaps } = await run([[stamped(STAMP_1), stamped(STAMP_2)], [stamped(STAMP_LATE)]]);
    expect(gaps).toEqual([{ lastLineAt: STAMP_2, firstLineAt: STAMP_LATE }]);
  });

  it('(b) reports nothing when the replay reaches back over the last delivered line', async () => {
    const { gaps } = await run([
      [stamped(STAMP_1), stamped(STAMP_2)],
      [stamped(STAMP_1), stamped(STAMP_2), stamped(STAMP_LATE)],
    ]);
    expect(gaps).toEqual([]);
  });

  it('reports nothing when the replay starts exactly at the last delivered line', async () => {
    const { gaps } = await run([[stamped(STAMP_1), stamped(STAMP_2)], [stamped(STAMP_2)]]);
    expect(gaps).toEqual([]);
  });

  it('(c) skips lines without a Squad timestamp when looking for the first one', async () => {
    const { gaps } = await run([
      [stamped(STAMP_1), stamped(STAMP_2)],
      ['continuation without a timestamp', stamped(STAMP_LATE)],
    ]);
    expect(gaps).toEqual([{ lastLineAt: STAMP_2, firstLineAt: STAMP_LATE }]);
  });

  it('(d) reports nothing on the first attach', async () => {
    const { gaps } = await run([[stamped(STAMP_1), stamped(STAMP_LATE)]]);
    expect(gaps).toEqual([]);
  });

  it('(e) checks only the first timestamped line of an attach', async () => {
    const { gaps } = await run([
      [stamped(STAMP_1)],
      [stamped(STAMP_2), stamped(STAMP_LATE), '[2026.10.29-09.00.00:000][  1]later'],
    ]);
    expect(gaps).toEqual([{ lastLineAt: STAMP_1, firstLineAt: STAMP_2 }]);
  });

  it('discards an oversized unterminated line with a warning and keeps tailing', async () => {
    const { lines, log } = await run(
      [[Buffer.alloc(70_000, 'a'), 'rest of the big line', 'next']],
      1,
    );
    expect(lines).toEqual(['next']);
    expect((log as unknown as { warn: ReturnType<typeof vi.fn> }).warn).toHaveBeenCalledWith(
      { serverId: 'srv-gap' },
      'ssh tail line exceeded limit, discarded',
    );
  });
});
