import * as dbSchema from '@squad/db/schema';
import { players, rolePermissions, roles, servers } from '@squad/db/schema';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { currentRoleEtag } from '../helpers/role-etag.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  makeFakeBridge,
} from '../integration/harness.js';

const OWNER_STEAM = testSteamId(600001);

/**
 * Hostile inputs. `roleNameValid` / `slugValid` say whether the request schema
 * (not the database) accepts the payload as a role name / server slug: a payload
 * the schema accepts must reach the database and come back byte for byte, which
 * is what proves it was bound as a parameter and not spliced into the statement.
 */
const PAYLOADS = [
  { value: "'; DROP TABLE players; --", roleNameValid: true, slugValid: false },
  { value: "1' OR '1'='1", roleNameValid: true, slugValid: false },
  { value: "admin'--", roleNameValid: true, slugValid: false },
  {
    value: "'); DELETE FROM roles WHERE name = 'Owner'; --",
    roleNameValid: true,
    slugValid: false,
  },
  { value: '../../../etc/passwd', roleNameValid: false, slugValid: false },
  { value: '<script>alert(1)</script>', roleNameValid: false, slugValid: false },
  { value: 'null', roleNameValid: true, slugValid: true },
  { value: '0', roleNameValid: true, slugValid: true },
  { value: "' UNION SELECT 1,2,3 --", roleNameValid: false, slugValid: false },
];

let h: IntegrationHarness;
let sql2: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof dbSchema>>;

let ownerCookie: string;
let createdRoleId: string;

async function login(steamId: bigint): Promise<string> {
  const [row] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, steamId))
    .limit(1);
  if (!row) throw new Error(`Player not found for steamId ${steamId}`);
  invalidatePermissionCache(row.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent: 'sql-injection-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

async function tablesExist(): Promise<boolean> {
  const rows = await db.execute<{ count: string }>(
    sql`SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('players', 'roles', 'sessions')`,
  );
  const count = Number((rows as unknown as { count: string }[])[0]?.count ?? 0);
  return count >= 3;
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM },
    bridge: makeFakeBridge(),
  });
  sql2 = postgres(h.url, { max: 2, onnotice: () => undefined });
  db = drizzle(sql2, { schema: dbSchema }) as unknown as ReturnType<
    typeof drizzle<typeof dbSchema>
  >;

  ownerCookie = await login(OWNER_STEAM);

  createdRoleId = uuidv7();
  await db.insert(roles).values({
    id: createdRoleId,
    name: `sqli-test-role-${createdRoleId}`,
    color: 'neutral',
    isSystemRole: false,
  });
}, 60_000);

afterAll(async () => {
  await db
    .delete(rolePermissions)
    .where(eq(rolePermissions.roleId, createdRoleId))
    .catch(() => undefined);
  await db
    .delete(roles)
    .where(eq(roles.id, createdRoleId))
    .catch(() => undefined);
  await sql2.end({ timeout: 5 }).catch(() => undefined);
  await h.cleanup();
}, 60_000);

/** The schema survived and the seeded Owner role was not deleted by a stacked statement. */
async function expectDatabaseIntact(): Promise<void> {
  expect(await tablesExist()).toBe(true);
  const owners = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, 'Owner'));
  expect(owners).toHaveLength(1);
}

/** Hostile payloads are never a valid request, so the schema must answer 400 and nothing else. */
function expectValidationError(res: { statusCode: number; body: string }): void {
  expect(res.statusCode, res.body).toBe(400);
  expect(JSON.parse(res.body)).toMatchObject({ error: 'validation_failed' });
}

describe('SQL injection — GET /api/v1/players?q=<payload>', () => {
  // A tautology such as `' OR '1'='1` would list every player. The control proves there are
  // players to leak, and each payload must return exactly what a name nobody has returns.
  it('has players to leak', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/players',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ total: number }>().total).toBeGreaterThan(0);
  });

  it('returns nothing for a name nobody has (the control)', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players?q=${uuidv7()}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [], total: 0 });
  });

  for (const { value } of PAYLOADS) {
    it(`finds no player for q="${value}"`, async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/players?q=${encodeURIComponent(value)}`,
        headers: { cookie: ownerCookie },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ items: [], total: 0 });
      await expectDatabaseIntact();
    });
  }
});

describe('SQL injection — GET /api/v1/players/:playerId', () => {
  for (const { value } of PAYLOADS) {
    it(`rejects playerId path="${value}" as an invalid GUID`, async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/players/${encodeURIComponent(value)}`,
        headers: { cookie: ownerCookie },
      });
      expectValidationError(res);
      await expectDatabaseIntact();
    });
  }
});

