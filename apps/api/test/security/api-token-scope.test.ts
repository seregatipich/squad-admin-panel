import { randomUUID } from 'node:crypto';
import { issues, players, roleSquadPermissions, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from '../integration/harness.js';

/**
 * Issue #7 — an API token's scopes must narrow the WHOLE permission context,
 * not only the catalogue permission set. Routes that authorise on role flags
 * (`canEditRoles`, `canManageBanSources`, `canManageMedia`, `canManageIssues`,
 * …), on live-Squad `squadPermissions` or on `panelAccess` must answer 403 to
 * a token that was not delegated the matching catalogue scopes, and a token
 * whose owner lost `panel_access` must stop authenticating at all.
 */

const OWNER_STEAM = testSteamId(986100);
const AUTHOR_STEAM = testSteamId(986101);
const DEMOTED_STEAM = testSteamId(986102);

let h: IntegrationHarness;
let ownerCookie: string;
let foreignIssueId: string;
let demotedNoPanelRoleId: string;

async function cookieFor(steamId64: bigint): Promise<string> {
  const [row] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, steamId64))
    .limit(1);
  if (!row) throw new Error(`no player for ${steamId64}`);
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: row.id,
    ip: null,
    userAgent: 'api-token-scope-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

async function mintToken(cookie: string, scopes: string[]): Promise<string> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/me/tokens',
    headers: { cookie },
    payload: { name: `scope-test-${randomUUID()}`, scopes },
  });
  if (res.statusCode !== 201) throw new Error(`mint failed: ${res.statusCode} ${res.body}`);
  return (res.json() as { plaintext: string }).plaintext;
}

const ownerTokens = new Map<string, string>();

/** Mints one Owner token per scope set: a player may hold at most 25 active tokens. */
async function ownerToken(scopes: string[]): Promise<string> {
  const key = JSON.stringify(scopes);
  const cached = ownerTokens.get(key);
  if (cached) return cached;
  const token = await mintToken(ownerCookie, scopes);
  ownerTokens.set(key, token);
  return token;
}

async function seedRole(opts: {
  panelAccess: boolean;
  canManageIssues?: boolean;
  squad?: string[];
}): Promise<string> {
  const id = randomUUID();
  await h.db.insert(roles).values({
    id,
    name: `ApiTokenScope-${id}`,
    panelAccess: opts.panelAccess,
    canManageIssues: opts.canManageIssues ?? false,
  });
  if (opts.squad?.length) {
    await h.db
      .insert(roleSquadPermissions)
      .values(opts.squad.map((squadPermissionKey) => ({ roleId: id, squadPermissionKey })));
  }
  return id;
}

async function seedPlayer(steamId64: bigint, roleId: string): Promise<string> {
  const name = `ApiTokenScope${String(steamId64).slice(-6)}`;
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      roleId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error(`failed to seed ${steamId64}`);
  return row.id;
}

interface ScopedRequest {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: () => string;
  payload?: () => Record<string, unknown>;
}

/**
 * Write routes that authorise on something other than `config.permissions`.
 * Every one is addressed at a missing resource or an offline server, so a
 * request that clears the authorisation guard answers 404/502 — never 403 —
 * and nothing is mutated either way.
 */
