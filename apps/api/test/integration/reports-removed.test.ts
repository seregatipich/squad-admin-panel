import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const OWNER_STEAM = testSteamId(340001);

let h: IntegrationHarness;
let ownerCookie: string;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'ReportsRemovedOwner' },
  });
  ownerCookie = await loginAsOwner(h);
}, 60_000);

afterAll(async () => {
  await h.cleanup();
}, 60_000);

describeIfDb('reports module removed', () => {
  it('GET /api/v1/reports answers 404', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/reports',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it('GET /api/v1/players/:playerId/ban-alt-warning answers 404', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/players/019e1000-0000-7000-8000-000000000099/ban-alt-warning',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(404);
  });
});
