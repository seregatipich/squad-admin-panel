import { generateKeyPairSync, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { LOG_SOURCE_ERROR_REASONS } from '@squad/shared-config';
import ssh2 from 'ssh2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostKeyFingerprint, tailCommand, tailSshLog } from '../../src/log-ingest/ssh-tail.js';
import { waitFor } from '../_shared/wait-for.js';

const { Server, utils } = ssh2;

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  };
}

/** A local port nothing listens on, so connecting to it is refused at once. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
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
const OTHER_CLIENT_KEY = rsaPem();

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

describe('tailCommand', () => {
  it('quotes the validated path and follows by name', () => {
    expect(tailCommand(LOG_PATH, 200)).toBe(`tail -n 200 -F -- '${LOG_PATH}'`);
  });

  it('refuses anything outside the closed character set', () => {
    expect(() => tailCommand("/opt/x'; id; '", 10)).toThrow(/unsafe path/);
    expect(() => tailCommand('/opt/../etc/passwd', 10)).toThrow(/unsafe path/);
    expect(() => tailCommand('relative.log', 10)).toThrow(/unsafe path/);
  });
});

describe('tailSshLog', () => {
  const stops: Array<() => void> = [];
  const hosts: FakeHost[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) stop();
    for (const host of hosts.splice(0)) await host.close();
  });

  it('authenticates with the key, runs tail -F on the path and splits stdout into lines', async () => {
    const host = await startFakeHost(
      () => ['[2026.09.07-09.00.00:000][  1]LogSquad: one', 'two\r', '', 'three'],
      {
        closeAfterLines: false,
      },
    );
    hosts.push(host);
    const lines: string[] = [];
    const statuses: string[] = [];
    let pinned: string | null = null;
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log: makeLogger() as never,
        onLine: (line) => lines.push(line),
        onStatus: (s) => statuses.push(s.state),
        onHostKey: (fp) => {
          pinned = fp;
        },
      }),
    );
    await waitFor(() => lines.length === 3);
    expect(lines).toEqual(['[2026.09.07-09.00.00:000][  1]LogSquad: one', 'two', 'three']);
    expect(host.execs).toEqual([`tail -n 200 -F -- '${LOG_PATH}'`]);
    expect(statuses).toEqual(['connecting', 'connected']);
    expect(pinned).toBe(host.fingerprint);
  });

  // Regression: each chunk was decoded on its own, so a character whose bytes
  // arrived in two chunks became two U+FFFD and a nickname in the log was
  // corrupted.
  it('keeps a multi-byte character intact when its bytes arrive in separate chunks', async () => {
    const line = Buffer.from('LogNet: Join succeeded: Игрок-日本\n', 'utf-8');
    const splitAt = line.indexOf(0xd0) + 1;
    const host = await startFakeHost(
      () => [
        line.subarray(0, splitAt),
        line.subarray(splitAt, line.length - 3),
        line.subarray(line.length - 3),
      ],
      { closeAfterLines: false },
    );
    hosts.push(host);
    const lines: string[] = [];
    stops.push(
      tailSshLog({
        serverId: 'srv-utf8',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log: makeLogger() as never,
        onLine: (received) => lines.push(received),
        onStatus: () => undefined,
      }),
    );

    await waitFor(() => lines.length === 1);
    expect(lines).toEqual(['LogNet: Join succeeded: Игрок-日本']);
  });

  it('reconnects with backoff after the remote tail ends and replays through the same onLine', async () => {
    const host = await startFakeHost((session) => [`session-${session}`]);
    hosts.push(host);
    const lines: string[] = [];
    const log = makeLogger();
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: host.fingerprint,
        log: log as never,
        onLine: (line) => lines.push(line),
        onStatus: () => undefined,
        initialBackoffMs: 30,
        maxBackoffMs: 60,
      }),
    );
    await waitFor(() => lines.length >= 2, 6000);
    expect(lines.slice(0, 2)).toEqual(['session-0', 'session-1']);
    expect(host.connections).toBeGreaterThanOrEqual(2);
    const [{ reason }] = log.warn.mock.calls[0] as [{ reason: string }];
    expect([
      LOG_SOURCE_ERROR_REASONS.tailExited,
      LOG_SOURCE_ERROR_REASONS.connectionClosed,
    ]).toContain(reason);
  });

  it('refuses a host whose key differs from the pinned fingerprint and keeps retrying', async () => {
    const host = await startFakeHost(() => ['should-never-arrive'], { closeAfterLines: false });
    hosts.push(host);
    const lines: string[] = [];
    const errors: string[] = [];
    const log = makeLogger();
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: 'SHA256:not-the-real-one',
        log: log as never,
        onLine: (line) => lines.push(line),
        onStatus: (s) => {
          if (s.error) errors.push(s.error);
        },
        initialBackoffMs: 30,
        maxBackoffMs: 60,
      }),
    );
    await waitFor(() => errors.length >= 2, 6000);
    expect(errors[0]).toBe(LOG_SOURCE_ERROR_REASONS.hostKeyChanged);
    expect(errors.join()).not.toContain('SHA256');
    expect(lines).toEqual([]);
    expect(host.execs).toEqual([]);
  });

  it('reports an authentication failure as a connecting/error status without lines', async () => {
    const host = await startFakeHost(() => ['nope'], { closeAfterLines: false });
    hosts.push(host);
    const errors: string[] = [];
    const lines: string[] = [];
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: OTHER_CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log: makeLogger() as never,
        onLine: (line) => lines.push(line),
        onStatus: (s) => {
          if (s.error) errors.push(s.error);
        },
        initialBackoffMs: 30,
        maxBackoffMs: 60,
      }),
    );
    await waitFor(() => errors.length >= 1, 6000);
    expect(errors[0]).toBe(LOG_SOURCE_ERROR_REASONS.authFailed);
    expect(lines).toEqual([]);
  });

  it('reports a persistent authentication failure as the error state and keeps the reason (#175)', async () => {
    const host = await startFakeHost(() => ['nope'], { closeAfterLines: false });
    hosts.push(host);
    const statuses: Array<{ state: string; error: string | null }> = [];
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: OTHER_CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log: makeLogger() as never,
        onLine: () => undefined,
        onStatus: (s) => statuses.push({ state: s.state, error: s.error }),
        initialBackoffMs: 20,
        maxBackoffMs: 40,
      }),
    );
    await waitFor(() => statuses.filter((s) => s.state === 'error').length >= 2, 8000);

    const firstError = statuses.findIndex((s) => s.state === 'error');
    // The first failures are blips; from the third on the failure is an error ...
    expect(statuses.slice(0, firstError).every((s) => s.state === 'connecting')).toBe(true);
    // ... and no later report clears the reason or falls back to a plain "connecting".
    for (const status of statuses.slice(firstError)) {
      expect(status.state).toBe('error');
      expect(status.error).toBe(LOG_SOURCE_ERROR_REASONS.authFailed);
    }
  });

  it('reports the first two failures as a plain connecting without a reason (#175)', async () => {
    const host = await startFakeHost(() => ['nope'], { closeAfterLines: false });
    hosts.push(host);
    const log = makeLogger();
    const statuses: Array<{ state: string; error: string | null }> = [];
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: '127.0.0.1',
        port: host.port,
        username: 'squad',
        privateKey: OTHER_CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log: log as never,
        onLine: () => undefined,
        onStatus: (s) => statuses.push({ state: s.state, error: s.error }),
        initialBackoffMs: 20,
        maxBackoffMs: 40,
      }),
    );
    await waitFor(() => statuses.some((s) => s.state === 'error'), 8000);

    // Start, failure 1, retry, failure 2, retry: all `connecting`, none carries a reason.
    const firstError = statuses.findIndex((s) => s.state === 'error');
    expect(statuses.slice(0, firstError)).toEqual(
      Array(5).fill({ state: 'connecting', error: null }),
    );
    expect(statuses[firstError]?.error).toBe(LOG_SOURCE_ERROR_REASONS.authFailed);
    // The reason of the blips is still in the worker log.
    expect(log.warn.mock.calls[0]?.[0]).toMatchObject({
      reason: LOG_SOURCE_ERROR_REASONS.authFailed,
    });
  });

  it('never puts the host, port or fingerprint of a refused connection into a status (#175)', async () => {
    const port = await closedPort();
    const statuses: Array<{ state: string; error: string | null }> = [];
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: '127.0.0.1',
        port,
        username: 'squad-secret-user',
        privateKey: CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log: makeLogger() as never,
        onLine: () => undefined,
        onStatus: (s) => statuses.push({ state: s.state, error: s.error }),
        initialBackoffMs: 10,
        maxBackoffMs: 20,
      }),
    );
    await waitFor(() => statuses.filter((s) => s.state === 'error').length >= 2, 8000);

    const reasons = statuses.flatMap((s) => (s.error ? [s.error] : []));
    expect(reasons[0]).toBe(LOG_SOURCE_ERROR_REASONS.connectionRefused);
    const serialized = JSON.stringify(statuses);
    for (const secret of [
      '127.0.0.1',
      String(port),
      'ECONNREFUSED',
      'squad-secret-user',
      LOG_PATH,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('reports an unresolvable host as a fixed reason without the host name (#175)', async () => {
    const statuses: Array<{ state: string; error: string | null }> = [];
    stops.push(
      tailSshLog({
        serverId: 'srv-ext',
        host: 'game-host-secret.invalid',
        port: 22,
        username: 'squad',
        privateKey: CLIENT_KEY,
        logPath: LOG_PATH,
        expectedHostKeyFingerprint: null,
        log: makeLogger() as never,
        onLine: () => undefined,
        onStatus: (s) => statuses.push({ state: s.state, error: s.error }),
        initialBackoffMs: 10,
        maxBackoffMs: 20,
      }),
    );
    await waitFor(() => statuses.some((s) => s.state === 'error'), 8000);

    const error = statuses.find((s) => s.state === 'error')?.error;
    expect(error).toBe(LOG_SOURCE_ERROR_REASONS.hostNotFound);
    expect(JSON.stringify(statuses)).not.toContain('game-host-secret');
  });

  it('stop() ends the session and suppresses further callbacks', async () => {
    const host = await startFakeHost(() => ['alpha'], { closeAfterLines: false });
    hosts.push(host);
    const lines: string[] = [];
    const statuses: string[] = [];
    const stop = tailSshLog({
      serverId: 'srv-ext',
      host: '127.0.0.1',
      port: host.port,
      username: 'squad',
      privateKey: CLIENT_KEY,
      logPath: LOG_PATH,
      expectedHostKeyFingerprint: null,
      log: makeLogger() as never,
      onLine: (line) => lines.push(line),
      onStatus: (s) => statuses.push(s.state),
      initialBackoffMs: 30,
    });
    await waitFor(() => lines.length === 1);
    stop();
    const before = statuses.length;
    await sleep(200);
    expect(statuses.length).toBe(before);
    expect(host.connections).toBe(1);
  });
});
