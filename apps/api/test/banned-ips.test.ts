import { bannedIpRules, players, roleSquadPermissions, roles } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidatePermissionCache } from '../src/lib/rbac.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

const OWNER_STEAM_ID = 76561198000009104n;

let h: IntegrationHarness;
let ownerRoleId: string;
const createdRoleIds: string[] = [];

// One app + database per file; each test resets only what this file mutates
// (the rules table and the owner's role), like banned-names.test.ts.
beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID }, seedOwnerGuard: true });
  const [ownerRole] = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  if (!ownerRole) throw new Error('Owner role missing');
  ownerRoleId = ownerRole.id;
});

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(async () => {
  await h.db.delete(bannedIpRules);
  await h.db
    .update(players)
    .set({ roleId: ownerRoleId })
    .where(eq(players.steamId64, OWNER_STEAM_ID));
  for (const id of createdRoleIds.splice(0)) {
    await h.db.delete(roles).where(eq(roles.id, id));
  }
  invalidatePermissionCache(h.seed.ownerPlayerId!);
});

/** Moves the seeded owner onto a fresh custom role and logs in as it. */
async function asRole(opts: { squadBan: boolean }): Promise<string> {
  const roleId = uuidv7();
  createdRoleIds.push(roleId);
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: opts.squadBan ? 'IpBanner' : 'IpViewer',
      color: 'red',
      isSystemRole: false,
      panelAccess: true,
    });
    if (opts.squadBan) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: 'ban' });
    }
  });
  await h.db
    .update(players)
    .set({ roleId })
    .where(eq(players.steamId64, h.seed.ownerSteamId64 ?? OWNER_STEAM_ID));
  invalidatePermissionCache(h.seed.ownerPlayerId!);
  return loginAsOwner(h);
}

async function createRule(
  cookie: string,
  payload: Record<string, unknown>,
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/banned-ips',
    headers: { cookie },
    payload,
  });
  return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
}

describe('GET /api/v1/banned-ips', () => {
  it('401 without cookie', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/banned-ips' });
    expect(res.statusCode).toBe(401);
  });

  it('returns empty list with can_mutate=true for owner', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/banned-ips',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: unknown[]; total: number; can_mutate: boolean };
    expect(body.items).toEqual([]);
    expect(body.can_mutate).toBe(true);
  });

  it('can_mutate=false for a role without the squad ban permission', async () => {
    const cookie = await asRole({ squadBan: false });
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/banned-ips',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { can_mutate: boolean }).can_mutate).toBe(false);
  });
});

describe('POST /api/v1/banned-ips', () => {
  it('creates an exact-IP rule and a CIDR rule', async () => {
    const cookie = await loginAsOwner(h);
    const exact = await createRule(cookie, { pattern: '203.0.113.7', reason: 'скрипты' });
    expect(exact.statusCode).toBe(201);
    expect(exact.body).toMatchObject({
      pattern: '203.0.113.7',
      reason: 'скрипты',
      is_active: true,
    });
    const cidr = await createRule(cookie, { pattern: '198.51.100.0/24' });
    expect(cidr.statusCode).toBe(201);
  });

  it('rejects malformed patterns with 422', async () => {
    const cookie = await loginAsOwner(h);
    for (const pattern of ['not-an-ip', '10.0.0.0/33', '256.1.1.1', '2001:db8::1/129']) {
      const res = await createRule(cookie, { pattern });
      expect(res.statusCode).toBe(422);
      expect(res.body.error).toBe('invalid_pattern');
    }
  });

  it('409 on a duplicate pattern', async () => {
    const cookie = await loginAsOwner(h);
    await createRule(cookie, { pattern: '203.0.113.7' });
    const res = await createRule(cookie, { pattern: '203.0.113.7' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe('rule_already_exists');
  });

  it('403 without the squad ban permission', async () => {
    const cookie = await asRole({ squadBan: false });
    const res = await createRule(cookie, { pattern: '203.0.113.7' });
    expect(res.statusCode).toBe(403);
  });
});

describe('PATCH/DELETE /api/v1/banned-ips/:id', () => {
  it('deactivates a rule and deletes it', async () => {
    const cookie = await loginAsOwner(h);
    const created = await createRule(cookie, { pattern: '203.0.113.9' });
    const id = String(created.body.id);

    const patch = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-ips/${id}`,
      headers: { cookie },
      payload: { is_active: false },
    });
    expect(patch.statusCode).toBe(200);
    expect((patch.json() as { is_active: boolean }).is_active).toBe(false);

    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/banned-ips/${id}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(200);
    expect((del.json() as { ok: boolean }).ok).toBe(true);
  });

  it('404 for a missing rule', async () => {
    const cookie = await loginAsOwner(h);
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/banned-ips/${uuidv7()}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /api/v1/banned-ips/check', () => {
  it('reports a match for covered IPs only', async () => {
    const cookie = await loginAsOwner(h);
    await createRule(cookie, { pattern: '198.51.100.0/24', reason: 'ферма' });
    await createRule(cookie, { pattern: '192.0.2.1', is_active: false });

    const hit = await h.app.inject({
      method: 'GET',
      url: '/api/v1/banned-ips/check?ip=198.51.100.77',
      headers: { cookie },
    });
    expect((hit.json() as { matched: boolean }).matched).toBe(true);

    const miss = await h.app.inject({
      method: 'GET',
      url: '/api/v1/banned-ips/check?ip=198.51.101.77',
      headers: { cookie },
    });
    expect((miss.json() as { matched: boolean }).matched).toBe(false);

    // Inactive rules never match.
    const inactive = await h.app.inject({
      method: 'GET',
      url: '/api/v1/banned-ips/check?ip=192.0.2.1',
      headers: { cookie },
    });
    expect((inactive.json() as { matched: boolean }).matched).toBe(false);
  });
});
