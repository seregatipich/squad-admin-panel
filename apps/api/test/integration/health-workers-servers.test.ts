import { servers } from '@squad/db/schema';
import { heartbeatKey } from '@squad/shared-config';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

let h: IntegrationHarness;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: testSteamId(987000) },
    bridge: makeFakeBridge(),
  });
});

afterAll(async () => {
  await h?.cleanup();
});

async function seedServer(deleted: boolean): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: deleted ? 'Deleted' : 'Active',
    slug: `health-${id}`,
    deletedAt: deleted ? new Date() : null,
  });
  await h.redis.set(
    heartbeatKey(`rnsquadjs:${id}`),
    JSON.stringify({ name: `rnsquadjs:${id}`, ts: new Date().toISOString(), status: 'ok' }),
    'EX',
    30,
  );
  return id;
}

describeIfDb('GET /api/v1/health/workers', () => {
  it('lists the sidecar heartbeat of an active server but not of a soft-deleted one', async () => {
    const activeId = await seedServer(false);
    const deletedId = await seedServer(true);

    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/health/workers',
      headers: { cookie: await loginAsOwner(h) },
    });

    expect(res.statusCode).toBe(200);
    const names = res.json<{ items: Array<{ name: string }> }>().items.map((item) => item.name);
    expect(names).toContain(`rnsquadjs:${activeId}`);
    expect(names).not.toContain(`rnsquadjs:${deletedId}`);
  });
});
