import cookie from '@fastify/cookie';
import { getTableName, type Table } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mintApiToken } from '../src/lib/api-tokens.js';
import { invalidateAllPermissionCaches, invalidatePermissionCache } from '../src/lib/rbac.js';
import { createSession, revokeSession } from '../src/lib/sessions.js';
import authPlugin, { SESSION_COOKIE } from '../src/plugins/auth.js';

/**
 * The auth hook used to `SELECT … FROM players` on every authenticated request
 * before reading the 30 s permission cache. The player's identity now lives in
 * that cache entry, so a warm request costs the session lookup (Redis) and no
 * Postgres query, while revocation still takes effect at once: the session and
 * the API-token row are read on every request, never from the auth cache.
 *
 * The database below records every query the hook issues, keyed by table, so
 * the tests can assert on query counts without a live Postgres.
 */

const PLAYER_ID = '0190a7c4-0000-7000-8000-000000000001';
const STEAM_ID = 76561198000009100n;

interface RecordedQuery {
  kind: 'select' | 'execute' | 'insert' | 'update' | 'delete';
  table: string;
}

interface FakeState {
  playerExists: boolean;
  canonicalName: string;
  role: 'owner' | 'none';
  sessionRow: Record<string, unknown> | null;
  tokenRow: { id: string; playerId: string; scopes: string[] } | null;
}

function makeFakeDb(state: FakeState) {
  const queries: RecordedQuery[] = [];
  const rowsFor = (table: string): unknown[] => {
    if (table === 'sessions') return state.sessionRow ? [state.sessionRow] : [];
    if (table === 'player_api_tokens') return state.tokenRow ? [state.tokenRow] : [];
    if (table === 'players' && state.playerExists) {
      return [{ id: PLAYER_ID, steamId64: STEAM_ID, canonicalName: state.canonicalName }];
    }
    return [];
  };
  const db = {
    select: () => ({
      from: (table: Table) => {
        const name = getTableName(table);
        const run = async () => {
          queries.push({ kind: 'select', table: name });
          return rowsFor(name);
        };
        return {
          where: () => ({
            limit: run,
            // biome-ignore lint/suspicious/noThenProperty: mirrors drizzle's awaitable query builder.
            then: (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown) =>
              run().then(resolve, reject),
          }),
        };
      },
    }),
    execute: async () => {
      queries.push({ kind: 'execute', table: 'players' });
      if (!state.playerExists) return [];
      const owner = state.role === 'owner';
      return [
        {
          player_id: PLAYER_ID,
          steam_id64: String(STEAM_ID),
          canonical_name: state.canonicalName,
          role_id: owner ? 'role-owner' : null,
          role_name: owner ? 'Owner' : null,
          is_system_role: owner,
          panel_access: owner,
          squad_permissions: [],
        },
      ];
    },
    insert: (table: Table) => ({
      values: async (values: Record<string, unknown>) => {
        queries.push({ kind: 'insert', table: getTableName(table) });
        if (getTableName(table) === 'sessions') state.sessionRow = values;
      },
    }),
    update: (table: Table) => ({
      set: () => ({
        where: async () => {
          queries.push({ kind: 'update', table: getTableName(table) });
        },
      }),
    }),
    delete: (table: Table) => ({
      where: async () => {
        queries.push({ kind: 'delete', table: getTableName(table) });
        if (getTableName(table) === 'sessions') state.sessionRow = null;
      },
    }),
  };
  return { db, queries };
}

/** The `get`/`set`/`del` subset of ioredis the session and auth code call. */
function makeFakeRedis() {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    del: async (...keys: string[]) => {
      for (const key of keys) store.delete(key);
      return keys.length;
    },
  };
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  invalidateAllPermissionCaches();
  vi.useRealTimers();
});

async function buildApp(overrides: Partial<FakeState> = {}) {
  const state: FakeState = {
    playerExists: true,
    canonicalName: 'Owner',
    role: 'owner',
    sessionRow: null,
    tokenRow: null,
    ...overrides,
  };
  const { db, queries } = makeFakeDb(state);
  const redis = makeFakeRedis();
  app = Fastify({ logger: false });
  app.decorate('db', db as never);
  app.decorate('redis', redis as never);
  app.decorate('config', {
    SESSION_TTL_SECONDS: 21600,
    SESSION_TOUCH_THROTTLE_SECONDS: 60,
  } as never);
  await app.register(cookie, { secret: 'a'.repeat(48) });
  await app.register(authPlugin);
  app.get('/api/v1/probe', async (req) => ({
    player_id: req.user?.playerId,
    steam_id64: String(req.user?.steamId64),
    canonical_name: req.user?.canonicalName,
    is_owner: req.user?.permissions.isOwner,
  }));
  await app.ready();
  return { state, db, redis, queries };
}

async function login(ctx: Awaited<ReturnType<typeof buildApp>>) {
  const { token, session } = await createSession(ctx.db as never, ctx.redis as never, {
    playerId: PLAYER_ID,
    ip: null,
    userAgent: 'test',
    ttlMs: 21_600_000,
  });
  return { token, sessionId: session.id };
}

