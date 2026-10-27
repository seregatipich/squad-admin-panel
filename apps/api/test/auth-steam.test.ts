import cookie from '@fastify/cookie';
import type { BridgeClient } from '@squad/bridge-client';
import * as schema from '@squad/db/schema';
import { panelMeta, players, roles, sessions } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import Redis from 'ioredis';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueSetupClaim } from '../src/lib/setup-claim.js';
import steamRoutes from '../src/routes/auth-steam.js';
import { createIsolatedSchema, makeFakeBridge, runMigrations } from './integration/harness.js';
import { hostRedisUrl } from './integration/isolated-db.js';

async function buildApp(opts: { dbUrl: string; steamApiKey?: string; trustProxy?: boolean }) {
  const app = Fastify({ logger: false, trustProxy: opts.trustProxy ?? false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const sql = postgres(opts.dbUrl, { max: 2, onnotice: () => undefined });
  // biome-ignore lint/suspicious/noExplicitAny: integration test type coercion
  const db = drizzle(sql, { schema }) as any;
  const redis = new Redis(hostRedisUrl());
  app.decorate('db', db);
  app.decorate('redis', redis);
  app.decorate('bridge', makeFakeBridge() as unknown as BridgeClient);
  app.decorate('config', {
    PANEL_PUBLIC_URL: 'https://panel.test',
    STEAM_API_KEY: opts.steamApiKey ?? '',
    SESSION_TTL_SECONDS: 21600,
    SESSION_TOUCH_THROTTLE_SECONDS: 60,
    // biome-ignore lint/suspicious/noExplicitAny: partial config for isolated route test
  } as any);
  await app.register(cookie, { secret: 'a'.repeat(48) });
  await app.register(steamRoutes);
  await app.ready();
  return {
    app,
    db,
    redis,
    cleanup: async () => {
      await app.close();
      await sql.end({ timeout: 5 });
      await redis.flushdb();
      await redis.quit();
    },
  };
}

describe('GET /api/v1/auth/steam/login', () => {
  let schemaInfo: Awaited<ReturnType<typeof createIsolatedSchema>>;
  let h: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    schemaInfo = await createIsolatedSchema();
    await runMigrations(schemaInfo.url);
    h = await buildApp({ dbUrl: schemaInfo.url });
  });
  afterEach(async () => {
    await h.cleanup();
    await schemaInfo.drop();
  });

  it('redirects to steam with nonce in cookie + query', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/auth/steam/login',
      headers: { host: 'panel.test' },
    });
    expect(res.statusCode).toBe(302);
    const location = res.headers.location as string;
    expect(location).toContain('steamcommunity.com/openid/login');
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const flat = Array.isArray(cookieHeader) ? cookieHeader.join('\n') : cookieHeader;
    expect(flat).toMatch(/__Host-steam-nonce=[\w-]+/);
    expect(location).toMatch(/openid\.return_to=.*n%3D[\w-]+/);
  });

  async function storedNonce(res: { headers: Record<string, unknown> }) {
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const flat = Array.isArray(cookieHeader) ? cookieHeader.join('\n') : cookieHeader;
    const nonce = /__Host-steam-nonce=([\w-]+)/.exec(flat)?.[1];
    const raw = await h.redis.get(`steam-nonce:${nonce}`);
    return JSON.parse(raw ?? '{}') as { returnTo?: string };
  }

  it.each(['/me', 'https://evil.example/me', '//evil.example', '/settings'])(
    'stores no landing path for a return_to query (%s)',
    async (returnTo) => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/auth/steam/login?return_to=${encodeURIComponent(returnTo)}`,
        headers: { host: 'panel.test' },
      });
      expect(res.statusCode).toBe(302);
      expect((await storedNonce(res)).returnTo).toBeUndefined();
    },
  );

  describe('on a host other than PANEL_PUBLIC_URL (#150)', () => {
    let proxied: Awaited<ReturnType<typeof buildApp>>;

    beforeEach(async () => {
      proxied = await buildApp({ dbUrl: schemaInfo.url, trustProxy: true });
    });
    afterEach(async () => {
      await proxied.app.close();
    });

    it('redirects to the canonical host with the query kept, without setting the nonce cookie', async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: '/api/v1/auth/steam/login?return_to=/appeal',
        headers: { host: '127.0.0.1:3000' },
      });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(
        'https://panel.test/api/v1/auth/steam/login?return_to=/appeal',
      );
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('follows X-Forwarded-Host from a trusted peer, as the Next.js rewrite sends it', async () => {
      const res = await proxied.app.inject({
        method: 'GET',
        url: '/api/v1/auth/steam/login',
        headers: { host: 'localhost:3001', 'x-forwarded-host': '127.0.0.1:3000' },
      });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('https://panel.test/api/v1/auth/steam/login');
    });

    it('does not bounce again once the canonical host arrives through the proxy', async () => {
      const res = await proxied.app.inject({
        method: 'GET',
        url: '/api/v1/auth/steam/login',
        headers: { host: 'localhost:3001', 'x-forwarded-host': 'panel.test' },
      });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toContain('steamcommunity.com/openid/login');
      expect(String(res.headers['set-cookie'])).toMatch(/__Host-steam-nonce=/);
    });

    it('ignores X-Forwarded-Host when the proxy is not trusted', async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: '/api/v1/auth/steam/login',
        headers: { host: 'localhost:3001', 'x-forwarded-host': 'panel.test' },
      });
      expect(res.headers.location).toBe('https://panel.test/api/v1/auth/steam/login');
      expect(res.headers['set-cookie']).toBeUndefined();
    });
  });
});

describe('GET /api/v1/auth/steam/callback', () => {
  let schemaInfo: Awaited<ReturnType<typeof createIsolatedSchema>>;
  let h: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    schemaInfo = await createIsolatedSchema();
    await runMigrations(schemaInfo.url);
    h = await buildApp({ dbUrl: schemaInfo.url });
    // Most cases are about the Steam exchange, not ownership: start from a panel
    // whose first Owner is already claimed. The first-owner cases reopen the claim.
    await h.db.update(panelMeta).set({ firstOwnerClaimed: true }).where(eq(panelMeta.id, 1));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response('is_valid:true\n', { status: 200 });
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await h.cleanup();
    await schemaInfo.drop();
  });

  it('rejects when nonce cookie missing', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/auth/steam/callback?n=abc',
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects when query nonce does not match cookie', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/auth/steam/callback?n=mismatch',
      cookies: { '__Host-steam-nonce': 'expected' },
    });
    expect(res.statusCode).toBe(400);
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const headers = Array.isArray(cookieHeader) ? cookieHeader : [cookieHeader];
    const deletion = headers.find((header) => header.startsWith('__Host-steam-nonce=;'));
    expect(deletion).toMatch(/;\s*Secure/i);
    expect(deletion).toMatch(/;\s*HttpOnly/i);
    expect(deletion).toMatch(/;\s*Path=\//i);
  });

  it('rejects when redis nonce missing (expired)', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/auth/steam/callback?n=neverstored',
      cookies: { '__Host-steam-nonce': 'neverstored' },
    });
    expect(res.statusCode).toBe(400);
  });

  /** A signed-in callback URL for `steamId`, with its nonce already stored in Redis. */
  async function firstLoginRequest(steamId: string, nonce: string, extraCookies = {}) {
    await h.redis.set(
      `steam-nonce:${nonce}`,
      JSON.stringify({ ts: Date.now(), ip: null }),
      'EX',
      300,
    );
    const params = new URLSearchParams({
      n: nonce,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${steamId}`,
      'openid.identity': `https://steamcommunity.com/openid/id/${steamId}`,
      'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${nonce}`,
      'openid.response_nonce': `2026-04-25T12:00:00Z${nonce}`,
      'openid.assoc_handle': 'x',
      'openid.signed': 'signed,op_endpoint',
      'openid.sig': 'sig',
    });
    return h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${params.toString()}`,
      cookies: { '__Host-steam-nonce': nonce, ...extraCookies },
    });
  }

  async function reopenFirstOwnerClaim() {
    await h.db.update(panelMeta).set({ firstOwnerClaimed: false }).where(eq(panelMeta.id, 1));
  }

  it('first login that spent a setup claim becomes Owner: creates a panel session + sets cookie', async () => {
    await reopenFirstOwnerClaim();
    const claim = await issueSetupClaim(h.redis);

    const res = await firstLoginRequest('76561198000000099', 'happy-nonce', {
      '__Host-setup-claim': claim,
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const flat = Array.isArray(cookieHeader) ? cookieHeader.join('\n') : cookieHeader;
    expect(flat).toMatch(/__Host-sid=s_/);
    expect(flat).toMatch(/__Host-setup-claim=;/);
    expect(await h.redis.get(`setup-claim:${claim}`)).toBeNull();
    const [row] = await h.db
      .select({ roleName: roles.name })
      .from(players)
      .innerJoin(roles, eq(roles.id, players.roleId))
      .where(eq(players.steamId64, 76561198000000099n));
    expect(row?.roleName).toBe('Owner');
  });

  // regression: the first Steam login used to become Owner with no secret at all
  it.each([
    ['no setup claim cookie', {}],
    ['a forged setup claim cookie', { '__Host-setup-claim': 'never-issued' }],
  ])('first login with %s is sent back to /setup and is not made Owner', async (_name, cookies) => {
    await reopenFirstOwnerClaim();

    const res = await firstLoginRequest('76561198000000097', 'no-claim-nonce', cookies);

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/setup?error=setup_token_required');
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const flat = Array.isArray(cookieHeader) ? cookieHeader.join('\n') : cookieHeader;
    expect(flat).not.toMatch(/__Host-sid=/);
    expect(await h.db.select().from(sessions).limit(1)).toHaveLength(0);
    const [player] = await h.db
      .select({ roleId: players.roleId })
      .from(players)
      .where(eq(players.steamId64, 76561198000000097n));
    expect(player?.roleId).toBeNull();
    const [meta] = await h.db.select().from(panelMeta).where(eq(panelMeta.id, 1));
    expect(meta?.firstOwnerClaimed).toBe(false);
  });

  it('spends the setup claim even when an Owner already exists, so it cannot be replayed', async () => {
    const claim = await issueSetupClaim(h.redis);

    const res = await firstLoginRequest('76561198000000096', 'spent-nonce', {
      '__Host-setup-claim': claim,
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/me');
    expect(await h.redis.get(`setup-claim:${claim}`)).toBeNull();
    const [player] = await h.db
      .select({ roleId: players.roleId })
      .from(players)
      .where(eq(players.steamId64, 76561198000000096n));
    expect(player?.roleId).toBeNull();
  });

  it('a hung Steam profile lookup does not block login past its short deadline', async () => {
    await h.cleanup();
    h = await buildApp({ dbUrl: schemaInfo.url, steamApiKey: 'test-key' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('api.steampowered.com')) {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener('abort', () => reject(signal.reason));
        });
      }
      return new Response('is_valid:true\n', { status: 200 });
    });
    const NONCE = 'hung-steam-nonce';
    await h.redis.set(
      `steam-nonce:${NONCE}`,
      JSON.stringify({ ts: Date.now(), ip: null }),
      'EX',
      300,
    );
    const url = new URL(`https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`);
    url.searchParams.set('openid.ns', 'http://specs.openid.net/auth/2.0');
    url.searchParams.set('openid.mode', 'id_res');
    url.searchParams.set(
      'openid.claimed_id',
      'https://steamcommunity.com/openid/id/76561198000000098',
    );
    url.searchParams.set(
      'openid.identity',
      'https://steamcommunity.com/openid/id/76561198000000098',
    );
    url.searchParams.set(
      'openid.return_to',
      `https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`,
    );
    url.searchParams.set('openid.response_nonce', '2026-04-25T12:00:00Zhung');
    url.searchParams.set('openid.assoc_handle', 'x');
    url.searchParams.set('openid.signed', 'signed,op_endpoint');
    url.searchParams.set('openid.sig', 'sig');

    const started = Date.now();
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${url.searchParams.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });

    expect(Date.now() - started).toBeLessThan(8_000);
    expect(res.statusCode).toBe(302);
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const flat = Array.isArray(cookieHeader) ? cookieHeader.join('\n') : cookieHeader;
    expect(flat).toMatch(/__Host-sid=s_/);
  }, 20_000);

  // With no Steam Web API key the profile lookup yields nothing; the
  // login must not overwrite the stored nickname with the 'Player NNNN' stand-in.
  it('keeps the stored nickname when the profile lookup yields nothing', async () => {
    const STEAM_ID = '76561198000000115';
    const NONCE = 'keep-name-nonce';
    await h.db.insert(players).values({
      id: uuidv7(),
      steamId64: BigInt(STEAM_ID),
      canonicalName: 'dead│   realnick',
      canonicalNameNormalized: 'dead│   realnick',
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('is_valid:true\n', { status: 200 }),
    );
    await h.redis.set(
      `steam-nonce:${NONCE}`,
      JSON.stringify({ ts: Date.now(), ip: null }),
      'EX',
      300,
    );
    const params = new URLSearchParams({
      n: NONCE,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
      'openid.identity': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
      'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`,
      'openid.response_nonce': '2026-04-25T12:00:00Zkeepname',
      'openid.assoc_handle': 'x',
      'openid.signed': 'signed,op_endpoint',
      'openid.sig': 'sig',
    });

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${params.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });

    expect(res.statusCode).toBe(302);
    const rows = await h.db
      .select()
      .from(players)
      .where(eq(players.steamId64, BigInt(STEAM_ID)));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.canonicalName).toBe('dead│   realnick');
    expect(rows[0]?.canonicalNameNormalized).toBe('dead│   realnick');
  });

  it('names a brand-new player with the placeholder when the profile lookup yields nothing', async () => {
    const STEAM_ID = '76561198000001157';
    const NONCE = 'new-placeholder-nonce';
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('is_valid:true\n', { status: 200 }),
    );
    await h.redis.set(
      `steam-nonce:${NONCE}`,
      JSON.stringify({ ts: Date.now(), ip: null }),
      'EX',
      300,
    );
    const params = new URLSearchParams({
      n: NONCE,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
      'openid.identity': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
      'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`,
      'openid.response_nonce': '2026-04-25T12:00:00Znewplaceholder',
      'openid.assoc_handle': 'x',
      'openid.signed': 'signed,op_endpoint',
      'openid.sig': 'sig',
    });

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${params.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });

    expect(res.statusCode).toBe(302);
    const rows = await h.db
      .select()
      .from(players)
      .where(eq(players.steamId64, BigInt(STEAM_ID)));
    expect(rows[0]?.canonicalName).toBe('Player 1157');
  });

  it('replay rejected: same response_nonce can only be used once', async () => {
    const NONCE_A = 'replay-a';
    const NONCE_B = 'replay-b';
    const RESP_NONCE = '2026-04-25T12:00:00Zreplay';
    const buildUrl = (n: string) => {
      const u = new URLSearchParams({
        n,
        'openid.ns': 'http://specs.openid.net/auth/2.0',
        'openid.mode': 'id_res',
        'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000100',
        'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000100',
        'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${n}`,
        'openid.response_nonce': RESP_NONCE,
        'openid.assoc_handle': 'x',
        'openid.signed': 'signed,op_endpoint',
        'openid.sig': 'sig',
      });
      return u.toString();
    };
    await h.redis.del(`steam-response-nonce:${RESP_NONCE}`);
    await h.redis.set(`steam-nonce:${NONCE_A}`, '{}', 'EX', 300);
    await h.redis.set(`steam-nonce:${NONCE_B}`, '{}', 'EX', 300);

    const first = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${buildUrl(NONCE_A)}`,
      cookies: { '__Host-steam-nonce': NONCE_A },
    });
    expect(first.statusCode).toBe(302);

    const replay = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${buildUrl(NONCE_B)}`,
      cookies: { '__Host-steam-nonce': NONCE_B },
    });
    expect(replay.statusCode).toBe(400);
  });

  it('rejects a repeated openid.* parameter instead of silently dropping it (#96)', async () => {
    const NONCE = 'repeated-param';
    await h.redis.set(`steam-nonce:${NONCE}`, '{}', 'EX', 300);
    const u = new URLSearchParams({
      n: NONCE,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000102',
      'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000102',
      'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`,
      'openid.response_nonce': '2026-04-25T12:00:00Zrepeated',
      'openid.signed': 'signed,op_endpoint',
    });
    u.append('openid.sig', 'first');
    u.append('openid.sig', 'second');
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${u.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });
    expect(res.statusCode).toBe(400);
    const [session] = await h.db.select().from(sessions).limit(1);
    expect(session).toBeUndefined();
  });

  it('return_to host mismatch is rejected', async () => {
    const NONCE = 'returnto-attack';
    await h.redis.set(`steam-nonce:${NONCE}`, '{}', 'EX', 300);
    const u = new URLSearchParams({
      n: NONCE,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000101',
      'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000101',
      'openid.return_to': `https://attacker.example/api/v1/auth/steam/callback?n=${NONCE}`,
      'openid.response_nonce': '2026-04-25T12:00:00Zreturnto',
      'openid.signed': 'signed,op_endpoint',
      'openid.sig': 'sig',
    });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${u.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });
    expect(res.statusCode).toBe(400);
  });

  it.each([
    ['another nonce', 'someone-elses-nonce'],
    ['no nonce', null],
  ])(
    'rejects a signed return_to that carries %s instead of the cookie nonce',
    async (_name, embedded) => {
      const NONCE = 'bound-nonce';
      await h.redis.set(`steam-nonce:${NONCE}`, '{}', 'EX', 300);
      const callback = 'https://panel.test/api/v1/auth/steam/callback';
      const u = new URLSearchParams({
        n: NONCE,
        'openid.ns': 'http://specs.openid.net/auth/2.0',
        'openid.mode': 'id_res',
        'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000102',
        'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000102',
        'openid.return_to': embedded === null ? callback : `${callback}?n=${embedded}`,
        'openid.response_nonce': '2026-04-25T12:00:00Zboundnonce',
        'openid.signed': 'signed,op_endpoint',
        'openid.sig': 'sig',
      });
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/auth/steam/callback?${u.toString()}`,
        cookies: { '__Host-steam-nonce': NONCE },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'return_to_mismatch' });
      expect(await h.db.select().from(sessions).limit(1)).toHaveLength(0);
    },
  );

  // VIPSUB-5 deliberately replaces the two assertions that used to pin
  // "no panel access ⇒ no session at all". Self-service requires a session for
  // a player whose role has no `panel_access`, so the callback now mints one
  // with scope `self_service` and sends them to `/me` instead of `/no-access`.
  it('player without role gets a self-service session and lands on /me (sentinel already claimed)', async () => {
    await h.db.update(panelMeta).set({ firstOwnerClaimed: true }).where(eq(panelMeta.id, 1));
    const NONCE = 'noaccess-nonce';
    await h.redis.set(`steam-nonce:${NONCE}`, '{}', 'EX', 300);
    const u = new URLSearchParams({
      n: NONCE,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000200',
      'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000200',
      'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`,
      'openid.response_nonce': '2026-04-25T12:00:00Znoaccess',
      'openid.signed': 'signed,op_endpoint',
      'openid.sig': 'sig',
    });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${u.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/me');
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const flat = Array.isArray(cookieHeader) ? cookieHeader.join('\n') : cookieHeader;
    expect(flat).toMatch(/__Host-sid=/);

    const rows = await h.db
      .select({ scope: sessions.scope })
      .from(sessions)
      .innerJoin(players, eq(players.id, sessions.playerId))
      .where(eq(players.steamId64, 76561198000000200n));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.scope).toBe('self_service');
  });

  it('player whose role lacks panel access gets a self-service session, not a panel one', async () => {
    await h.db.update(panelMeta).set({ firstOwnerClaimed: true }).where(eq(panelMeta.id, 1));

    const roleId = uuidv7();
    await h.db.insert(roles).values({
      id: roleId,
      name: 'No Panel Access',
      panelAccess: false,
    });
    await h.db.insert(players).values({
      id: uuidv7(),
      steamId64: 76561198000000201n,
      canonicalName: 'RoleLackingAccess',
      canonicalNameNormalized: 'rolelackingaccess',
      roleId,
    });

    const NONCE = 'roleaccess-nonce';
    await h.redis.set(`steam-nonce:${NONCE}`, '{}', 'EX', 300);
    const u = new URLSearchParams({
      n: NONCE,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000201',
      'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000201',
      'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`,
      'openid.response_nonce': '2026-04-25T12:00:00Zroleaccess',
      'openid.signed': 'signed,op_endpoint',
      'openid.sig': 'sig',
    });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${u.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/me');
    const cookieHeader = (res.headers['set-cookie'] ?? '') as string | string[];
    const flat = Array.isArray(cookieHeader) ? cookieHeader.join('\n') : cookieHeader;
    expect(flat).toMatch(/__Host-sid=/);

    const rows = await h.db
      .select({ scope: sessions.scope })
      .from(sessions)
      .innerJoin(players, eq(players.id, sessions.playerId))
      .where(eq(players.steamId64, 76561198000000201n));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.scope).toBe('self_service');
  });

  it('player whose role grants panel access still gets a panel-scoped session and lands on /', async () => {
    await h.db.update(panelMeta).set({ firstOwnerClaimed: true }).where(eq(panelMeta.id, 1));

    const roleId = uuidv7();
    await h.db.insert(roles).values({
      id: roleId,
      name: 'With Panel Access',
      panelAccess: true,
    });
    await h.db.insert(players).values({
      id: uuidv7(),
      steamId64: 76561198000000202n,
      canonicalName: 'RoleWithAccess',
      canonicalNameNormalized: 'rolewithaccess',
      roleId,
    });

    const NONCE = 'panelaccess-nonce';
    await h.redis.set(`steam-nonce:${NONCE}`, '{}', 'EX', 300);
    const u = new URLSearchParams({
      n: NONCE,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000202',
      'openid.identity': 'https://steamcommunity.com/openid/id/76561198000000202',
      'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${NONCE}`,
      'openid.response_nonce': '2026-04-25T12:00:00Zpanelaccess',
      'openid.signed': 'signed,op_endpoint',
      'openid.sig': 'sig',
    });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?${u.toString()}`,
      cookies: { '__Host-steam-nonce': NONCE },
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');

    const rows = await h.db
      .select({ scope: sessions.scope })
      .from(sessions)
      .innerJoin(players, eq(players.id, sessions.playerId))
      .where(eq(players.steamId64, 76561198000000202n));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.scope).toBe('panel');
  });
});