const FLAG_GATED_WRITES: ScopedRequest[] = [
  {
    name: 'banned-names create (squad ban)',
    method: 'POST',
    url: () => '/api/v1/banned-names',
    payload: () => ({
      pattern: `scope-probe-${randomUUID()}`,
      match_type: 'exact',
      is_active: false,
    }),
  },
  {
    name: 'banned-names delete (squad ban)',
    method: 'DELETE',
    url: () => `/api/v1/banned-names/${randomUUID()}`,
  },
  {
    name: 'vip-tiers delete (can_edit_roles)',
    method: 'DELETE',
    url: () => `/api/v1/vip-tiers/${randomUUID()}`,
  },
  {
    name: 'seasons update (can_edit_roles)',
    method: 'PATCH',
    url: () => `/api/v1/seasons/${randomUUID()}`,
    payload: () => ({ name: 'scope-probe' }),
  },
  {
    name: 'ban-sources delete (can_manage_ban_sources)',
    method: 'DELETE',
    url: () => `/api/v1/ban-sources/${randomUUID()}`,
  },
  {
    name: 'external-bans local ban (squad ban)',
    method: 'POST',
    url: () => `/api/v1/players/${randomUUID()}/external-bans/${randomUUID()}/local-ban`,
    payload: () => ({ server_id: randomUUID(), reason: 'scope-probe' }),
  },
  {
    name: 'media publication delete (can_manage_media)',
    method: 'DELETE',
    url: () => `/api/v1/media/${randomUUID()}/publications/youtube`,
  },
  {
    name: 'server broadcast (squad chat)',
    method: 'POST',
    url: () => `/api/v1/servers/${randomUUID()}/broadcast`,
    payload: () => ({ message: 'scope-probe' }),
  },
  {
    name: 'map change (squad changemap)',
    method: 'POST',
    url: () => `/api/v1/servers/${randomUUID()}/map/change`,
    payload: () => ({ layer: 'ScopeProbe_Layer_v1' }),
  },
  {
    name: 'map-vote candidates (squad changemap)',
    method: 'PUT',
    url: () => `/api/v1/servers/${randomUUID()}/map-vote/candidates`,
    payload: () => ({
      candidates: [{ layer: 'ScopeProbe_Layer_v1', weight: 1, enabled: true }],
    }),
  },
  {
    name: 'rotation write (squad changemap)',
    method: 'PUT',
    url: () => `/api/v1/servers/${randomUUID()}/rotation`,
    payload: () => ({ layers: [] }),
  },
];

async function send(req: ScopedRequest, auth: { authorization?: string; cookie?: string }) {
  return h.app.inject({
    method: req.method,
    url: req.url(),
    headers: auth,
    ...(req.payload ? { payload: req.payload() } : {}),
  });
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'ApiTokenScopeOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);

  const authorRoleId = await seedRole({ panelAccess: true });
  const authorId = await seedPlayer(AUTHOR_STEAM, authorRoleId);
  foreignIssueId = randomUUID();
  await h.db.insert(issues).values({
    id: foreignIssueId,
    authorPlayerId: authorId,
    title: 'Scope probe issue',
    body: 'Authored by someone other than the token owner',
  });

  const demotedPanelRoleId = await seedRole({
    panelAccess: true,
    canManageIssues: true,
    squad: ['ban'],
  });
  demotedNoPanelRoleId = await seedRole({ panelAccess: false, squad: ['ban'] });
  await seedPlayer(DEMOTED_STEAM, demotedPanelRoleId);
});

afterAll(async () => {
  invalidateAllPermissionCaches();
  await h?.cleanup();
});