function probeWithCookie(token: string) {
  return app?.inject({
    method: 'GET',
    url: '/api/v1/probe',
    cookies: { [SESSION_COOKIE]: token },
  });
}

/** Requests until the session cache and the touch throttle are both warm. */
async function warmUp(token: string) {
  for (let i = 0; i < 2; i++) expect((await probeWithCookie(token))?.statusCode).toBe(200);
}

describe('auth hook query budget', () => {
  it('serves a warm session request without any Postgres query', async () => {
    const ctx = await buildApp();
    const { token } = await login(ctx);
    await warmUp(token);
    ctx.queries.length = 0;

    const res = await probeWithCookie(token);

    expect(res?.statusCode).toBe(200);
    expect(res?.json()).toEqual({
      player_id: PLAYER_ID,
      steam_id64: String(STEAM_ID),
      canonical_name: 'Owner',
      is_owner: true,
    });
    expect(ctx.queries).toEqual([]);
  });

  it('reads the player identity and role in one query when the cache is cold', async () => {
    const ctx = await buildApp();
    const { token } = await login(ctx);
    await warmUp(token);
    invalidateAllPermissionCaches();
    ctx.queries.length = 0;

    expect((await probeWithCookie(token))?.statusCode).toBe(200);

    expect(ctx.queries.filter((q) => q.table === 'players')).toEqual([
      { kind: 'execute', table: 'players' },
    ]);
  });

  it('rejects a revoked session on the very next request despite a warm auth cache', async () => {
    const ctx = await buildApp();
    const { token, sessionId } = await login(ctx);
    await warmUp(token);

    await revokeSession(ctx.db as never, ctx.redis as never, sessionId);

    expect((await probeWithCookie(token))?.statusCode).toBe(401);
  });

  it('reflects a role change as soon as the role route invalidates the entry', async () => {
    const ctx = await buildApp();
    const { token } = await login(ctx);
    await warmUp(token);

    ctx.state.role = 'none';
    invalidatePermissionCache(PLAYER_ID);

    // A `panel` session whose owner lost `panel_access` is downgraded to anonymous.
    expect((await probeWithCookie(token))?.statusCode).toBe(401);
  });

  it('picks up an out-of-process change (role, name, deleted player) within the 30 s TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ctx = await buildApp();
    const { token } = await login(ctx);
    await warmUp(token);

    ctx.state.canonicalName = 'Renamed';
    expect((await probeWithCookie(token))?.json()).toMatchObject({ canonical_name: 'Owner' });

    vi.setSystemTime(Date.now() + 31_000);
    expect((await probeWithCookie(token))?.json()).toMatchObject({ canonical_name: 'Renamed' });

    ctx.state.playerExists = false;
    vi.setSystemTime(Date.now() + 31_000);
    expect((await probeWithCookie(token))?.statusCode).toBe(401);
  });
});

describe('auth hook query budget — API token', () => {
  function probeWithBearer(plaintext: string) {
    return app?.inject({
      method: 'GET',
      url: '/api/v1/probe',
      headers: { authorization: `Bearer ${plaintext}` },
    });
  }

  it('costs one token lookup and no players query once warm', async () => {
    const minted = mintApiToken();
    const ctx = await buildApp({
      tokenRow: { id: minted.id, playerId: PLAYER_ID, scopes: ['server:view'] },
    });
    expect((await probeWithBearer(minted.plaintext))?.statusCode).toBe(200);
    ctx.queries.length = 0;

    const res = await probeWithBearer(minted.plaintext);

    expect(res?.statusCode).toBe(200);
    expect(res?.json()).toMatchObject({ player_id: PLAYER_ID, is_owner: false });
    expect(ctx.queries).toEqual([{ kind: 'select', table: 'player_api_tokens' }]);
  });

  it('rejects a revoked token on the very next request despite a warm auth cache', async () => {
    const minted = mintApiToken();
    const ctx = await buildApp({
      tokenRow: { id: minted.id, playerId: PLAYER_ID, scopes: ['server:view'] },
    });
    expect((await probeWithBearer(minted.plaintext))?.statusCode).toBe(200);

    // The real query filters on `revoked_at IS NULL`, so a revoked token reads no row.
    ctx.state.tokenRow = null;

    expect((await probeWithBearer(minted.plaintext))?.statusCode).toBe(401);
  });

  it("stops authenticating once the owner's role loses panel access", async () => {
    const minted = mintApiToken();
    const ctx = await buildApp({
      tokenRow: { id: minted.id, playerId: PLAYER_ID, scopes: ['server:view'] },
    });
    expect((await probeWithBearer(minted.plaintext))?.statusCode).toBe(200);

    ctx.state.role = 'none';
    invalidatePermissionCache(PLAYER_ID);

    expect((await probeWithBearer(minted.plaintext))?.statusCode).toBe(401);
  });
});
