import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import swagger from '@fastify/swagger';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { addOpenApiDefaults } from '../src/lib/openapi-defaults.js';
import { collectRoutes } from './helpers/route-table.js';

const SWAGGER_PREFIX = '/api/docs';
const here = path.dirname(fileURLToPath(import.meta.url));

interface Operation {
  operationId?: string;
  summary?: string;
  tags?: string[];
}

async function buildSpec(
  declare: (app: ReturnType<typeof Fastify>) => void,
): Promise<Record<string, Record<string, Operation>>> {
  const app = Fastify({ logger: false });
  app.addHook('onRoute', addOpenApiDefaults);
  await app.register(swagger, { openapi: { info: { title: 't', version: '0' } } });
  declare(app);
  await app.ready();
  return (app.swagger() as unknown as { paths: Record<string, Record<string, Operation>> }).paths;
}

describe('addOpenApiDefaults', () => {
  it('derives tags, summary and operationId from the method and path', async () => {
    const paths = await buildSpec((app) => {
      app.get('/api/v1/servers/:id/configs/:name', async () => ({}));
      app.post('/api/v1/me/tokens', async () => ({}));
      app.get('/health', async () => ({}));
    });

    expect(paths['/api/v1/servers/{id}/configs/{name}']?.get).toMatchObject({
      operationId: 'get_servers_by_id_configs_by_name',
      summary: 'GET /api/v1/servers/:id/configs/:name',
      tags: ['servers'],
    });
    expect(paths['/api/v1/me/tokens']?.post).toMatchObject({
      operationId: 'post_me_tokens',
      tags: ['me'],
    });
    expect(paths['/health']?.get).toMatchObject({ operationId: 'get_health', tags: ['health'] });
  });

  it('never replaces metadata a route declared itself', async () => {
    const paths = await buildSpec((app) => {
      app.get(
        '/api/v1/players',
        { schema: { tags: ['custom'], summary: 'List players', operationId: 'listPlayers' } },
        async () => ({}),
      );
    });

    expect(paths['/api/v1/players']?.get).toMatchObject({
      operationId: 'listPlayers',
      summary: 'List players',
      tags: ['custom'],
    });
  });

  it('keeps the rest of the route schema untouched', async () => {
    const route = {
      method: 'GET',
      url: '/api/v1/x',
      schema: { querystring: { type: 'object' } },
    };

    addOpenApiDefaults(route as never);

    expect(route.schema).toMatchObject({
      querystring: { type: 'object' },
      operationId: 'get_x',
    });
  });

  it('leaves hidden routes and HEAD routes alone', () => {
    const hidden = { method: 'GET', url: '/api/docs/json', schema: { hide: true } };
    const head = { method: 'HEAD', url: '/api/v1/x' } as { method: string; url: string };

    addOpenApiDefaults(hidden as never);
    addOpenApiDefaults(head as never);

    expect(hidden.schema).toEqual({ hide: true });
    expect(head).toEqual({ method: 'HEAD', url: '/api/v1/x' });
  });

  it('does not name an operation shared by several methods', () => {
    const route = { method: ['GET', 'POST'], url: '/api/v1/x' } as {
      method: string[];
      url: string;
    };

    addOpenApiDefaults(route as never);

    expect((route as { schema?: Record<string, unknown> }).schema).toEqual({
      tags: ['x'],
      summary: 'GET|POST /api/v1/x',
    });
  });
});

describe('every registered operation', () => {
  it('has a tag, a summary and a unique operationId', async () => {
    const routes = (await collectRoutes({ onRoute: addOpenApiDefaults })).filter(
      (route) => !route.url.startsWith(SWAGGER_PREFIX) && route.method !== 'HEAD',
    );
    expect(routes.length).toBeGreaterThan(300);

    const missing = routes.filter(
      (route) =>
        typeof route.schema.operationId !== 'string' ||
        typeof route.schema.summary !== 'string' ||
        !Array.isArray(route.schema.tags),
    );
    expect(missing.map((route) => `${route.method} ${route.url}`)).toEqual([]);

    const byId = new Map<string, string[]>();
    for (const route of routes) {
      const id = String(route.schema.operationId);
      byId.set(id, [...(byId.get(id) ?? []), `${route.method} ${route.url}`]);
    }
    const duplicates = [...byId].filter(([, owners]) => owners.length > 1);
    expect(duplicates).toEqual([]);
  }, 60_000);

  it('is installed by server.ts ahead of the swagger plugin', () => {
    const source = readFileSync(path.resolve(here, '../src/server.ts'), 'utf8');
    const hook = source.indexOf("app.addHook('onRoute', addOpenApiDefaults)");

    expect(hook).toBeGreaterThan(-1);
    expect(hook).toBeLessThan(source.indexOf('app.register(swagger,'));
  });
});
