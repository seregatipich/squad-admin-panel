/**
 * /api/v1/servers/:id/logs/ws — Docker timestamp prefix handling.
 *
 * Uses a fake bridge client that calls the onStream callback with synthetic
 * journal frames so we can assert the WebSocket fan-out shape without a real
 * systemd/journald.
 */
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import diagPlugin from '../src/lib/diag.js';
import serverLogsRoutes from '../src/routes/server-logs.js';

const testId = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';

let app: ReturnType<typeof Fastify>;
let port: number;

// Shared handle to the fake bridge so the test can drive "frames" after
// the WebSocket connects.
let pushFrame: ((data: string, stream?: 'stdout' | 'stderr') => void) | undefined;
let resolveFollow: () => void;

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  (app as any).decorate('db', {
    query: {
      servers: {
        findFirst: async () => ({ id: testId, displayName: 'Fake', status: 'running' }),
      },
    },
  });
  // diag plugin needs `xadd`; provide a no-op so emits are silent.
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  (app as any).decorate('redis', { xadd: async () => '0-0' });
  const fakeBridge = {
    connect: async () => undefined,
    close: async () => undefined,
    containerLogsFollow: (
      _params: unknown,
      onStream: (frame: { stream: string; data: string }) => void,
    ) => {
      pushFrame = (data, stream = 'stdout') => {
        onStream({ stream, data });
      };
      return new Promise<{ exit_code: number }>((resolve) => {
        resolveFollow = () => resolve({ exit_code: 0 });
      });
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  (app as any).decorate('bridge', fakeBridge);
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  (app as any).decorate('makeBridgeClient', () => fakeBridge);
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  (app as any).decorate('encryptionKey', Buffer.alloc(32));
  await app.register(await import('@fastify/websocket').then((m) => m.default));
  await app.register(diagPlugin);
  await app.register(serverLogsRoutes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  port = addr.port;
});

afterAll(async () => {
  await app.close();
});

async function waitFor(pred: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function collectFrames(push: () => void, expected: number) {
  const received: Array<{ ts?: string; message?: string }> = [];
  // The previous socket's follow left its closure here; wait for this socket's own.
  pushFrame = undefined;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/servers/${testId}/logs/ws?lines=0`);
  ws.on('message', (raw) => received.push(JSON.parse(raw.toString())));
  await new Promise<void>((resolve) => ws.on('open', () => resolve()));
  await waitFor(() => typeof pushFrame === 'function');
  push();
  await waitFor(() => received.length >= expected);
  resolveFollow();
  await new Promise<void>((resolve) => ws.on('close', () => resolve()));
  return received.slice(0, expected);
}

describe('/api/v1/servers/:id/logs/ws Docker timestamps', () => {
  it('strips the Docker prefix and stamps each line with Docker time', async () => {
    const frames = await collectFrames(
      () =>
        pushFrame?.(
          '2026-10-29T08:00:00.123456789Z [2026.10.29-08.00.00:123][ 1]LogSquad: x\n2026-10-29T08:00:01.5Z second',
        ),
      2,
    );
    expect(frames.map((f) => f.message)).toEqual([
      '[2026.10.29-08.00.00:123][ 1]LogSquad: x',
      'second',
    ]);
    expect(frames.map((f) => f.ts)).toEqual([
      '2026-10-29T08:00:00.123Z',
      '2026-10-29T08:00:01.500Z',
    ]);
  });

  it('skips a prefix-only line and keeps the receive time for an unprefixed frame', async () => {
    const before = Date.now();
    const frames = await collectFrames(
      () => pushFrame?.('2026-10-29T08:00:02Z\nno prefix here'),
      1,
    );
    const after = Date.now();
    expect(frames[0]?.message).toBe('no prefix here');
    const receivedAt = Date.parse(frames[0]?.ts ?? '');
    expect(receivedAt).toBeGreaterThanOrEqual(before);
    expect(receivedAt).toBeLessThanOrEqual(after);
  });
});
