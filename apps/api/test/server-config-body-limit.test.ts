/**
 * The config PUT schema caps `content` at 1 048 576 CHARACTERS, but Fastify's
 * default `bodyLimit` counts BYTES (1 MiB). A Cyrillic file takes two bytes
 * per character in UTF-8, so one above ~500k characters used to be answered
 * with a raw 413 before the schema was consulted. The route now carries its
 * own `bodyLimit` sized for the worst case (4 bytes per character).
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';

const writeVersion = vi.hoisted(() => vi.fn());

vi.mock('../src/lib/server-configs/write.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/server-configs/write.js')>()),
  writeVersion,
}));

import serverConfigRoutes from '../src/routes/server-configs.js';

const SERVER_ID = '0192f4a0-7c1e-7000-8000-000000000001';
const URL = `/api/v1/servers/${SERVER_ID}/configs/Server.cfg`;
const MAX_CHARS = 1024 * 1024;

let app: FastifyInstance | undefined;

async function buildApp(): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  instance.setValidatorCompiler(validatorCompiler);
  instance.setSerializerCompiler(serializerCompiler);
  instance.addHook('onRequest', async (req) => {
    req.user = { playerId: 'actor' } as never;
  });
  instance.decorate('db', {
    query: { servers: { findFirst: async () => ({ runtime: 'container' }) } },
  } as never);
  await instance.register(serverConfigRoutes);
  await instance.ready();
  app = instance;
  return instance;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  writeVersion.mockReset();
});

describe('PUT /api/v1/servers/:id/configs/:name body limit', () => {
  it('accepts a maximum-length file of two-byte characters', async () => {
    writeVersion.mockResolvedValue({ behavior: 'hot_reload', sha256: 'a'.repeat(64) });
    const instance = await buildApp();

    const content = 'ж'.repeat(MAX_CHARS);
    const res = await instance.inject({ method: 'PUT', url: URL, payload: { content } });

    expect(res.statusCode).toBe(200);
    expect(writeVersion.mock.calls[0]?.[3]).toHaveLength(MAX_CHARS);
  });

  it('accepts a maximum-length file of four-byte characters', async () => {
    writeVersion.mockResolvedValue({ behavior: 'hot_reload', sha256: 'a'.repeat(64) });
    const instance = await buildApp();

    const content = '😀'.repeat(MAX_CHARS / 2);
    const res = await instance.inject({ method: 'PUT', url: URL, payload: { content } });

    expect(res.statusCode).toBe(200);
  });

  it('rejects one character over the cap with the schema error, not a raw 413', async () => {
    const instance = await buildApp();

    const content = 'ж'.repeat(MAX_CHARS + 1);
    const res = await instance.inject({ method: 'PUT', url: URL, payload: { content } });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'FST_ERR_VALIDATION' });
    expect(writeVersion).not.toHaveBeenCalled();
  });
});
