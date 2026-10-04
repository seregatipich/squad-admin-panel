import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import serverCatalogRoutes from '../src/routes/servers/catalog.js';

/**
 * `GET /api/v1/servers` is polled by the dashboard and the server list. It
 * used to issue three Redis GETs per server (`rcon:status`, `a2s:status`,
 * `seeding:state`); it now reads all of them with one MGET.
 */

const AT = '2026-10-04T10:00:00.000Z';

function serverRow(id: string) {
  return {
    id,
    display_name: `Server ${id}`,
    slug: id,
    description: null,
    status: 'running',
    runtime: 'managed',
    tags: [],
    created_at: new Date(AT),
    updated_at: new Date(AT),
  };
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function buildApp(rows: ReturnType<typeof serverRow>[], cache: Record<string, string>) {
  const redis = {
    get: vi.fn(async (key: string) => cache[key] ?? null),
    mget: vi.fn(async (keys: string[]) => keys.map((key) => cache[key] ?? null)),
  };
  const db = {
    select: () => ({ from: () => ({ where: () => ({ orderBy: async () => rows }) }) }),
  };
  app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('db', db as never);
  app.decorate('redis', redis as never);
  await app.register(serverCatalogRoutes);
  await app.ready();
  return redis;
}

describe('GET /api/v1/servers status reads', () => {
  it('reads every server status key with one MGET and maps each value to its server', async () => {
    const redis = await buildApp([serverRow('a'), serverRow('b')], {
      'rcon:status:a': JSON.stringify({ state: 'connected', player_count: 42, last_poll_at: AT }),
      'a2s:status:a': JSON.stringify({ visible: true, queried_at: AT, last_success_at: AT }),
      'seeding:state:b': JSON.stringify({ state: 'seeding', current_players: 12, live_at: 40 }),
    });

    const res = await app?.inject({ method: 'GET', url: '/api/v1/servers' });

    expect(res?.statusCode).toBe(200);
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.mget).toHaveBeenCalledTimes(1);
    expect(redis.mget.mock.calls[0]?.[0]).toEqual([
      'rcon:status:a',
      'a2s:status:a',
      'seeding:state:a',
      'rcon:status:b',
      'a2s:status:b',
      'seeding:state:b',
    ]);
    const body = res?.json() as { total: number; items: Record<string, unknown>[] };
    expect(body.total).toBe(2);
    expect(body.items[0]).toMatchObject({
      id: 'a',
      rcon_state: 'connected',
      player_count: 42,
      last_poll_at: AT,
      a2s_status: { visible: true, queried_at: AT, last_success_at: AT },
      seeding: null,
    });
    expect(body.items[1]).toMatchObject({
      id: 'b',
      rcon_state: null,
      player_count: null,
      a2s_status: null,
      seeding: { state: 'seeding', current_players: 12, live_at: 40, progress_pct: 0 },
    });
  });

  it('skips Redis entirely for an empty server list', async () => {
    const redis = await buildApp([], {});

    const res = await app?.inject({ method: 'GET', url: '/api/v1/servers' });

    expect(res?.json()).toEqual({ items: [], total: 0 });
    expect(redis.mget).not.toHaveBeenCalled();
  });
});
