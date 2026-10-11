import { describe, expect, it } from 'vitest';
import { collectRoutes } from './helpers/route-table.js';

/**
 * Routes that need a budget tighter than the global 1200 req/min: a credential
 * mint, and two signature-gated machine endpoints, whose limit is counted
 * before the signature check and so also bounds a flood of forged requests.
 */
const LIMITED_ROUTES: ReadonlyArray<{ method: string; url: string; maxPerMinute: number }> = [
  { method: 'POST', url: '/api/v1/me/tokens', maxPerMinute: 10 },
  { method: 'POST', url: '/api/v1/integrations/discord/interactions', maxPerMinute: 120 },
  { method: 'POST', url: '/api/v1/integrations/balancer/proposals', maxPerMinute: 30 },
];

/** Registering ~150 route modules is slow on a cold cache; do it once for the file. */
const routesPromise = collectRoutes();

describe('per-route rate limits', () => {
  it.each(LIMITED_ROUTES)(
    '$method $url declares a per-minute limit of $maxPerMinute',
    async ({ method, url, maxPerMinute }) => {
      const route = (await routesPromise).find((r) => r.method === method && r.url === url);

      expect(route, `${method} ${url} is not registered`).toBeDefined();
      expect(route?.config.rateLimit).toEqual({ max: maxPerMinute, timeWindow: '1 minute' });
    },
    60_000,
  );
});
