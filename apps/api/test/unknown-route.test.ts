import { playerApiTokens } from '@squad/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mintApiToken } from '../src/lib/api-tokens.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

const OWNER_STEAM_ID = 76561198000002100n;

describe('requests to a path no route serves', () => {
  let h: IntegrationHarness;
  let cookie: string;
  let bearer: string;
  const logLines: string[] = [];
  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM_ID },
      logStream: { write: (line) => logLines.push(line) },
    });
    cookie = await loginAsOwner(h);
    const ownerId = h.seed.ownerPlayerId;
    if (!ownerId) throw new Error('owner not seeded');
    const minted = mintApiToken();
    await h.db.insert(playerApiTokens).values({
      id: minted.id,
      playerId: ownerId,
      name: `unknown-route-${minted.id.slice(0, 8)}`,
      tokenHash: minted.tokenHash,
      scopes: ['events:view'],
    });
    bearer = `Bearer ${minted.plaintext}`;
  });
  afterAll(async () => {
    await h.cleanup();
  });

  it('answers an anonymous caller with 404 not_found and no already-sent warning', async () => {
    logLines.length = 0;
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/definitely-missing' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
    expect(logLines.join('')).not.toContain('FST_ERR_REP_ALREADY_SENT');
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

  it('answers a Bearer-token caller with 404 not_found', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/definitely-missing',
      headers: { authorization: bearer },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });
});