describe('SQL injection — POST /api/v1/roles (name body)', () => {
  for (const { value, roleNameValid } of PAYLOADS) {
    it(`${roleNameValid ? 'stores' : 'rejects'} name="${value}"`, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/roles',
        headers: { cookie: ownerCookie },
        payload: { name: value, color: 'neutral', permissions: [] },
      });

      if (!roleNameValid) {
        expectValidationError(res);
        const stored = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, value));
        expect(stored).toHaveLength(0);
      } else {
        expect(res.statusCode, res.body).toBe(201);
        const created = res.json<{ id: string }>();
        const [stored] = await db
          .select({ name: roles.name })
          .from(roles)
          .where(eq(roles.id, created.id));
        expect(stored?.name).toBe(value);
        await db.delete(rolePermissions).where(eq(rolePermissions.roleId, created.id));
        await db.delete(roles).where(eq(roles.id, created.id));
      }
      await expectDatabaseIntact();
    });
  }
});

describe('SQL injection — PUT /api/v1/roles/:id (name body)', () => {
  for (const { value, roleNameValid } of PAYLOADS) {
    it(`${roleNameValid ? 'renames to' : 'rejects'} name="${value}"`, async () => {
      const freshId = uuidv7();
      const originalName = `sqli-put-${freshId}`;
      await db.insert(roles).values({
        id: freshId,
        name: originalName,
        color: 'neutral',
        isSystemRole: false,
      });

      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/roles/${freshId}`,
        headers: { cookie: ownerCookie },
        payload: { expected_etag: await currentRoleEtag(h, freshId), name: value },
      });

      const [stored] = await db
        .select({ name: roles.name })
        .from(roles)
        .where(eq(roles.id, freshId));
      if (roleNameValid) {
        expect(res.statusCode, res.body).toBe(200);
        expect(stored?.name).toBe(value);
      } else {
        expectValidationError(res);
        expect(stored?.name).toBe(originalName);
      }
      await expectDatabaseIntact();

      await db.delete(rolePermissions).where(eq(rolePermissions.roleId, freshId));
      await db.delete(roles).where(eq(roles.id, freshId));
    });
  }
});

describe('SQL injection — POST /api/v1/servers (slug body)', () => {
  for (const [index, { value, slugValid }] of PAYLOADS.entries()) {
    it(`${slugValid ? 'creates a server with' : 'rejects'} slug="${value}"`, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie: ownerCookie },
        // Distinct ports per case, so the only thing that can fail is the slug.
        payload: {
          display_name: 'SQLi Slug Test',
          slug: value,
          game_port: 7800 + index * 10,
          query_port: 27200 + index * 10,
          beacon_port: 15100 + index * 10,
          rcon_port: 21200 + index * 10,
          max_players: 80,
          tickrate: 50,
          multihome: '0.0.0.0',
        },
      });

      const stored = await db
        .select({ id: servers.id })
        .from(servers)
        .where(eq(servers.slug, value));
      if (slugValid) {
        expect(res.statusCode, res.body).toBe(201);
        expect(stored.map((row) => row.id)).toEqual([res.json<{ id: string }>().id]);
      } else {
        expectValidationError(res);
        expect(stored).toHaveLength(0);
      }
      await expectDatabaseIntact();
    });
  }
});

// `/api/v1/audit` has no free-text filter; its one string-typed input is the keyset
// `cursor`, which is validated as digits only.
describe('SQL injection — GET /api/v1/audit?cursor=<payload>', () => {
  for (const { value } of PAYLOADS) {
    const isDigits = /^\d+$/.test(value);

    it(`${isDigits ? 'treats' : 'rejects'} cursor="${value}"${isDigits ? ' as an id below every row' : ''}`, async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/audit?cursor=${encodeURIComponent(value)}`,
        headers: { cookie: ownerCookie },
      });

      if (isDigits) {
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json<{ items: unknown[] }>().items).toEqual([]);
      } else {
        expectValidationError(res);
      }
      await expectDatabaseIntact();
    });
  }
});

describe('SQL injection — PUT /api/v1/players/:playerId/role (role_id body)', () => {
  for (const { value } of PAYLOADS) {
    it(`rejects role_id="${value}" as an invalid GUID and leaves the player's role alone`, async () => {
      const steamId = testSteamId(600100);
      const stub = 'SQLiPlayer';
      await db
        .insert(players)
        .values({
          steamId64: steamId,
          canonicalName: stub,
          canonicalNameNormalized: stub.toLowerCase(),
          roleId: null,
        })
        .onConflictDoNothing();
      const [playerRow] = await db
        .select({ id: players.id })
        .from(players)
        .where(eq(players.steamId64, steamId))
        .limit(1);
      if (!playerRow) throw new Error('Player not found after insert');

      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/players/${playerRow.id}/role`,
        headers: { cookie: ownerCookie },
        payload: { role_id: value },
      });

      expectValidationError(res);
      const [after] = await db
        .select({ roleId: players.roleId })
        .from(players)
        .where(eq(players.id, playerRow.id));
      expect(after?.roleId).toBeNull();
      await expectDatabaseIntact();
    });
  }
});
