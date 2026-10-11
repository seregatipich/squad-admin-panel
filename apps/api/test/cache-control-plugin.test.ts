import { Readable } from 'node:stream';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import cacheControlPlugin from '../src/plugins/cache-control.js';

let app: FastifyInstance;
let port: number;

beforeAll(async () => {
  app = Fastify({ logger: false });
  await app.register(cacheControlPlugin);
  await app.register(websocket);
  app.get('/private', async () => ({ secret: true }));
  app.get('/public', { config: { public: true } }, async () => ({ open: true }));
  app.get('/public-login', { config: { public: true } }, async (_req, reply) => {
    void reply.header('set-cookie', 'sid=1; HttpOnly');
    return { ok: true };
  });
  app.get('/own-policy', async (_req, reply) => {
    void reply.header('cache-control', 'private, no-cache');
    void reply.header('vary', 'Origin, cookie');
    return 'list';
  });
  app.get('/vary-star', async (_req, reply) => {
    void reply.header('vary', '*');
    return 'x';
  });
  app.get('/stream', async (_req, reply) => {
    void reply.type('text/plain');
    return reply.send(Readable.from(['chunk-1\n', 'chunk-2\n']));
  });
  app.get('/ws', { websocket: true }, (socket) => {
    socket.send('hello');
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  port = addr.port;
});

afterAll(async () => {
  await app.close();
});

describe('cache-control plugin', () => {
  it('makes a non-public response private and uncacheable, varying on credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/private' });
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers.vary).toBe('Cookie, Authorization');
  });

  it('applies to error and not-found replies too', async () => {
    const res = await app.inject({ method: 'GET', url: '/missing' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('leaves an anonymous request to a public route cacheable as before', async () => {
    const res = await app.inject({ method: 'GET', url: '/public' });
    expect(res.headers['cache-control']).toBeUndefined();
    expect(res.headers.vary).toBe('Cookie, Authorization');
  });

  it.each([
    ['a session cookie', { cookie: '__Host-sid=abc' }],
    ['an Authorization header', { authorization: 'Bearer token' }],
  ])('makes a public route private when the request carries %s', async (_label, headers) => {
    const res = await app.inject({ method: 'GET', url: '/public', headers });
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('makes a public response that sets a cookie private', async () => {
    const res = await app.inject({ method: 'GET', url: '/public-login' });
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('keeps a route’s own Cache-Control and merges Vary without duplicates', async () => {
    const res = await app.inject({ method: 'GET', url: '/own-policy' });
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.headers.vary).toBe('Origin, cookie, Authorization');
  });

  it('leaves Vary: * alone', async () => {
    const res = await app.inject({ method: 'GET', url: '/vary-star' });
    expect(res.headers.vary).toBe('*');
  });

  it('passes a streamed body through unchanged', async () => {
    const res = await app.inject({ method: 'GET', url: '/stream' });
    expect(res.body).toBe('chunk-1\nchunk-2\n');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('does not interfere with a WebSocket upgrade', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const first = await new Promise<string>((resolve, reject) => {
      ws.on('message', (raw) => resolve(raw.toString()));
      ws.on('error', reject);
    });
    expect(first).toBe('hello');
    ws.close();
  });
});
