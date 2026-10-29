import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const OWNER_STEAM = testSteamId(917101);

let h: IntegrationHarness;
let ownerCookie: string;

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM } });
  ownerCookie = await loginAsOwner(h);
}, 60_000);

afterAll(async () => {
  await h.cleanup();
}, 60_000);

// The alert_rules CHECK lists the four types; the API's own enum must refuse every other type
// first, so a create with one is a 400, never the 500 of a CHECK violation.
describeIfDb('alert rule type', () => {
  it.each(['role_expiring', 'bogus'])(
    'refuses to create a rule of type %s with 400',
    async (type) => {
      const post = await h.app.inject({
        method: 'POST',
        url: '/api/v1/alert-rules',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ name: 'Unknown type', type }),
      });
      expect(post.statusCode).toBe(400);
    },
  );
});
