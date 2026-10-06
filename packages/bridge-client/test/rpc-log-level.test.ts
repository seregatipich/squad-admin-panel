import { unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeClient } from '../src/client.js';
import { encodeFrame } from '../src/frame.js';

/**
 * The per-RPC log lines tell the caller their severity: a success is `debug`
 * noise (the API's 5 s heartbeat ping made ~35k info lines a day, each re-sent
 * to the `panel:logs` stream), a failure is a `warn`.
 */

let server: Server;
let socketPath: string;
let openConns: Socket[];

beforeEach(() => {
  socketPath = join(tmpdir(), `bridge-log-level-${Date.now()}-${Math.random()}.sock`);
  try {
    unlinkSync(socketPath);
  } catch {}
  openConns = [];
  server = createServer((c) => openConns.push(c));
  server.listen(socketPath);
});

afterEach(
  () =>
    new Promise<void>((resolve) => {
      for (const c of openConns) c.destroy();
      server.close(() => {
        try {
          unlinkSync(socketPath);
        } catch {}
        resolve();
      });
    }),
);

function respondWith(reply: (id: string) => unknown) {
  server.on('connection', (conn) => {
    conn.on('data', (chunk: Buffer) => {
      const size = chunk.readUInt32BE(0);
      const req = JSON.parse(chunk.subarray(4, 4 + size).toString('utf-8')) as { id: string };
      conn.write(encodeFrame(reply(req.id)));
    });
  });
}

function rpcLines(onLog: ReturnType<typeof vi.fn>) {
  return onLog.mock.calls
    .filter((call) => String(call[0]).startsWith('rpc '))
    .map((call) => ({ msg: String(call[0]), level: call[2] }));
}

describe('bridge client RPC log levels', () => {
  it('reports the start and success of an RPC at debug', async () => {
    respondWith((id) => ({ id, ok: true, result: { pong: true, version: 'v1', hostname: 'h' } }));
    const onLog = vi.fn();
    const client = new BridgeClient({ socketPath, onLog, defaultTimeoutMs: 5_000 });

    await client.ping();

    const lines = rpcLines(onLog);
    expect(lines.map((line) => line.level)).toEqual(['debug', 'debug']);
    expect(lines[0]?.msg).toBe('rpc ping start');
    expect(lines[1]?.msg).toMatch(/^rpc ping \d+ms ok$/);
    await client.close();
  });

  it('reports a failed RPC at warn', async () => {
    respondWith((id) => ({ id, ok: false, error: { code: 'not_found', message: 'gone' } }));
    const onLog = vi.fn();
    const client = new BridgeClient({ socketPath, onLog, defaultTimeoutMs: 5_000 });

    await expect(client.hostInfo()).rejects.toThrow('gone');

    const failure = rpcLines(onLog).find((line) => line.msg.includes(' err: '));
    expect(failure?.level).toBe('warn');
    await client.close();
  });
});
