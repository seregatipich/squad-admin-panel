import Fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import diagPlugin from '../src/lib/diag.js';
import liveBusPlugin, { type LiveEvent } from '../src/plugins/live-bus.js';
import liveRoutes from '../src/routes/live.js';

// #1297: a client that stops reading must not make the API buffer the live
// stream for it without bound.
const MAX_BUFFERED_BYTES = 64 * 1024;
const SERVER_ID = '019dbac8-ceb0-77ab-859b-bfa9a282ee2d';

let app: ReturnType<typeof Fastify>;
let port: number;

/** Subscribes the socket to the opt-in chat stream and resolves once the server acknowledged it. */
async function subscribeToChat(ws: WebSocket): Promise<void> {
  const acknowledged = new Promise<void>((resolve) => {
    ws.on('message', (raw) => {
      if ((JSON.parse(raw.toString()) as { type: string }).type === 'subscribed') resolve();
    });
  });
  ws.send(JSON.stringify({ type: 'subscribe', events: ['chat.message'] }));
  await acknowledged;
}

function chat(id: number, messageBytes: number): LiveEvent {
  return {
    type: 'chat.message',
    ts: '2026-04-23T11:30:20.485Z',
    data: {
      id: `bp-${id}`,
      server_id: SERVER_ID,
      ts: '2026-04-23T11:30:20.485Z',
      channel: 'ChatAll',
      player_id: null,
      player_name: 'Flooder',
      steam_id64: '76561198012345678',
      eos_id: null,
      source: 'log',
      message: 'x'.repeat(messageBytes),
    },
  };
}

/**
 * A live route behind a stand-in auth hook: chat frames reach only a socket
 * holding `events:view`, the permission GET /api/v1/chat/messages requires.
 */
async function buildLiveApp(
  maxBufferedBytes?: number,
): Promise<{ app: ReturnType<typeof Fastify>; port: number }> {
  const instance = Fastify({ logger: false });
  instance.setValidatorCompiler(validatorCompiler);
  instance.setSerializerCompiler(serializerCompiler);
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  (instance as any).decorate('redis', { xadd: async () => '0-0' });
  instance.addHook('onRequest', async (req: FastifyRequest) => {
    req.user = {
      playerId: 'chat-viewer',
      permissions: {
        permissions: new Set(['server:view', 'events:view']),
        combatView: false,
        canAssignRoles: false,
      },
    } as unknown as typeof req.user;
  });
  await instance.register(await import('@fastify/websocket').then((m) => m.default));
  await instance.register(diagPlugin);
  await instance.register(liveBusPlugin);
  await instance.register(liveRoutes, { maxBufferedBytes });
  await instance.listen({ port: 0, host: '127.0.0.1' });
  const addr = instance.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  return { app: instance, port: addr.port };
}

beforeAll(async () => {
  ({ app, port } = await buildLiveApp(MAX_BUFFERED_BYTES));
});

afterAll(async () => {
  await app.close();
});

// The normal-reader case runs first: the chat replay buffer a new socket
// receives on connect is still small then.
describe('/api/v1/ws/live backpressure', () => {
  it('keeps delivering to a client that reads normally', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws/live`);
    const received: string[] = [];
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as LiveEvent;
      if (frame.type === 'chat.message') received.push(frame.data.id);
    });
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));
    // `chat.message` is opt-in per socket (#69) and replays the buffered tail on subscribe.
    await subscribeToChat(ws);
    received.length = 0;

    for (let index = 0; index < 20; index++) {
      app.liveBus.publish(chat(10_000 + index, 1024));
      await new Promise((resolve) => setImmediate(resolve));
    }
    await expect.poll(() => received.filter((id) => id.startsWith('bp-100')).length).toBe(20);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('drops a client that stops reading once its send buffer exceeds the limit', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws/live`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));
    await subscribeToChat(ws);
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));

    // Stop reading: the server's kernel buffers fill and further frames
    // queue in the API process.
    (ws as unknown as { _socket: { pause(): void } })._socket.pause();
    for (let index = 0; index < 1_000; index++) {
      app.liveBus.publish(chat(index, 32 * 1024));
      await new Promise((resolve) => setImmediate(resolve));
    }

    (ws as unknown as { _socket: { resume(): void } })._socket.resume();
    const code = await closed;
    expect(code).toBe(1006);
  }, 20_000);
});

describe('/api/v1/ws/live backpressure at the default buffer limit', () => {
  let defaultApp: ReturnType<typeof Fastify>;
  let defaultPort: number;

  beforeAll(async () => {
    ({ app: defaultApp, port: defaultPort } = await buildLiveApp());
  });

  afterAll(async () => {
    await defaultApp.close();
  });

  // #1340 regression: a second, equal byte cap in the route used to return
  // before the stall check ran, so past the default limit frames were dropped
  // silently and the socket stayed open with a stale, gapped stream.
  it('terminates a stalled client instead of silently dropping its frames', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/api/v1/ws/live`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));
    await subscribeToChat(ws);
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));

    (ws as unknown as { _socket: { pause(): void } })._socket.pause();
    for (let index = 0; index < 1_000; index++) {
      defaultApp.liveBus.publish(chat(index, 32 * 1024));
      await new Promise((resolve) => setImmediate(resolve));
    }

    (ws as unknown as { _socket: { resume(): void } })._socket.resume();
    const code = await closed;
    expect(code).toBe(1006);
  }, 20_000);
});
