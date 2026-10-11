import { unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeClient } from '../src/client.js';
import { BridgeError } from '../src/errors.js';
import { encodeFrame, FrameAccumulator } from '../src/frame.js';

let server: Server;
let socketPath: string;
let conns: Socket[];

function freshPath(): string {
  return join(tmpdir(), `bridge-resilience-${Date.now()}-${Math.random()}.sock`);
}

function listen(path: string): Promise<Server> {
  return new Promise((resolve) => {
    const s = createServer((c) => conns.push(c));
    s.listen(path, () => resolve(s));
  });
}

beforeEach(async () => {
  socketPath = freshPath();
  conns = [];
  server = await listen(socketPath);
});

afterEach(
  () =>
    new Promise<void>((resolve) => {
      vi.useRealTimers();
      for (const c of conns) c.destroy();
      server.close(() => {
        try {
          unlinkSync(socketPath);
        } catch {}
        resolve();
      });
    }),
);

type Frame = Record<string, unknown>;

/** Decodes every frame a connection sends and hands it to `onFrame`. */
function onFrames(conn: Socket, onFrame: (frame: Frame) => void): void {
  const acc = new FrameAccumulator();
  conn.on('data', (chunk: Buffer) => {
    for (const f of acc.push(chunk)) onFrame(JSON.parse(f.toString('utf-8')) as Frame);
  });
}

const pong = (id: unknown) =>
  encodeFrame({ id, ok: true, result: { pong: true, version: 'v', hostname: 'h' } });

/** A bridge that accepts and immediately drops every connection. */
function dropEveryConnection(): { count: () => number } {
  let count = 0;
  server.on('connection', (conn) => {
    count++;
    conn.once('data', () => conn.destroy());
  });
  return { count: () => count };
}

/** Runs a call that is expected to fail and returns its error. */
function containerStart(client: BridgeClient): Promise<BridgeError> {
  return client
    .containerStart({ name: 'squad-019dbaa5-1234-7abc-8def-0123456789ab' } as never)
    .then(
      () => {
        throw new Error('containerStart unexpectedly succeeded');
      },
      (e: unknown) => e as BridgeError,
    );
}

