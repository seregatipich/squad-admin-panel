/**
 * The config routes are split into sub-plugins (files, history, drift) that
 * the entry plugin registers after adding the container-only `preHandler`.
 * Fastify scopes hooks to a plugin and its children, so this guards the
 * inheritance: an external server (no container, no config tree) must be
 * refused with 409 `external_server` by every writing config route, whichever
 * sub-plugin owns it. Read routes pass the guard: they serve the config
 * snapshots the game host pushes (issue #212).
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it } from 'vitest';
import serverConfigRoutes from '../src/routes/server-configs.js';

const SERVER_ID = '0192f4a0-7c1e-7000-8000-000000000001';
const VERSION_ID = '0192f4a0-7c1e-7000-8000-000000000002';

let app: FastifyInstance | undefined;

async function buildApp(runtime: 'container' | 'external'): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  instance.setValidatorCompiler(validatorCompiler);
  instance.setSerializerCompiler(serializerCompiler);
  instance.decorate('db', {
    query: { servers: { findFirst: async () => ({ runtime }) } },
  } as never);
  await instance.register(serverConfigRoutes);
  await instance.ready();
  app = instance;
  return instance;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const CONFIG_WRITE_ROUTES: Array<{ owner: string; method: 'PUT' | 'POST'; url: string }> = [
  { owner: 'files', method: 'PUT', url: `/api/v1/servers/${SERVER_ID}/configs/Server.cfg` },
  {
    owner: 'history',
    method: 'POST',
    url: `/api/v1/servers/${SERVER_ID}/configs/Server.cfg/restore/${VERSION_ID}`,
  },
  {
    owner: 'drift',
    method: 'POST',
    url: `/api/v1/servers/${SERVER_ID}/configs/Server.cfg/drift/accept`,
  },
  {
    owner: 'drift',
    method: 'POST',
    url: `/api/v1/servers/${SERVER_ID}/configs/Server.cfg/drift/revert`,
  },
  {
    owner: 'drift',
    method: 'POST',
    url: `/api/v1/servers/${SERVER_ID}/configs/Server.cfg/reset-default`,
  },
];

describe('server config routes: container-only guard', () => {
  it.each(CONFIG_WRITE_ROUTES)(
    'refuses an external server on $owner route $method $url',
    async ({ method, url }) => {
      const instance = await buildApp('external');
      const res = await instance.inject({
        method,
        url,
        payload: method === 'PUT' ? { content: 'x' } : {},
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'external_server' });
    },
  );

  it('lets a read route of an external server through the guard', async () => {
    const instance = await buildApp('external');
    const res = await instance.inject({
      method: 'GET',
      url: `/api/v1/servers/${SERVER_ID}/configs/Server.cfg/history`,
    });
    expect(res.statusCode).not.toBe(409);
  });

  it('does not refuse a container server at the guard', async () => {
    const instance = await buildApp('container');
    const res = await instance.inject({
      method: 'GET',
      url: `/api/v1/servers/${SERVER_ID}/configs/Server.cfg/history`,
    });
    expect(res.statusCode).not.toBe(409);
  });
});
