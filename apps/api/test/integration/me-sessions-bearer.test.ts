import { playerApiTokens, sessions } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { mintApiToken } from '../../src/lib/api-tokens.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * Revoking sessions is a browser action: an API token has no session of its
 * own, so a leaked read-only token must not be able to log its owner out.
 */

let h: IntegrationHarness;
let authorization: string;
let ownerSessionId: string;

async function sessionRows() {
  return h.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, ownerSessionId));
}

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(188600) } });
  await loginAsOwner(h);
  const ownerId = h.seed.ownerPlayerId;
  if (!ownerId) throw new Error('owner not seeded');
  const [session] = await h.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.playerId, ownerId));
  if (!session) throw new Error('owner session missing');
  ownerSessionId = session.id;
  const minted = mintApiToken();
  await h.db.insert(playerApiTokens).values({
    id: minted.id,
    playerId: ownerId,
    name: 'me-sessions-bearer',
    tokenHash: minted.tokenHash,
    scopes: ['events:view'],
  });
  authorization = `Bearer ${minted.plaintext}`;
});

afterAll(async () => {
  await h?.cleanup();
});

describeIfDb('DELETE /api/v1/me/sessions with a bearer API token', () => {
  it('refuses to revoke one session and leaves it in place', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/me/sessions/${ownerSessionId}`,
      headers: { authorization },
    });
    expect(res.statusCode).toBe(401);
    expect(await sessionRows()).toHaveLength(1);
  });

  it('refuses to revoke every session and leaves them in place', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/me/sessions',
      headers: { authorization },
    });
    expect(res.statusCode).toBe(401);
    expect(await sessionRows()).toHaveLength(1);
  });
});
