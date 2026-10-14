import { randomUUID } from 'node:crypto';
import { playerApiTokens, players, roles } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidatePermissionCache } from '../src/lib/rbac.js';
import { createSession } from '../src/lib/sessions.js';
import { REVOKED_TOKENS_LISTED } from '../src/routes/me-tokens.js';
import { auditLogMark, expectAuditRowSince } from './helpers/audit-since.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

const OWNER_STEAM_ID = 76561198000001000n;

let h: IntegrationHarness;
let cookie: string;
let auditMark: bigint;

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
  cookie = await loginAsOwner(h);
});

beforeEach(async () => {
  // The list and the 25-active-token cap are per owner, so every case starts
  // with the seeded owner holding no tokens at all.
  await h.db.delete(playerApiTokens);
  auditMark = await auditLogMark(h.db);
});

afterAll(async () => {
  await h?.cleanup();
});

describe('GET /api/v1/me/tokens', () => {
  it('401 without cookie', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/me/tokens' });
    expect(res.statusCode).toBe(401);
  });

  it('returns empty array initially, then lists created tokens without hash/plaintext', async () => {
    const empty = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me/tokens',
      headers: { cookie },
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual([]);

    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'CI bot', scopes: ['server:view'] },
    });
    expect(create.statusCode).toBe(201);

    const list = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me/tokens',
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    const row = body[0] as Record<string, unknown>;
    expect(row).not.toHaveProperty('plaintext');
    expect(row).not.toHaveProperty('token_hash');
    expect(row).not.toHaveProperty('tokenHash');
    expect(row.name).toBe('CI bot');
    expect(row.scopes).toEqual(['server:view']);
    expect(row.revoked_at).toBeNull();
  });
});