describe('circuit breaker', () => {
  it('opens after N consecutive transport failures and then fails fast without dialing', async () => {
    const bridge = dropEveryConnection();
    const onLog = vi.fn();
    const client = new BridgeClient({
      socketPath,
      onLog,
      breaker: { failureThreshold: 3, cooldownMs: 60_000 },
    });
    for (let i = 0; i < 3; i++) {
      const err = await containerStart(client);
      expect(err).toMatchObject({ code: 'transport', message: 'socket closed' });
    }
    expect(bridge.count()).toBe(3);

    const fast = await containerStart(client);
    expect(fast).toBeInstanceOf(BridgeError);
    expect(fast).toMatchObject({ code: 'transport' });
    expect(fast.message).toMatch(/circuit open/);
    expect(bridge.count()).toBe(3);
    expect(onLog).toHaveBeenCalledWith(
      expect.stringMatching(/circuit open/),
      expect.objectContaining({ failures: 3 }),
      'debug',
    );
    await client.close();
  });

  it('counts connect failures (bridge down) and recovers through a half-open probe', async () => {
    const downPath = freshPath();
    const client = new BridgeClient({
      socketPath: downPath,
      breaker: { failureThreshold: 2, cooldownMs: 40 },
    });
    await expect(client.containerStart({ name: 'x' } as never)).rejects.toMatchObject({
      syscall: 'connect',
    });
    await expect(client.containerStart({ name: 'x' } as never)).rejects.toMatchObject({
      syscall: 'connect',
    });
    await expect(client.ping()).rejects.toThrow(/circuit open/);

    const revived = await listen(downPath);
    revived.on('connection', (conn) => {
      onFrames(conn, (frame) => conn.write(pong(frame.id)));
    });
    try {
      // Past the longest jittered cooldown (1.5 x 40 ms), on the breaker's own clock.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.advanceTimersByTime(61);
      await expect(client.ping()).resolves.toMatchObject({ pong: true });
      await expect(client.ping()).resolves.toMatchObject({ pong: true });
    } finally {
      await client.close();
      await new Promise<void>((resolve) => revived.close(() => resolve()));
      try {
        unlinkSync(downPath);
      } catch {}
    }
  });

  it('admits a single probe while half-open and reopens when it fails', async () => {
    const bridge = dropEveryConnection();
    const client = new BridgeClient({
      socketPath,
      breaker: { failureThreshold: 1, cooldownMs: 200 },
    });
    await containerStart(client);
    expect(bridge.count()).toBe(1);
    // Past the longest jittered window (1.5 x 200 ms), on the breaker's own clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.advanceTimersByTime(301);

    const [probe, concurrent] = await Promise.all([containerStart(client), containerStart(client)]);
    expect(probe).toMatchObject({ code: 'transport', message: 'socket closed' });
    expect(concurrent.message).toMatch(/circuit open/);
    expect(bridge.count()).toBe(2);

    const afterProbe = await containerStart(client);
    expect(afterProbe.message).toMatch(/circuit open/);
    expect(bridge.count()).toBe(2);
    await client.close();
  });

  it('a successful call closes it, so it takes N fresh failures to open again', async () => {
    let healthy = true;
    let connections = 0;
    server.on('connection', (conn) => {
      connections++;
      onFrames(conn, (frame) => {
        if (healthy) conn.write(pong(frame.id));
        else conn.destroy();
      });
    });
    const client = new BridgeClient({
      socketPath,
      breaker: { failureThreshold: 2, cooldownMs: 60_000 },
    });
    healthy = false;
    await containerStart(client);
    healthy = true;
    await expect(client.ping()).resolves.toMatchObject({ pong: true });
    healthy = false;
    await containerStart(client);
    const second = await containerStart(client);
    expect(second.message).toBe('socket closed');
    const third = await containerStart(client);
    expect(third.message).toMatch(/circuit open/);
    expect(connections).toBe(3);
    await client.close();
  });

  it('treats a bridge error response as reachable and resets the failure count', async () => {
    let fail = true;
    server.on('connection', (conn) => {
      onFrames(conn, (frame) => {
        if (fail) return void conn.destroy();
        conn.write(
          encodeFrame({ id: frame.id, ok: false, error: { code: 'forbidden', message: 'no' } }),
        );
      });
    });
    const client = new BridgeClient({
      socketPath,
      breaker: { failureThreshold: 2, cooldownMs: 60_000 },
    });
    await containerStart(client);
    fail = false;
    expect(await containerStart(client)).toMatchObject({ code: 'forbidden' });
    fail = true;
    expect((await containerStart(client)).message).toBe('socket closed');
    await client.close();
  });

  it('does not retry into an open circuit: retryOnTransport surfaces the real error', async () => {
    const bridge = dropEveryConnection();
    const client = new BridgeClient({
      socketPath,
      breaker: { failureThreshold: 3, cooldownMs: 60_000 },
    });
    // First ping: both attempts fail (failures 1 and 2).
    await expect(client.ping()).rejects.toThrow('socket closed');
    expect(bridge.count()).toBe(2);
    // Second ping: the first attempt opens the circuit, the retry is refused
    // and the caller sees the transport failure, not the fast-fail.
    await expect(client.ping()).rejects.toThrow('socket closed');
    expect(bridge.count()).toBe(3);
    // Third ping fails fast at debug level without a retry attempt.
    const onLog = vi.fn();
    (client as unknown as { onLog: typeof onLog }).onLog = onLog;
    await expect(client.ping()).rejects.toThrow(/circuit open/);
    expect(bridge.count()).toBe(3);
    expect(onLog).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), 'warn');
    await client.close();
  });

  it('jitters the open window between the cooldown and 1.5x of it', async () => {
    dropEveryConnection();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
    // The breaker reads Date.now(); a controlled clock keeps the window checks
    // independent of how long a loaded runner stalls between real timers.
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const client = new BridgeClient({
        socketPath,
        breaker: { failureThreshold: 1, cooldownMs: 40 },
      });
      await containerStart(client);
      now += 50; // past the 40 ms cooldown, inside the jittered ~60 ms window
      expect((await containerStart(client)).message).toMatch(/circuit open/);
      now += 30; // 80 ms after opening, past the 1.5x bound
      expect((await containerStart(client)).message).toBe('socket closed');
      await client.close();
    } finally {
      clock.mockRestore();
      random.mockRestore();
    }
  });

  it('defaults to 3 failures and can be disabled with breaker: false', async () => {
    const bridge = dropEveryConnection();
    const defaults = new BridgeClient({ socketPath });
    for (let i = 0; i < 3; i++) await containerStart(defaults);
    expect((await containerStart(defaults)).message).toMatch(/circuit open/);
    await defaults.close();

    const disabled = new BridgeClient({ socketPath, breaker: false });
    for (let i = 0; i < 5; i++) {
      expect((await containerStart(disabled)).message).toBe('socket closed');
    }
    expect(bridge.count()).toBe(8);
    await disabled.close();
  });

  it('does not count failures caused by closing the client', async () => {
    let connected = false;
    server.on('connection', () => {
      connected = true; // never answers
    });
    const client = new BridgeClient({
      socketPath,
      breaker: { failureThreshold: 1, cooldownMs: 60_000 },
    });
    const pending = client.ping();
    await vi.waitFor(() => expect(connected).toBe(true));
    await client.close();
    await expect(pending).rejects.toThrow('client closed');
    const internal = client as unknown as { breakerFailures: number };
    expect(internal.breakerFailures).toBe(0);
  });
});

