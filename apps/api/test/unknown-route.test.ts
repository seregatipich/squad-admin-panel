import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

const OWNER_STEAM_ID = 76561198000002100n;

describe('requests to a path no route serves', () => {
  let h: IntegrationHarness;
  let cookie: string;
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
    cookie = await loginAsOwner(h);
  });
  afterAll(async () => {
    await h.cleanup();
  });

  it('answers an anonymous caller with 404 not_found, not an unauthenticated body', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/definitely-missing' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });

  it('still answers an anonymous caller of a protected route with 401', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/servers' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthenticated' });
  });

  it('answers a session caller with 404 not_found', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/definitely-missing',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });
});
