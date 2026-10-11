import { roles, vipTiers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

/**
 * `vip_tiers.name` is unique. Creating a duplicate is covered by
 * `vip-tiers.test.ts`; renaming a tier onto another tier's name must answer the
 * same 409 instead of a 500 from the unique-violation.
 */

let h: IntegrationHarness;
let tierRoleId: string;

async function createTier(cookie: string, name: string): Promise<string> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/vip-tiers',
    headers: { cookie },
    payload: { name, role_id: tierRoleId },
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ id: string }>().id;
}

describeIfDb('PUT /api/v1/vip-tiers/:id name conflict', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(188300) } });
    tierRoleId = uuidv7();
    await h.db.insert(roles).values({ id: tierRoleId, name: `RenameTierRole-${tierRoleId}` });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('answers 409 vip_tier_name_taken and leaves the tier unchanged when renamed onto another tier', async () => {
    const cookie = await loginAsOwner(h);
    await createTier(cookie, 'Rename Gold');
    const silverId = await createTier(cookie, 'Rename Silver');

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/vip-tiers/${silverId}`,
      headers: { cookie },
      payload: { name: 'Rename Gold' },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'vip_tier_name_taken' });
    const [silver] = await h.db.select().from(vipTiers).where(eq(vipTiers.id, silverId));
    expect(silver?.name).toBe('Rename Silver');
  });

  it('lets a tier keep its own name in an update', async () => {
    const cookie = await loginAsOwner(h);
    const id = await createTier(cookie, 'Rename Keeper');

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/vip-tiers/${id}`,
      headers: { cookie },
      payload: { name: 'Rename Keeper', description: 'same name, new text' },
    });

    expect(res.statusCode).toBe(200);
  });
});
