import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it } from 'vitest';
import { BRIDGE_UNREACHABLE } from '../src/lib/host-bridge-status.js';
import hostRoutes from '../src/routes/host.js';

/**
 * GET /api/v1/host/bridge-status is readable by every `host:view` holder, so
 * a failed ping must not echo the bridge client's error text (socket path,
 * Node errno) — only a stable code, as `/ready` does.
 */
async function buildApp(ping: () => Promise<unknown>): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('bridge', { ping } as never);
  await app.register(hostRoutes);
  await app.ready();
  return app;
}

describe('GET /api/v1/host/bridge-status', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('answers a stable code instead of the raw error when the ping fails', async () => {
    app = await buildApp(async () => {
      throw new Error('connect ENOENT /run/panel-host-bridge/bridge.sock');
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/host/bridge-status' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ connected: false, error: BRIDGE_UNREACHABLE });
    expect(res.body).not.toContain('bridge.sock');
  });

  it('reports the bridge version and round trip when the ping succeeds', async () => {
    app = await buildApp(async () => ({ version: '1.2.3', hostname: 'host-a' }));
    const res = await app.inject({ method: 'GET', url: '/api/v1/host/bridge-status' });

    expect(res.json()).toMatchObject({ connected: true, version: '1.2.3', hostname: 'host-a' });
  });
});
