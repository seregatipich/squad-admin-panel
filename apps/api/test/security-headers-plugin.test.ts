import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import securityHeadersPlugin, { PERMISSIONS_POLICY } from '../src/plugins/security-headers.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false });
  await app.register(securityHeadersPlugin);
  app.get('/ok', async () => ({ ok: true }));
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('security-headers plugin', () => {
  it('sets helmet defaults and a Permissions-Policy denying powerful features', async () => {
    const res = await app.inject({ method: 'GET', url: '/ok' });

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['permissions-policy']).toBe(PERMISSIONS_POLICY);
    expect(PERMISSIONS_POLICY).toMatch(/camera=\(\).*microphone=\(\).*geolocation=\(\)/);
  });

  it('applies to not-found replies too', async () => {
    const res = await app.inject({ method: 'GET', url: '/missing' });

    expect(res.statusCode).toBe(404);
    expect(res.headers['permissions-policy']).toBe(PERMISSIONS_POLICY);
  });
});
