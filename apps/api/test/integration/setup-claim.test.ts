import { panelMeta, players, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { auditLogMark, expectAuditRowSince } from '../helpers/audit-since.js';
import { resetSetupState } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness } from './harness.js';

// The first-owner claim end to end: PANEL_SETUP_TOKEN -> /setup/claim-token ->
// claim cookie -> Steam callback -> Owner. Steam's own verification is the only
// stubbed part (global fetch).

const SETUP_TOKEN = 'setup-token-0123456789abcdef';
const FIRST_STEAM_ID = '76561198000137101';
const COOKIE_NAME = '__Host-setup-claim';

let configured: IntegrationHarness;
let unconfigured: IntegrationHarness;

// Becoming Owner is a one-way latch (the last-Owner guard trigger forbids undoing it), so the
// shared panels below never get an Owner and the one case that makes one builds its own.
beforeAll(async () => {
  configured = await buildIntegrationApp({ config: { PANEL_SETUP_TOKEN: SETUP_TOKEN } });
  unconfigured = await buildIntegrationApp();
});

afterAll(async () => {
  await configured.cleanup();
  await unconfigured.cleanup();
});

beforeEach(async () => {
  await resetSetupState(configured.db);
  await resetSetupState(unconfigured.db);
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response('is_valid:true\n', { status: 200 }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function claimToken(h: IntegrationHarness, token: string) {
  return h.app.inject({
    method: 'POST',
    url: '/api/v1/setup/claim-token',
    headers: { 'content-type': 'application/json' },
    payload: { token },
  });
}

function claimCookieOf(res: { cookies: Array<{ name: string; value: string }> }): string | null {
  return res.cookies.find((c) => c.name === COOKIE_NAME && c.value !== '')?.value ?? null;
}

async function steamCallback(h: IntegrationHarness, nonce: string, claim: string | null) {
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
    'openid.claimed_id': `https://steamcommunity.com/openid/id/${FIRST_STEAM_ID}`,
    'openid.identity': `https://steamcommunity.com/openid/id/${FIRST_STEAM_ID}`,
    'openid.return_to': `https://panel.test/api/v1/auth/steam/callback?n=${nonce}`,
    'openid.response_nonce': `2026-04-25T12:00:00Z${nonce}`,
    'openid.assoc_handle': 'x',
    'openid.signed': 'signed,op_endpoint',
    'openid.sig': 'sig',
  });
  return h.app.inject({
    method: 'GET',
    url: `/api/v1/auth/steam/callback?${params.toString()}`,
    cookies: { '__Host-steam-nonce': nonce, ...(claim ? { [COOKIE_NAME]: claim } : {}) },
  });
}

async function roleNameOfFirstLogin(h: IntegrationHarness): Promise<string | null> {
  const [row] = await h.db
    .select({ name: roles.name })
    .from(players)
    .innerJoin(roles, eq(roles.id, players.roleId))
    .where(eq(players.steamId64, BigInt(FIRST_STEAM_ID)));
  return row?.name ?? null;
}

describeIfDb('POST /api/v1/setup/claim-token', () => {
  it('rejects a wrong token with 403 and hands out no claim', async () => {
    const res = await claimToken(configured, `${SETUP_TOKEN}x`);

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'invalid_setup_token' });
    expect(claimCookieOf(res)).toBeNull();
  });

  it('answers 503 when the panel has no PANEL_SETUP_TOKEN', async () => {
    const res = await claimToken(unconfigured, SETUP_TOKEN);

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'setup_token_not_configured' });
    expect(claimCookieOf(res)).toBeNull();
  });

  it('is ignored once an Owner is claimed: 410 even with the right token', async () => {
    await resetSetupState(configured.db, { firstOwnerClaimed: true });

    const res = await claimToken(configured, SETUP_TOKEN);

    expect(res.statusCode).toBe(410);
    expect(res.json()).toEqual({ error: 'first_owner_already_claimed' });
    expect(claimCookieOf(res)).toBeNull();
  });

  it('rejects an empty token with 400', async () => {
    const res = await claimToken(configured, '');

    expect(res.statusCode).toBe(400);
  });

  it('accepts the right token, sets the __Host- claim cookie and audits the claim', async () => {
    const since = await auditLogMark(configured.db);

    const res = await claimToken(configured, SETUP_TOKEN);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    const claim = claimCookieOf(res);
    expect(claim).not.toBeNull();
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/Path=\//);
    expect(await configured.redis.get(`setup-claim:${claim}`)).toBe('1');
    await expectAuditRowSince(configured.db, since, {
      action: 'setup.claim_token',
      resource: 'panel',
    });
  });
});

describeIfDb('first-owner claim through the Steam callback', () => {
  it('makes the Steam login that spent a claim the Owner, once', async () => {
    const own = await buildIntegrationApp({ config: { PANEL_SETUP_TOKEN: SETUP_TOKEN } });
    try {
      const claim = claimCookieOf(await claimToken(own, SETUP_TOKEN));

      const login = await steamCallback(own, 'claim-login', claim);

      expect(login.statusCode).toBe(302);
      expect(login.headers.location).toBe('/');
      expect(await roleNameOfFirstLogin(own)).toBe('Owner');
      const [meta] = await own.db.select().from(panelMeta).where(eq(panelMeta.id, 1));
      expect(meta?.firstOwnerClaimed).toBe(true);
      expect(await claimToken(own, SETUP_TOKEN).then((r) => r.statusCode)).toBe(410);
    } finally {
      await own.cleanup();
    }
  });

  // regression: a Steam login on an unowned panel used to be promoted with no secret
  it('does not promote a Steam login that skipped the setup token', async () => {
    const login = await steamCallback(configured, 'no-claim-login', null);

    expect(login.statusCode).toBe(302);
    expect(login.headers.location).toBe('/setup?error=setup_token_required');
    expect(await roleNameOfFirstLogin(configured)).toBeNull();
    const [meta] = await configured.db.select().from(panelMeta).where(eq(panelMeta.id, 1));
    expect(meta?.firstOwnerClaimed).toBe(false);
  });

  it('does not promote anyone on a panel without PANEL_SETUP_TOKEN, even with a forged claim', async () => {
    const login = await steamCallback(unconfigured, 'forged-login', 'forged-claim-value');

    expect(login.headers.location).toBe('/setup?error=setup_token_required');
    expect(await roleNameOfFirstLogin(unconfigured)).toBeNull();
  });
});