describeIfDb('API token scopes narrow role flags and squad permissions (#7)', () => {
  for (const scopes of [[], ['server:view']]) {
    for (const route of FLAG_GATED_WRITES) {
      it(`403s ${route.name} for an Owner token scoped ${JSON.stringify(scopes)}`, async () => {
        const token = await ownerToken(scopes);
        const res = await send(route, { authorization: `Bearer ${token}` });
        expect(res.statusCode, res.body).toBe(403);
      });
    }
  }

  it('still serves every probe to the Owner session (the guard, not the probe, answers 403)', async () => {
    for (const route of FLAG_GATED_WRITES) {
      const res = await send(route, { cookie: ownerCookie });
      expect(res.statusCode, `${route.name}: ${res.body}`).not.toBe(403);
    }
  });

  it('keeps squad ban for a token delegated every ban-gated catalogue scope', async () => {
    const token = await ownerToken(['mod:ban_temp', 'mod:ban_perm', 'mod:unban']);
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/banned-names/${randomUUID()}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('keeps can_edit_roles for a token delegated every role-editing catalogue scope', async () => {
    const token = await ownerToken(['role:create', 'role:edit', 'role:delete']);
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/vip-tiers/${randomUUID()}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('403s the issue tracker for an introspection token with no scopes', async () => {
    const token = await ownerToken([]);
    const list = await h.app.inject({
      method: 'GET',
      url: '/api/v1/issues',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(list.statusCode).toBe(403);
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/issues',
      headers: { authorization: `Bearer ${token}` },
      payload: { title: 'scope probe', body: 'scope probe' },
    });
    expect(create.statusCode).toBe(403);
  });

  it("403s managing someone else's issue with a token lacking the manage capability", async () => {
    const token = await ownerToken(['server:view']);
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/issues/${foreignIssueId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { state: 'closed' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('does not report Owner-only capabilities on /me for a scoped token', async () => {
    const token = await ownerToken(['server:view']);
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(body.permissions).toEqual(['server:view']);
    expect(body.squad_permissions).toEqual([]);
    for (const [key, value] of Object.entries(body)) {
      if (/^(is_owner|can_)/.test(key)) expect(value, key).toBe(false);
    }
  });
});

/**
 * Issue #99 — the remaining reads that authorised on `panelAccess` alone, one
 * group per route module and the catalogue scope each belongs to. Each probe
 * addresses a missing resource (or an empty collection), so a request that
 * clears the guard answers 200 or 404, never 403.
 */
function panelReadsByScope(): Array<{ url: () => string; scope: string; allowed: number }> {
  const missing = () => randomUUID();
  const reads: Array<[scope: string, allowed: number, url: () => string]> = [
    // player:view — player-centred data
    ['player:view', 200, () => '/api/v1/banned-names'],
    ['player:view', 200, () => '/api/v1/banned-names/check?nick=scope-probe'],
    ['player:view', 200, () => '/api/v1/clans'],
    ['player:view', 404, () => `/api/v1/clans/${missing()}`],
    ['player:view', 404, () => `/api/v1/clans/${missing()}/online`],
    ['player:view', 404, () => `/api/v1/clans/${missing()}/matches`],
    ['player:view', 404, () => `/api/v1/clans/${missing()}/members`],
    ['player:view', 404, () => `/api/v1/clans/${missing()}/roster/export`],
    ['player:view', 404, () => `/api/v1/clans/${missing()}/stats`],
    ['player:view', 404, () => `/api/v1/clans/${missing()}/stats/export`],
    ['player:view', 404, () => `/api/v1/players/${missing()}/bonus-balance`],
    ['player:view', 200, () => `/api/v1/players/${missing()}/bonus-transactions`],
    ['player:view', 200, () => `/api/v1/players/${missing()}/bonus-transactions/count`],
    ['player:view', 200, () => '/api/v1/bonus-shop/tiers'],
    ['player:view', 200, () => '/api/v1/leaderboards?metric=online'],
    ['player:view', 200, () => '/api/v1/leaderboards/bonuses'],
    ['player:view', 404, () => `/api/v1/media/${missing()}`],
    ['player:view', 404, () => `/api/v1/media/${missing()}/stream`],
    ['player:view', 404, () => `/api/v1/media/${missing()}/publications`],
    ['player:view', 200, () => `/api/v1/players/${missing()}/media`],
    ['player:view', 200, () => `/api/v1/moderation-actions/${missing()}/media`],
    ['player:view', 200, () => '/api/v1/integrations/media-publishing'],
    ['player:view', 200, () => '/api/v1/message-templates'],
    ['player:view', 200, () => `/api/v1/players/${missing()}/moderation-actions`],
    ['player:view', 200, () => '/api/v1/notes'],
    ['player:view', 200, () => '/api/v1/notes/authors'],
    ['player:view', 200, () => '/api/v1/notes/export'],
    ['player:view', 200, () => '/api/v1/geo-anomalies'],
    ['player:view', 200, () => `/api/v1/players/${missing()}/geo-anomalies`],
    ['player:view', 200, () => `/api/v1/players/${missing()}/match-summary`],
    ['player:view', 200, () => `/api/v1/players/${missing()}/seed-contribution`],
    [
      'player:view',
      404,
      () => `/api/v1/players/${missing()}/steam-friend-check?other=${missing()}`,
    ],
    ['player:view', 200, () => '/api/v1/players/search?q=scope-probe'],
    ['player:view', 200, () => '/api/v1/reports'],
    ['player:view', 404, () => `/api/v1/reports/${missing()}`],
    ['player:view', 404, () => `/api/v1/reports/${missing()}/actions`],
    ['player:view', 200, () => '/api/v1/settings/coplay'],
    ['player:view', 200, () => '/api/v1/settings/economy'],
    ['player:view', 200, () => '/api/v1/suspects'],
    ['player:view', 200, () => `/api/v1/players/${missing()}/vote-stats`],
    ['player:view', 200, () => `/api/v1/players/${missing()}/subscriptions`],
    // events:view — game data journals and statistics
    ['events:view', 200, () => '/api/v1/matches'],
    ['events:view', 200, () => '/api/v1/matches/count'],
    ['events:view', 200, () => '/api/v1/matches/export'],
    ['events:view', 404, () => `/api/v1/matches/${missing()}`],
    ['events:view', 200, () => '/api/v1/seasons'],
    ['events:view', 200, () => '/api/v1/statistics'],
    ['events:view', 200, () => '/api/v1/analytics/votes'],
    // server:view — server-scoped reads
    ['server:view', 200, () => '/api/v1/layers'],
    ['server:view', 200, () => `/api/v1/servers/${missing()}/map`],
    ['server:view', 200, () => `/api/v1/servers/${missing()}/map-vote`],
    ['server:view', 200, () => `/api/v1/servers/${missing()}/map-vote/preview`],
    ['server:view', 200, () => `/api/v1/servers/${missing()}/map-vote/versions`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/map-vote/versions/${missing()}`],
    ['server:view', 200, () => `/api/v1/servers/${missing()}/map-vote/picks`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/rotation`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/rotation-schedule`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/seeding`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/seed-schedule`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/seed-schedule/history`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/scheduled-tasks`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/scheduled-tasks/history`],
    ['server:view', 404, () => `/api/v1/servers/${missing()}/seed-call`],
    ['server:view', 200, () => '/api/v1/seed-subscriptions'],
    // ban_source:view — external bans come from ban sources
    ['ban_source:view', 200, () => '/api/v1/external-bans'],
    ['ban_source:view', 404, () => `/api/v1/players/${missing()}/external-bans`],
    // trigger:view — alert rules and the alerts they raise
    ['trigger:view', 200, () => '/api/v1/alert-rules'],
    ['trigger:view', 200, () => '/api/v1/alerts'],
    // issue:view — the issue tracker
    ['issue:view', 200, () => '/api/v1/issues'],
    ['issue:view', 200, () => '/api/v1/issues/labels'],
    ['issue:view', 404, () => `/api/v1/issues/${missing()}`],
    ['issue:view', 200, () => `/api/v1/players/${missing()}/issues`],
  ];
  return reads.map(([scope, allowed, url]) => ({ url, scope, allowed }));
}

/**
 * Audit #89/#101/#114 — reads that used to authorise on `panelAccess` alone
 * let a token delegated ANY single scope read the chat archive, automation
 * rules (with their RCON arguments), ban-source URLs and server analytics.
 * Each now also declares the catalogue scope it belongs to.
 */
const SCOPE_GATED_READS: Array<{ url: () => string; scope: string; allowed: number }> = [
  { url: () => '/api/v1/chat/messages', scope: 'events:view', allowed: 200 },
  { url: () => '/api/v1/chat/messages/count', scope: 'events:view', allowed: 200 },
  { url: () => '/api/v1/automation-rules', scope: 'trigger:view', allowed: 200 },
  { url: () => '/api/v1/automation-runs', scope: 'trigger:view', allowed: 200 },
  { url: () => '/api/v1/ban-sources', scope: 'ban_source:view', allowed: 200 },
  { url: () => '/api/v1/ban-sources/options', scope: 'ban_source:view', allowed: 200 },
  { url: () => `/api/v1/ban-sources/${randomUUID()}`, scope: 'ban_source:view', allowed: 404 },
  { url: () => '/api/v1/analytics/dashboard', scope: 'server:view', allowed: 200 },
  ...panelReadsByScope(),
];

describeIfDb('panel reads narrow to their catalogue scope (#89/#101/#114)', () => {
  for (const read of SCOPE_GATED_READS) {
    it(`403s ${read.url()} for a token delegated only an unrelated scope`, async () => {
      const unrelated = read.scope === 'player:view_ips' ? 'config:view' : 'player:view_ips';
      const token = await ownerToken([unrelated]);
      const res = await h.app.inject({
        method: 'GET',
        url: read.url(),
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode, res.body).toBe(403);
    });

    it(`serves ${read.url()} to a token delegated ${read.scope}`, async () => {
      const token = await ownerToken([read.scope]);
      const res = await h.app.inject({
        method: 'GET',
        url: read.url(),
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode, res.body).toBe(read.allowed);
    });
  }
});

/**
 * Issue #99 — writes whose only guard was `panelAccess` (or a clan membership
 * the token owner holds) now also need the module's catalogue scope. Probes
 * send an empty body: a request that clears the guard reaches the handler and
 * answers `clears` (400 for a body that fails validation, 404 for an unknown
 * id, 201 for the one route that needs no body), never 403.
 */
const SCOPE_GATED_WRITES: Array<{
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: () => string;
  scope: string;
  /** Status a request that clears the scope guard answers with an empty body. */
  clears: number;
}> = [
  { method: 'POST', url: () => '/api/v1/clans', scope: 'player:view', clears: 400 },
  {
    method: 'PATCH',
    url: () => `/api/v1/clans/${randomUUID()}`,
    scope: 'player:view',
    clears: 400,
  },
  {
    method: 'DELETE',
    url: () => `/api/v1/clans/${randomUUID()}`,
    scope: 'player:view',
    clears: 404,
  },
  {
    method: 'POST',
    url: () => `/api/v1/clans/${randomUUID()}/members`,
    scope: 'player:view',
    clears: 400,
  },
  {
    method: 'PUT',
    url: () => `/api/v1/clans/${randomUUID()}/members/${randomUUID()}/priority`,
    scope: 'player:view',
    clears: 400,
  },
  { method: 'POST', url: () => '/api/v1/reports', scope: 'player:view', clears: 400 },
  { method: 'POST', url: () => '/api/v1/media/link', scope: 'player:view', clears: 400 },
  { method: 'POST', url: () => '/api/v1/media/upload-tokens', scope: 'player:view', clears: 201 },
  { method: 'POST', url: () => '/api/v1/issues', scope: 'issue:view', clears: 400 },
  {
    method: 'PATCH',
    url: () => `/api/v1/issues/${randomUUID()}`,
    scope: 'issue:view',
    clears: 400,
  },
  {
    method: 'POST',
    url: () => `/api/v1/issues/${randomUUID()}/comments`,
    scope: 'issue:view',
    clears: 400,
  },
];

describeIfDb('panel writes narrow to their catalogue scope (#99)', () => {
  for (const write of SCOPE_GATED_WRITES) {
    it(`403s ${write.method} ${write.url()} for a token delegated only an unrelated scope`, async () => {
      const token = await ownerToken(['player:view_ips']);
      const res = await h.app.inject({
        method: write.method,
        url: write.url(),
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(res.statusCode, res.body).toBe(403);
    });

    it(`lets ${write.method} ${write.url()} past the guard for a token delegated ${write.scope}`, async () => {
      const token = await ownerToken([write.scope]);
      const res = await h.app.inject({
        method: write.method,
        url: write.url(),
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(res.statusCode, res.body).toBe(write.clears);
    });
  }
});

describeIfDb('API tokens of a player who lost panel_access (#7)', () => {
  it('stop authenticating once the owner is moved to a role without panel_access', async () => {
    const token = await mintToken(await cookieFor(DEMOTED_STEAM), []);
    const before = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(before.statusCode).toBe(200);

    await h.db
      .update(players)
      .set({ roleId: demotedNoPanelRoleId })
      .where(eq(players.steamId64, DEMOTED_STEAM));
    invalidateAllPermissionCaches();

    for (const url of ['/api/v1/banned-names', '/api/v1/issues', '/api/v1/message-templates']) {
      const res = await h.app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode, url).toBe(401);
    }
    const write = await h.app.inject({
      method: 'POST',
      url: '/api/v1/banned-names',
      headers: { authorization: `Bearer ${token}` },
      payload: { pattern: `scope-probe-${randomUUID()}`, match_type: 'exact', is_active: false },
    });
    expect(write.statusCode).toBe(401);
  });
});
