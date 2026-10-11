import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * The global cache-control plugin on real routes: authenticated data and
 * early auth answers are never cacheable, anonymous public responses stay as
 * they were.
 */
let h: IntegrationHarness;
let ownerCookie: string;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: testSteamId(989300), canonicalName: 'CacheControlOwner' },
  });
  ownerCookie = await loginAsOwner(h);
});

afterAll(async () => {
  await h?.cleanup();
});

describe('HTTP cache headers', () => {
  it('marks an authenticated response private and uncacheable', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers.vary).toBe('Cookie, Authorization');
  });

  it('marks the auth hook’s 401 private and uncacheable', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/me' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('leaves an anonymous health probe without Cache-Control, varying on credentials', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['cache-control']).toBeUndefined();
    expect(res.headers.vary).toBe('Cookie, Authorization');
  });
});
