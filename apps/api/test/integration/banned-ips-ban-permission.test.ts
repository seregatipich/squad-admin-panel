import { bannedIpRules, players, roleSquadPermissions, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness } from './harness.js';

/**
 * Banned IP rules are enforced like Squad bans, so writing them needs the
 * squad `ban` permission. `banned-ips.test.ts` proves that for POST; the same
 * guard sits on PATCH and DELETE and a role without it must leave the rule
 * untouched.
 */

const RULE_PATTERN = '203.0.113.77';

let h: IntegrationHarness;
let ruleId: string;
let withoutBanCookie: string;
let withBanCookie: string;

async function cookieForRole(steamSeed: number, grantBan: boolean): Promise<string> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: `BannedIpsRole-${grantBan ? 'ban' : 'view'}-${roleId}`,
    color: 'neutral',
    panelAccess: true,
  });
  if (grantBan) {
    await h.db.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: 'ban' });
  }
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: testSteamId(steamSeed),
      canonicalName: `BannedIps ${grantBan ? 'Banner' : 'Viewer'}`,
      canonicalNameNormalized: `bannedips ${grantBan ? 'banner' : 'viewer'}`,
      roleId,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('player seed failed');
  invalidatePermissionCache(player.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: player.id,
    ip: null,
    userAgent: 'banned-ips-permission-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

describeIfDb('banned IP rule writes need the squad ban permission', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(188400) } });
    const [rule] = await h.db
      .insert(bannedIpRules)
      .values({ pattern: RULE_PATTERN, reason: 'seeded' })
      .returning({ id: bannedIpRules.id });
    if (!rule) throw new Error('rule seed failed');
    ruleId = rule.id;
    withoutBanCookie = await cookieForRole(188401, false);
    withBanCookie = await cookieForRole(188402, true);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('refuses PATCH without the ban permission and keeps the rule as it was', async () => {
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-ips/${ruleId}`,
      headers: { cookie: withoutBanCookie },
      payload: { is_active: false, reason: 'tampered' },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required_squad_permission: 'ban' });
    const [rule] = await h.db.select().from(bannedIpRules).where(eq(bannedIpRules.id, ruleId));
    expect(rule).toMatchObject({ isActive: true, reason: 'seeded' });
  });

  it('refuses DELETE without the ban permission and keeps the rule', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/banned-ips/${ruleId}`,
      headers: { cookie: withoutBanCookie },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required_squad_permission: 'ban' });
    const rules = await h.db.select().from(bannedIpRules).where(eq(bannedIpRules.id, ruleId));
    expect(rules).toHaveLength(1);
  });

  it('lets a role holding the ban permission change and delete the rule', async () => {
    const patched = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-ips/${ruleId}`,
      headers: { cookie: withBanCookie },
      payload: { is_active: false },
    });
    expect(patched.statusCode).toBe(200);

    const deleted = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/banned-ips/${ruleId}`,
      headers: { cookie: withBanCookie },
    });
    expect(deleted.statusCode).toBe(200);
    const rules = await h.db.select().from(bannedIpRules).where(eq(bannedIpRules.id, ruleId));
    expect(rules).toEqual([]);
  });
});
