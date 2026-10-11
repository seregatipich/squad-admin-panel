import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import publicStatsRoutes from '../src/routes/public-stats.js';

/**
 * The anonymous `/api/v1/public/stats` routes must not let a caller multiply
 * the aggregate queries: `limit` does not split the cache, and concurrent
 * misses for one window share one computation. Postgres and Redis are
 * replaced by counting fakes, so this runs without either.
 */
const QUERIES_PER_COMPUTATION = 6;
const WINDOW = 'from=2026-06-01T00:00:00.000Z&to=2026-06-02T00:00:00.000Z';
const RANKED_ROWS = 30;

let app: ReturnType<typeof Fastify>;
let executeCalls: number;
let requestsAtHandler: number;
let releaseQueries: () => void;
let queriesGate: Promise<void>;
let cache: Map<string, string>;

/** Rows that satisfy every aggregate query; the map/layer ranking is already ordered. */
function rankedRows() {
  return Array.from({ length: RANKED_ROWS }, (_, index) => ({
    map: `Map${index}`,
    layer: `Layer${index}`,
    matches: RANKED_ROWS - index,
    winner: null,
    count: 0,
    hour: 0,
    peak: 0,
  }));
}

beforeEach(async () => {
  executeCalls = 0;
  requestsAtHandler = 0;
  cache = new Map();
  queriesGate = Promise.resolve();
  releaseQueries = () => undefined;
  app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('db', {
    execute: async () => {
      executeCalls += 1;
      await queriesGate;
      return rankedRows();
    },
  } as never);
  app.decorate('redis', {
    get: async (key: string) => cache.get(key) ?? null,
    set: async (key: string, value: string) => {
      cache.set(key, value);
      return 'OK';
    },
  } as never);
  app.addHook('preHandler', async () => {
    requestsAtHandler += 1;
  });
  await app.register(publicStatsRoutes);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

function fetchStats(query: string) {
  return app.inject({ method: 'GET', url: `/api/v1/public/stats?${query}` });
}

describe('/api/v1/public/stats query amplification', () => {
  it('serves every limit of one window from a single computation and cache entry', async () => {
    const three = await fetchStats(`${WINDOW}&limit=3`);
    const five = await fetchStats(`${WINDOW}&limit=5`);
    const defaultLimit = await fetchStats(WINDOW);

    expect(executeCalls).toBe(QUERIES_PER_COMPUTATION);
    expect(cache.size).toBe(1);
    expect(three.json().popular_maps.map((m: { map: string }) => m.map)).toEqual([
      'Map0',
      'Map1',
      'Map2',
    ]);
    expect(five.json().popular_layers).toHaveLength(5);
    expect(defaultLimit.json().popular_maps).toHaveLength(10);
  });

  it('runs the aggregates once for concurrent misses on the same window', async () => {
    queriesGate = new Promise((resolve) => {
      releaseQueries = resolve;
    });
    const requests = Array.from({ length: 5 }, () => fetchStats(WINDOW));
    // Every request has reached the handler while the queries are still held back.
    await vi.waitFor(() => expect(requestsAtHandler).toBe(5));
    await new Promise((resolve) => setImmediate(resolve));
    releaseQueries();
    const responses = await Promise.all(requests);

    expect(responses.map((res) => res.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(executeCalls).toBe(QUERIES_PER_COMPUTATION);
  });

  it('computes again once the in-flight load settled and the cache is gone', async () => {
    await fetchStats(WINDOW);
    cache.clear();
    await fetchStats(WINDOW);
    expect(executeCalls).toBe(2 * QUERIES_PER_COMPUTATION);
  });
});