describe('POST /api/v1/me/tokens', () => {
  it('mints sqp_-prefixed plaintext exactly once and persists hash only', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'release script', scopes: ['server:view', 'audit:view'] },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { id: string; plaintext: string; scopes: string[] };
    expect(body.plaintext.startsWith('sqp_')).toBe(true);
    expect(body.scopes).toEqual(['server:view', 'audit:view']);

    const stored = await h.db.select().from(playerApiTokens).where(eq(playerApiTokens.id, body.id));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.tokenHash).not.toBe(body.plaintext);

    await expectAuditRowSince(h.db, auditMark, {
      action: 'user.api_token.create',
      resource: 'api_token',
    });
  });

  it('rejects scopes the caller does not have (422 invalid_scopes)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'bad', scopes: ['definitely:not:a:permission'] },
    });
    expect(res.statusCode).toBe(422);
    const body = res.json() as { error: string; unknown: string[]; not_granted: string[] };
    expect(body.error).toBe('invalid_scopes');
    expect(body.unknown).toEqual(['definitely:not:a:permission']);
  });

  it('accepts empty scopes array', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'introspect-only', scopes: [] },
    });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { scopes: string[] }).scopes).toEqual([]);
  });

  it('400 when name is empty string', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: '', scopes: [] },
    });
    expect(res.statusCode).toBe(400);
  });

  it('401 when not authenticated', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      payload: { name: 'unauthenticated', scopes: [] },
    });
    expect(res.statusCode).toBe(401);
  });

  /** A panel player whose role has `panel_access` and the given infrastructure flag. */
  async function sessionOfRole(opts: {
    steamId64: bigint;
    canManageInfrastructure: boolean;
  }): Promise<{ cookie: string; playerId: string }> {
    const roleId = uuidv7();
    await h.db.insert(roles).values({
      id: roleId,
      name: `TokenRole-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: true,
      canManageInfrastructure: opts.canManageInfrastructure,
    });
    const [player] = await h.db
      .insert(players)
      .values({
        steamId64: opts.steamId64,
        canonicalName: `Tok${String(opts.steamId64).slice(-6)}`,
        canonicalNameNormalized: `tok${String(opts.steamId64).slice(-6)}`,
        roleId,
      })
      .returning({ id: players.id });
    if (!player) throw new Error('failed to seed the token-role player');
    invalidatePermissionCache(player.id);
    const { token } = await createSession(h.db, h.redis, {
      playerId: player.id,
      ip: null,
      userAgent: 'me-tokens-test',
      ttlMs: 21_600_000,
    });
    return { cookie: `__Host-sid=${token}`, playerId: player.id };
  }

  // regression: api_token:create was catalogued as dangerous but no route required it,
  // so any signed-in panel user could mint tokens
  it('403 for a panel user whose role lacks api_token:create, and no token is stored', async () => {
    const plain = await sessionOfRole({
      steamId64: 76561198000001101n,
      canManageInfrastructure: false,
    });

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie: plain.cookie },
      payload: { name: 'sneaky', scopes: [] },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: ['api_token:create'] });
    const stored = await h.db
      .select({ id: playerApiTokens.id })
      .from(playerApiTokens)
      .where(eq(playerApiTokens.playerId, plain.playerId));
    expect(stored).toHaveLength(0);
  });

  it('201 for a role that holds api_token:create through can_manage_infrastructure', async () => {
    const infra = await sessionOfRole({
      steamId64: 76561198000001102n,
      canManageInfrastructure: true,
    });

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie: infra.cookie },
      payload: { name: 'infra-token', scopes: [] },
    });

    expect(res.statusCode).toBe(201);
  });

  it('409 when 25 active tokens already exist', async () => {
    for (let i = 0; i < 25; i++) {
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/v1/me/tokens',
        headers: { cookie },
        payload: { name: `token-${i}`, scopes: [] },
      });
      expect(r.statusCode).toBe(201);
    }
    const over = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'over-limit', scopes: [] },
    });
    expect(over.statusCode).toBe(409);
    expect(over.json()).toMatchObject({ error: 'too_many_active_tokens' });
  });
});

describe('token limits under load (#70)', () => {
  it('never exceeds 25 active tokens when creates race', async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        h.app.inject({
          method: 'POST',
          url: '/api/v1/me/tokens',
          headers: { cookie },
          payload: { name: `race-${i}`, scopes: [] },
        }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(25);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(5);
    const active = await h.db
      .select({ id: playerApiTokens.id })
      .from(playerApiTokens)
      .where(isNull(playerApiTokens.revokedAt));
    expect(active).toHaveLength(25);
  });

  it('lists every active token but only the most recently revoked ones', async () => {
    const ownerId = h.seed.ownerPlayerId;
    if (!ownerId) throw new Error('seed owner missing');
    const revokedAt = new Date();
    await h.db.insert(playerApiTokens).values(
      Array.from({ length: REVOKED_TOKENS_LISTED + 10 }, (_, i) => ({
        id: randomUUID(),
        playerId: ownerId,
        name: `revoked-${i}`,
        tokenHash: `hash-revoked-${i}-${randomUUID()}`,
        scopes: [],
        revokedAt,
      })),
    );
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'still-active', scopes: [] },
    });
    expect(create.statusCode).toBe(201);

    const list = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me/tokens',
      headers: { cookie },
    });
    const body = list.json() as Array<{ name: string; revoked_at: string | null }>;
    expect(body.filter((t) => t.revoked_at !== null)).toHaveLength(REVOKED_TOKENS_LISTED);
    expect(body.some((t) => t.name === 'still-active' && t.revoked_at === null)).toBe(true);
  });
});

describe('DELETE /api/v1/me/tokens/:id', () => {
  it('revokes own token (sets revoked_at, keeps row for audit FK)', async () => {
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'kill-me', scopes: ['server:view'] },
    });
    const id = (create.json() as { id: string }).id;

    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/me/tokens/${id}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true });

    const stored = await h.db.select().from(playerApiTokens).where(eq(playerApiTokens.id, id));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.revokedAt).not.toBeNull();

    const stillActive = await h.db
      .select()
      .from(playerApiTokens)
      .where(and(eq(playerApiTokens.id, id), isNull(playerApiTokens.revokedAt)));
    expect(stillActive).toHaveLength(0);

    await assertAuditRow(h, {
      action: 'user.api_token.revoke',
      resource: 'api_token',
      targetId: id,
    });
  });

  it('returns 404 for unknown id', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/me/tokens/01939a8b-0000-7000-8000-000000000000',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it('401 when not authenticated', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/me/tokens/01939a8b-0000-7000-8000-000000000001',
    });
    expect(res.statusCode).toBe(401);
  });

  it('idempotent: second revoke returns ok with already_revoked flag', async () => {
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'twice', scopes: [] },
    });
    const id = (create.json() as { id: string }).id;
    await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/me/tokens/${id}`,
      headers: { cookie },
    });
    const second = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/me/tokens/${id}`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ ok: true, already_revoked: true });
  });
});