describe('cancel on timeout', () => {
  it('sends a cancel frame for the timed-out request and keeps the connection usable', async () => {
    const received: Frame[] = [];
    server.on('connection', (conn) => {
      onFrames(conn, (frame) => {
        received.push(frame);
        if (frame.method === 'ping' && frame.id !== received[0]?.id) conn.write(pong(frame.id));
      });
    });
    const client = new BridgeClient({ socketPath, defaultTimeoutMs: 50 });
    const err = (await client.ping().catch((e: unknown) => e)) as BridgeError;
    expect(err).toMatchObject({ code: 'timeout' });
    expect(err.message).toBe('bridge call ping timed out after 50ms');
    expect(err.detail).toBeUndefined();

    await vi.waitFor(() => expect(received).toHaveLength(2));
    const first = received[0] as Frame;
    // The retry of an idempotent ping is not a second request: timeouts are not transport errors.
    expect(received[1]).toEqual({ cancel: first.id });
    await expect(client.ping()).resolves.toMatchObject({ pong: true });
    await client.close();
  });

  it('marks a timed-out side-effecting call as outcome unknown', async () => {
    const received: Frame[] = [];
    server.on('connection', (conn) => onFrames(conn, (frame) => received.push(frame)));
    const client = new BridgeClient({ socketPath });
    const call = (
      client as unknown as {
        call: (method: string, params: unknown, opts: { timeoutMs: number }) => Promise<unknown>;
      }
    ).call.bind(client);
    const err = (await call('container_stop', { name: 'x' }, { timeoutMs: 40 }).catch(
      (e: unknown) => e,
    )) as BridgeError;
    expect(err).toBeInstanceOf(BridgeError);
    expect(err.code).toBe('timeout');
    expect(err.message).toMatch(
      /^bridge call container_stop timed out after 40ms; outcome unknown/,
    );
    expect(err.detail).toEqual({ outcomeUnknown: true });
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received).toEqual([
      expect.objectContaining({ method: 'container_stop' }),
      { cancel: (received[0] as Frame).id },
    ]);
    await client.close();
  });

  it('tolerates an old bridge that answers the cancel frame with an id-less error', async () => {
    // A bridge that predates cancel frames decodes {"cancel":…} as a request
    // with an empty id and method and answers "unknown method" for id "".
    server.on('connection', (conn) => {
      let first = true;
      onFrames(conn, (frame) => {
        if (frame.cancel !== undefined) {
          conn.write(
            encodeFrame({
              id: '',
              ok: false,
              error: { code: 'invalid_args', message: 'unknown method: ' },
            }),
          );
          return;
        }
        if (first) {
          first = false;
          return;
        }
        conn.write(pong(frame.id));
      });
    });
    const rpcErrors = vi.fn();
    const disconnected = vi.fn();
    const client = new BridgeClient({ socketPath, defaultTimeoutMs: 50 });
    client.on('rpc-error', rpcErrors);
    client.on('disconnected', disconnected);
    await expect(client.ping()).rejects.toMatchObject({ code: 'timeout' });
    // The cancel frame's id-less error reaches the client before this pong: one socket, in order.
    await expect(client.ping()).resolves.toMatchObject({ pong: true });
    expect(rpcErrors).not.toHaveBeenCalled();
    expect(disconnected).not.toHaveBeenCalled();
    await client.close();
  });
});
