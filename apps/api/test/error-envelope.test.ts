import rateLimit from '@fastify/rate-limit';
import type { Diag } from '@squad/diag';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import diagPlugin from '../src/lib/diag.js';
import errorDiagPlugin from '../src/plugins/error-diag.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false, bodyLimit: 64 });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { redis: unknown }).redis = { xadd: async () => '0-0' };
  await app.register(diagPlugin);
  (app as unknown as { diag: Diag }).diag.emit = async () => undefined;
  await app.register(errorDiagPlugin);
  await app.register(rateLimit, { global: false });

  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    '/validated',
    { schema: { body: z.object({ name: z.string().min(1) }) } },
    async () => ({ ok: true }),
  );
  typed.get(
    '/queried',
    { schema: { querystring: z.object({ limit: z.coerce.number().int().max(10) }) } },
    async () => ({ ok: true }),
  );
  app.get('/limited', { config: { rateLimit: { max: 1, timeWindow: '1 minute' } } }, async () => ({
    ok: true,
  }));
  app.get('/stale', async () => {
    throw Object.assign(new Error('stale_base'), { statusCode: 409 });
  });
  app.get('/boom', async () => {
    throw new Error('Failed query: select 1 params: 203.0.113.7');
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('flat error envelope for errors Fastify and its plugins generate', () => {
  it('answers a body that fails the schema with 400 validation_failed and the validator path', async () => {
    const res = await app.inject({ method: 'POST', url: '/validated', payload: { name: '' } });

    expect(res.statusCode).toBe(400);
    const body = res.json<{ error: string; message: string }>();
    expect(Object.keys(body).sort()).toEqual(['error', 'message']);
    expect(body.error).toBe('validation_failed');
    expect(body.message.startsWith('body/name')).toBe(true);
  });

  it('answers a query that fails the schema with 400 validation_failed', async () => {
    const res = await app.inject({ method: 'GET', url: '/queried?limit=99' });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'validation_failed' });
  });

  it('answers an unmatched route with 404 not_found and nothing else', async () => {
    const res = await app.inject({ method: 'GET', url: '/no/such/route' });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('answers a rate-limited request with 429 rate_limited', async () => {
    await app.inject({ method: 'GET', url: '/limited' });
    const res = await app.inject({ method: 'GET', url: '/limited' });

    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect(res.json()).toMatchObject({ error: 'rate_limited' });
    expect(res.json()).not.toHaveProperty('statusCode');
  });

  it('answers a malformed JSON body with 400 bad_request', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/validated',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'bad_request' });
  });

  it('answers a body over the size limit with 413 payload_too_large', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/validated',
      payload: { name: 'x'.repeat(200) },
    });

    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ error: 'payload_too_large' });
  });

  it('uses a snake_case error message as the code and drops the message field', async () => {
    const res = await app.inject({ method: 'GET', url: '/stale' });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'stale_base' });
  });

  it('keeps a 500 generic: no statusCode, no message, a request_id', async () => {
    const res = await app.inject({ method: 'GET', url: '/boom' });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal_error', request_id: expect.any(String) });
    expect(res.body).not.toContain('Failed query');
    expect(res.body).not.toContain('203.0.113.7');
  });
});
