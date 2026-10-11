import { players, roles } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * Refusals of the role-member routes that no other suite exercises: the Owner
 * role cannot be handed out through `POST /roles/:id/members` or the CSV
 * import, a CSV row naming a current Owner is rejected, an assigner cannot
 * move players holding a wider role than their own, unknown roles and players
 * answer 404, and the sole Owner cannot be stripped of the role.
 */

const OWNER_STEAM = testSteamId(188700);
const ASSIGNER_STEAM = testSteamId(188701);
const WIDE_HOLDER_STEAM = testSteamId(188702);
const PLAIN_STEAM = testSteamId(188703);

let h: IntegrationHarness;
let ownerRoleId: string;
let narrowRoleId: string;
let wideRoleId: string;
let plainPlayerId: string;
let wideHolderId: string;
let assignerCookie: string;

async function seedPlayer(steam: bigint, name: string, roleId: string | null): Promise<string> {
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64: steam,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      roleId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error(`failed to seed ${name}`);
  return row.id;
}

async function seedRole(
  name: string,
  flags: { canAssignRoles?: boolean; canEditRoles?: boolean },
): Promise<string> {
  const id = uuidv7();
  await h.db.insert(roles).values({ id, name, color: 'neutral', panelAccess: true, ...flags });
  return id;
}

async function importCsv(cookie: string, roleId: string, csv: string) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/roles/${roleId}/members/import`,
    headers: { cookie },
    payload: { csv },
  });
}

describeIfDb('role member route guards', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM } });
    const [ownerRole] = await h.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
      .limit(1);
    if (!ownerRole) throw new Error('Owner role missing');
    ownerRoleId = ownerRole.id;

    narrowRoleId = await seedRole('MemberGuards Narrow', {});
    wideRoleId = await seedRole('MemberGuards Wide', { canEditRoles: true });
    const assignerRoleId = await seedRole('MemberGuards Assigner', { canAssignRoles: true });
    plainPlayerId = await seedPlayer(PLAIN_STEAM, 'MemberGuards Plain', null);
    wideHolderId = await seedPlayer(WIDE_HOLDER_STEAM, 'MemberGuards WideHolder', wideRoleId);
    const assignerId = await seedPlayer(ASSIGNER_STEAM, 'MemberGuards Assigner', assignerRoleId);
    invalidatePermissionCache(assignerId);
    const { token } = await createSession(h.db, h.redis, {
      playerId: assignerId,
      ip: null,
      userAgent: 'role-members-guards-test',
      ttlMs: 21_600_000,
    });
    assignerCookie = `__Host-sid=${token}`;
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('refuses to add a member to the Owner role, even for the Owner', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/roles/${ownerRoleId}/members`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { player_id: plainPlayerId },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'owner_assignment_forbidden' });
    const [row] = await h.db.select().from(players).where(eq(players.steamId64, PLAIN_STEAM));
    expect(row?.roleId).toBeNull();
  });

  it('refuses a CSV import into the Owner role', async () => {
    const res = await importCsv(await loginAsOwner(h), ownerRoleId, `${PLAIN_STEAM}`);

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'owner_assignment_forbidden' });
    const [row] = await h.db.select().from(players).where(eq(players.steamId64, PLAIN_STEAM));
    expect(row?.roleId).toBeNull();
  });

  it('rejects the whole CSV when a row names a current Owner and assigns nobody', async () => {
    const res = await importCsv(
      await loginAsOwner(h),
      narrowRoleId,
      `${PLAIN_STEAM}\n${OWNER_STEAM};demote`,
    );

    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({
      error: 'validation_failed',
      imported: 0,
      errors: [
        { line: 2, steam_id64: String(OWNER_STEAM), reason: 'owner_reassignment_forbidden' },
      ],
    });
    const [plain] = await h.db.select().from(players).where(eq(players.steamId64, PLAIN_STEAM));
    const [owner] = await h.db.select().from(players).where(eq(players.steamId64, OWNER_STEAM));
    expect(plain?.roleId).toBeNull();
    expect(owner?.roleId).toBe(ownerRoleId);
  });

  it('refuses a CSV import that would move a player holding a wider role than the assigner', async () => {
    const res = await importCsv(assignerCookie, narrowRoleId, `${WIDE_HOLDER_STEAM}`);

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'target_outranks_actor' });
    const [row] = await h.db.select().from(players).where(eq(players.id, wideHolderId));
    expect(row?.roleId).toBe(wideRoleId);
  });

  it('lets the same assigner import a player who holds no role', async () => {
    const res = await importCsv(assignerCookie, narrowRoleId, `${PLAIN_STEAM}`);

    expect(res.statusCode).toBe(201);
    const [row] = await h.db.select().from(players).where(eq(players.id, plainPlayerId));
    expect(row?.roleId).toBe(narrowRoleId);
  });

  it('answers 404 role_not_found for list, add, import and remove on an unknown role', async () => {
    const cookie = await loginAsOwner(h);
    const unknownRoleId = uuidv7();
    const expected = { error: 'role_not_found' };

    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/roles/${unknownRoleId}/members`,
      headers: { cookie },
    });
    const add = await h.app.inject({
      method: 'POST',
      url: `/api/v1/roles/${unknownRoleId}/members`,
      headers: { cookie },
      payload: { player_id: plainPlayerId },
    });
    const imported = await importCsv(cookie, unknownRoleId, `${PLAIN_STEAM}`);
    const remove = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/roles/${unknownRoleId}/members/${plainPlayerId}`,
      headers: { cookie },
    });

    for (const res of [list, add, imported, remove]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual(expected);
    }
  });

  it('answers 404 player_not_found when adding an unknown player', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/roles/${narrowRoleId}/members`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { player_id: uuidv7() },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'player_not_found' });
  });

  it('refuses DELETE /players/:id/role for the sole Owner and keeps the role', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/players/${h.seed.ownerPlayerId}/role`,
      headers: { cookie: await loginAsOwner(h) },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'cannot_remove_last_owner' });
    const [owner] = await h.db.select().from(players).where(eq(players.steamId64, OWNER_STEAM));
    expect(owner?.roleId).toBe(ownerRoleId);
  });
});
