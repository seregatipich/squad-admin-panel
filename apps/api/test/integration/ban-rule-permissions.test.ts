import {
  bannedIpRules,
  bannedNameRules,
  players,
  rolePermissions,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { ruleAuthorName, upsertBanRule } from '../../src/lib/ban-rules.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

/**
 * The nick and IP rule routes never expire what they create, so they need the `mod:*` key of what
 * they do (`mod:ban_perm` to write, `mod:unban` to delete) on top of Squad `ban`, and a ban longer
 * than a year counts as permanent. `upsertBanRule` is the one rule insert.
 */

const OWNER_STEAM = testSteamId(943001);
const TARGET_STEAM = testSteamId(943002);
const TARGET_EOS = 'eos-banrulepermtarget';
const TARGET_NAME = 'BanRulePermTarget';
let nextActorSteam = testSteamId(943100);

let h: IntegrationHarness;
let serverId: string;
let targetId: string;

function okOutcome(): WorkerRconCommandOutcome {
  return {
    attempted: true,
    ok: true,
    requestId: 'ban-rule-permissions',
    response: 'ok',
    reply: { verdict: 'unknown' },
    outcome: 'unconfirmed',
    via: 'worker-rcon',
  } as WorkerRconCommandOutcome;
}

/** Logs in a player whose role holds Squad `ban` plus exactly the given `mod:*` keys. */
async function sessionWithKeys(keys: string[]): Promise<Record<string, string>> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: `BanRulePerm-${roleId}`,
    color: '#3366AA',
    panelAccess: true,
    explicitPermissions: true,
  });
  await h.db
    .insert(rolePermissions)
    .values(keys.map((permissionKey) => ({ roleId, permissionKey })));
  await h.db.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: 'ban' });
  const [actor] = await h.db
    .insert(players)
    .values({
      steamId64: nextActorSteam++,
      canonicalName: `BanRulePermActor${roleId.slice(-6)}`,
      canonicalNameNormalized: `banrulepermactor${roleId.slice(-6)}`,
      roleId,
    })
    .returning({ id: players.id });
  if (!actor) throw new Error('actor missing');
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: actor.id,
    ip: null,
    userAgent: 'ban-rule-permissions-test',
    ttlMs: 21_600_000,
  });
  return { cookie: `__Host-sid=${token}`, 'content-type': 'application/json' };
}

async function countIpRules(pattern: string): Promise<number> {
  const rows = await h.db.select().from(bannedIpRules).where(eq(bannedIpRules.pattern, pattern));
  return rows.length;
}

async function countNameRules(pattern: string): Promise<number> {
  const rows = await h.db
    .select()
    .from(bannedNameRules)
    .where(eq(bannedNameRules.pattern, pattern));
  return rows.length;
}

/**
 * Makes a no-argument `select().from(table)` on `h.db` find nothing, the read-back `upsertBanRule`
 * does after `ON CONFLICT DO NOTHING` wrote nothing: as if the existing rule were deleted between
 * the two statements. Every other query reaches the database. Restore the returned spy.
 */
function hideRuleReadBack(table: typeof bannedIpRules | typeof bannedNameRules) {
  const realSelect = h.db.select.bind(h.db) as (...args: unknown[]) => {
    from: (from: unknown) => unknown;
  };
  return vi.spyOn(h.db, 'select').mockImplementation(((...args: unknown[]) => {
    const builder = realSelect(...args);
    const realFrom = builder.from.bind(builder);
    builder.from = (from: unknown) =>
      from === table && args.length === 0
        ? { where: () => ({ limit: async () => [] }) }
        : realFrom(from);
    return builder;
  }) as unknown as typeof h.db.select);
}

function bulkPayload(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    server_id: serverId,
    action_type: 'ban',
    player_ids: [targetId],
    reason: 'x',
    confirm_bulk: true,
    ...overrides,
  });
}

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM } });
  const [target] = await h.db
    .insert(players)
    .values({
      steamId64: TARGET_STEAM,
      canonicalName: TARGET_NAME,
      canonicalNameNormalized: TARGET_NAME.toLowerCase(),
      eosId: TARGET_EOS,
    })
    .returning({ id: players.id });
  if (!target) throw new Error('target missing');
  targetId = target.id;

  serverId = uuidv7();
  await h.db
    .insert(servers)
    .values({ id: serverId, displayName: 'Ban Rule Perm', slug: `ban-rule-perm-${serverId}` });
  await h.redis.set(
    `rcon:roster:${serverId}`,
    JSON.stringify({
      server_id: serverId,
      polled_at: new Date().toISOString(),
      players: [
        {
          rcon_id: 0,
          eos_id: TARGET_EOS,
          steam_id64: TARGET_STEAM.toString(),
          name: TARGET_NAME,
          team_id: 1,
          squad_id: 1,
          is_leader: false,
          role: null,
          first_seen_at: new Date().toISOString(),
        },
      ],
    }),
  );
}, 60_000);

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(() => {
  vi.mocked(sendRconCommandViaWorker).mockReset();
  vi.mocked(sendRconCommandViaWorker).mockResolvedValue(okOutcome());
});

describeIfDb('ban rule routes require the mod:* key of what they do', () => {
  it('refuses POST /banned-ips to a role with Squad ban and only mod:ban_temp', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/banned-ips',
      headers: await sessionWithKeys(['mod:ban_temp']),
      payload: JSON.stringify({ pattern: '203.0.113.201' }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    expect(await countIpRules('203.0.113.201')).toBe(0);
  });

  it('refuses POST /banned-names to a role with Squad ban and only mod:ban_temp', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/banned-names',
      headers: await sessionWithKeys(['mod:ban_temp']),
      payload: JSON.stringify({ pattern: 'BanRulePermNick' }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    expect(await countNameRules('BanRulePermNick')).toBe(0);
  });

  it('refuses PATCH of an IP rule and a nick rule to a role with only mod:ban_temp', async () => {
    const [ipRule] = await h.db
      .insert(bannedIpRules)
      .values({ pattern: '203.0.113.202', reason: 'before' })
      .returning({ id: bannedIpRules.id });
    const [nameRule] = await h.db
      .insert(bannedNameRules)
      .values({ pattern: 'BanRulePermPatch', reason: 'before' })
      .returning({ id: bannedNameRules.id });
    const headers = await sessionWithKeys(['mod:ban_temp']);

    const ip = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-ips/${ipRule?.id}`,
      headers,
      payload: JSON.stringify({ reason: 'after' }),
    });
    const name = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-names/${nameRule?.id}`,
      headers,
      payload: JSON.stringify({ reason: 'after' }),
    });

    expect(ip.statusCode).toBe(403);
    expect(ip.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    expect(name.statusCode).toBe(403);
    expect(name.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    const [nameAfter] = await h.db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.id, nameRule?.id ?? ''));
    expect(nameAfter?.reason).toBe('before');
    const [ipAfter] = await h.db
      .select()
      .from(bannedIpRules)
      .where(eq(bannedIpRules.id, ipRule?.id ?? ''));
    expect(ipAfter?.reason).toBe('before');
  });

  it.each([
    { path: 'banned-ips', pattern: '203.0.113.203' },
    { path: 'banned-names', pattern: 'BanRulePermDelete' },
  ])(
    'refuses DELETE /$path to a role without mod:unban and keeps the rule',
    async ({ path, pattern }) => {
      const [rule] =
        path === 'banned-ips'
          ? await h.db.insert(bannedIpRules).values({ pattern }).returning({ id: bannedIpRules.id })
          : await h.db
              .insert(bannedNameRules)
              .values({ pattern })
              .returning({ id: bannedNameRules.id });

      const res = await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/${path}/${rule?.id}`,
        headers: { cookie: (await sessionWithKeys(['mod:ban_temp', 'mod:ban_perm'])).cookie ?? '' },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:unban' });
      expect(
        path === 'banned-ips' ? await countIpRules(pattern) : await countNameRules(pattern),
      ).toBe(1);
    },
  );

  it('refuses a bulk ban of 400 days to a role with Squad ban and only mod:ban_temp', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/moderation-actions/bulk',
      headers: await sessionWithKeys(['mod:ban_temp']),
      payload: bulkPayload({ ban_length: '400d', ban_subject: 'account' }),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    expect(sendRconCommandViaWorker).not.toHaveBeenCalled();
  });

  it.each(['30d', '365d', '1y'])(
    'lets a role with only mod:ban_temp ban for %s',
    async (banLength) => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/moderation-actions/bulk',
        headers: await sessionWithKeys(['mod:ban_temp']),
        payload: bulkPayload({ ban_length: banLength, ban_subject: 'account' }),
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ applied: 1, failed: 0 });
    },
  );

  it.each(['366d', '53w', '13M'])(
    'requires mod:ban_perm for a ban of %s, just over a year',
    async (banLength) => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/moderation-actions/bulk',
        headers: await sessionWithKeys(['mod:ban_temp']),
        payload: bulkPayload({ ban_length: banLength, ban_subject: 'account' }),
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:ban_perm' });
    },
  );

  it('answers 409 rule_already_exists for an existing IP and nick pattern', async () => {
    const headers = await sessionWithKeys(['mod:ban_perm']);
    const ipPayload = JSON.stringify({ pattern: '203.0.113.204' });
    const namePayload = JSON.stringify({ pattern: 'BanRulePermTwice' });

    for (const [url, payload] of [
      ['/api/v1/banned-ips', ipPayload],
      ['/api/v1/banned-names', namePayload],
    ] as const) {
      const first = await h.app.inject({ method: 'POST', url, headers, payload });
      const second = await h.app.inject({ method: 'POST', url, headers, payload });

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(409);
      expect(second.json()).toEqual({ error: 'rule_already_exists' });
    }
    expect(await countIpRules('203.0.113.204')).toBe(1);
    expect(await countNameRules('BanRulePermTwice')).toBe(1);
  });

  it('reuses the row when a bulk nick ban hits an existing pattern', async () => {
    const cookie = await loginAsOwner(h);
    const send = () =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/moderation-actions/bulk',
        headers: { cookie, 'content-type': 'application/json' },
        payload: bulkPayload({ ban_length: '0', ban_subject: 'nick' }),
      });

    const first = await send();
    const second = await send();

    expect(first.json()).toMatchObject({ applied: 1 });
    expect(second.json()).toMatchObject({ applied: 1 });
    expect(await countNameRules(TARGET_NAME)).toBe(1);
  });
  it('refuses a PATCH that lifts a rule to a role without mod:unban and keeps the rule', async () => {
    const [ipRule] = await h.db
      .insert(bannedIpRules)
      .values({ pattern: '203.0.113.205' })
      .returning({ id: bannedIpRules.id });
    const [nameRule] = await h.db
      .insert(bannedNameRules)
      .values({ pattern: 'BanRulePermLift' })
      .returning({ id: bannedNameRules.id });
    const headers = await sessionWithKeys(['mod:ban_temp', 'mod:ban_perm']);
    const attempts = [
      ['banned-ips', ipRule?.id, { is_active: false }],
      ['banned-ips', ipRule?.id, { pattern: '203.0.113.206' }],
      ['banned-names', nameRule?.id, { is_active: false }],
      ['banned-names', nameRule?.id, { pattern: 'BanRulePermElsewhere' }],
      ['banned-names', nameRule?.id, { match_type: 'substring' }],
      ['banned-names', nameRule?.id, { action: 'alert' }],
    ] as const;

    for (const [path, id, body] of attempts) {
      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/${path}/${id}`,
        headers,
        payload: JSON.stringify(body),
      });

      expect(res.statusCode, JSON.stringify(body)).toBe(403);
      expect(res.json()).toEqual({ error: 'forbidden', required: 'mod:unban' });
    }
    const [ipAfter] = await h.db
      .select()
      .from(bannedIpRules)
      .where(eq(bannedIpRules.id, ipRule?.id ?? ''));
    const [nameAfter] = await h.db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.id, nameRule?.id ?? ''));
    expect(ipAfter).toMatchObject({ pattern: '203.0.113.205', isActive: true });
    expect(nameAfter).toMatchObject({
      pattern: 'BanRulePermLift',
      matchType: 'exact',
      action: 'kick',
      isActive: true,
    });
  });

  it('lets mod:ban_perm edit a reason and mod:unban deactivate a rule', async () => {
    const [ipRule] = await h.db
      .insert(bannedIpRules)
      .values({ pattern: '203.0.113.207' })
      .returning({ id: bannedIpRules.id });

    const reasonOnly = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-ips/${ipRule?.id}`,
      headers: await sessionWithKeys(['mod:ban_perm']),
      payload: JSON.stringify({ reason: 'edited', is_active: true }),
    });
    const deactivate = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-ips/${ipRule?.id}`,
      headers: await sessionWithKeys(['mod:ban_perm', 'mod:unban']),
      payload: JSON.stringify({ is_active: false }),
    });

    expect(reasonOnly.statusCode).toBe(200);
    expect(deactivate.statusCode).toBe(200);
  });

  it.each([
    { keys: ['mod:ban_temp'], canMutate: false, canDelete: false },
    { keys: ['mod:ban_perm'], canMutate: true, canDelete: false },
    { keys: ['mod:unban'], canMutate: false, canDelete: true },
    { keys: ['mod:ban_perm', 'mod:unban'], canMutate: true, canDelete: true },
  ])(
    'reports can_mutate=$canMutate and can_delete=$canDelete for $keys on both lists',
    async ({ keys, canMutate, canDelete }) => {
      const headers = await sessionWithKeys([...keys, 'player:view']);

      for (const url of ['/api/v1/banned-ips', '/api/v1/banned-names']) {
        const res = await h.app.inject({ method: 'GET', url, headers });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ can_mutate: canMutate, can_delete: canDelete });
      }
    },
  );

  it('lets mod:ban_perm alone save the dialog payload of an unchanged rule with a new reason', async () => {
    const [rule] = await h.db
      .insert(bannedNameRules)
      .values({ pattern: 'BanRulePermFullEdit', matchType: 'substring', reason: 'old' })
      .returning({ id: bannedNameRules.id });

    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-names/${rule?.id}`,
      headers: await sessionWithKeys(['mod:ban_perm']),
      payload: JSON.stringify({
        pattern: 'BanRulePermFullEdit',
        match_type: 'substring',
        action: 'kick',
        reason: 'new',
        is_active: true,
      }),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ reason: 'new', match_type: 'substring', is_active: true });
  });

  it('lets mod:ban_perm alone tighten alert to kick and re-activate an inactive rule', async () => {
    const [alertRule] = await h.db
      .insert(bannedNameRules)
      .values({ pattern: 'BanRulePermAlert', action: 'alert' })
      .returning({ id: bannedNameRules.id });
    const [inactiveIp] = await h.db
      .insert(bannedIpRules)
      .values({ pattern: '203.0.113.208', isActive: false })
      .returning({ id: bannedIpRules.id });
    const [inactiveName] = await h.db
      .insert(bannedNameRules)
      .values({ pattern: 'BanRulePermInactive', isActive: false })
      .returning({ id: bannedNameRules.id });
    const headers = await sessionWithKeys(['mod:ban_perm']);

    const tighten = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-names/${alertRule?.id}`,
      headers,
      payload: JSON.stringify({ action: 'kick' }),
    });
    const reactivateIp = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-ips/${inactiveIp?.id}`,
      headers,
      payload: JSON.stringify({ is_active: true }),
    });
    const reactivateName = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/banned-names/${inactiveName?.id}`,
      headers,
      payload: JSON.stringify({ is_active: true }),
    });

    expect(tighten.statusCode).toBe(200);
    expect(tighten.json()).toMatchObject({ action: 'kick' });
    expect(reactivateIp.statusCode).toBe(200);
    expect(reactivateIp.json()).toMatchObject({ is_active: true });
    expect(reactivateName.statusCode).toBe(200);
    expect(reactivateName.json()).toMatchObject({ is_active: true });
  });

  it.each(['banned-ips', 'banned-names'] as const)(
    'answers 409 rule_changed on %s when the rule changed after the lift check read it',
    async (path) => {
      const table = path === 'banned-ips' ? bannedIpRules : bannedNameRules;
      const pattern = path === 'banned-ips' ? '203.0.113.209' : 'BanRulePermRace';
      const [rule] =
        path === 'banned-ips'
          ? await h.db.insert(bannedIpRules).values({ pattern }).returning()
          : await h.db.insert(bannedNameRules).values({ pattern }).returning();
      if (!rule) throw new Error('rule missing');
      const headers = await sessionWithKeys(['mod:ban_perm', 'mod:unban']);
      // A concurrent edit lands after the handler read the rule: its read still sees the old row.
      await h.db
        .update(table as typeof bannedNameRules)
        .set({ pattern: `${pattern}-moved` })
        .where(eq(table.id, rule.id));
      const realSelect = h.db.select.bind(h.db) as (...args: unknown[]) => {
        from: (from: unknown) => unknown;
      };
      const select = vi.spyOn(h.db, 'select').mockImplementation(((...args: unknown[]) => {
        const builder = realSelect(...args);
        const realFrom = builder.from.bind(builder);
        builder.from = (from: unknown) =>
          from === table && args.length === 0
            ? { where: () => ({ limit: async () => [rule] }) }
            : realFrom(from);
        return builder;
      }) as unknown as typeof h.db.select);

      let res: Awaited<ReturnType<typeof h.app.inject>>;
      try {
        res = await h.app.inject({
          method: 'PATCH',
          url: `/api/v1/${path}/${rule.id}`,
          headers,
          payload: JSON.stringify({ is_active: false }),
        });
      } finally {
        select.mockRestore();
      }

      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'rule_changed' });
      const [after] = await h.db
        .select()
        .from(table as typeof bannedNameRules)
        .where(eq(table.id, rule.id));
      expect(after).toMatchObject({ pattern: `${pattern}-moved`, isActive: true });
    },
  );

  it.each([
    { url: '/api/v1/banned-ips', table: bannedIpRules, pattern: '203.0.113.210' },
    { url: '/api/v1/banned-names', table: bannedNameRules, pattern: 'BanRulePermVanished' },
  ])(
    'answers 500 insert_failed on POST $url when the conflicting rule is gone before the read-back',
    async ({ url, table, pattern }) => {
      const headers = await sessionWithKeys(['mod:ban_perm']);
      const first = await h.app.inject({
        method: 'POST',
        url,
        headers,
        payload: JSON.stringify({ pattern }),
      });
      expect(first.statusCode).toBe(201);

      const select = hideRuleReadBack(table);
      let res: Awaited<ReturnType<typeof h.app.inject>>;
      try {
        res = await h.app.inject({
          method: 'POST',
          url,
          headers,
          payload: JSON.stringify({ pattern }),
        });
      } finally {
        select.mockRestore();
      }

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'insert_failed' });
    },
  );

  it('fails a bulk nick ban with rule_lookup_failed when the conflicting rule is gone before the read-back', async () => {
    await h.db.insert(bannedNameRules).values({ pattern: TARGET_NAME }).onConflictDoNothing();
    const cookie = await loginAsOwner(h);

    const select = hideRuleReadBack(bannedNameRules);
    let res: Awaited<ReturnType<typeof h.app.inject>>;
    try {
      res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/moderation-actions/bulk',
        headers: { cookie, 'content-type': 'application/json' },
        payload: bulkPayload({ ban_length: '0', ban_subject: 'nick' }),
      });
    } finally {
      select.mockRestore();
    }

    expect(res.json()).toMatchObject({
      applied: 0,
      failed: 1,
      results: [{ player_id: targetId, status: 'failed', detail: 'rule_lookup_failed' }],
    });
    expect(await countNameRules(TARGET_NAME)).toBe(1);
  });

  it('finds an existing exact nick rule when the insert leaves match_type to the column default', async () => {
    const [existing] = await h.db
      .insert(bannedNameRules)
      .values({ pattern: 'BanRulePermDefaultType' })
      .returning();

    const rule = await upsertBanRule(h.db, {
      kind: 'name',
      values: { pattern: 'BanRulePermDefaultType', reason: 'again' },
    });

    expect(rule).toMatchObject({ kind: 'name', created: false, row: { id: existing?.id } });
    expect(await countNameRules('BanRulePermDefaultType')).toBe(1);
  });

  it('names the author of a rule, and answers null without one or once the author is gone', async () => {
    expect(await ruleAuthorName(h.db, targetId)).toBe(TARGET_NAME);
    expect(await ruleAuthorName(h.db, null)).toBeNull();
    expect(await ruleAuthorName(h.db, uuidv7())).toBeNull();
  });

  it.each(['banned-ips', 'banned-names'] as const)(
    'answers %s PATCH with the unchanged rule when the body changes nothing',
    async (path) => {
      const pattern = path === 'banned-ips' ? '203.0.113.211' : 'BanRulePermNoop';
      const [rule] =
        path === 'banned-ips'
          ? await h.db.insert(bannedIpRules).values({ pattern, reason: 'kept' }).returning()
          : await h.db.insert(bannedNameRules).values({ pattern, reason: 'kept' }).returning();

      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/${path}/${rule?.id}`,
        headers: await sessionWithKeys(['mod:ban_perm']),
        payload: JSON.stringify({}),
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: rule?.id, reason: 'kept', is_active: true });
      const table = path === 'banned-ips' ? bannedIpRules : bannedNameRules;
      const [after] = await h.db
        .select()
        .from(table as typeof bannedNameRules)
        .where(eq(table.id, rule?.id ?? ''));
      expect(after).toMatchObject({ pattern, reason: 'kept', isActive: true });
    },
  );

  it.each(['banned-ips', 'banned-names'] as const)(
    'answers 404 rule_not_found on %s when the rule was deleted after the handler read it',
    async (path) => {
      const table = path === 'banned-ips' ? bannedIpRules : bannedNameRules;
      const pattern = path === 'banned-ips' ? '203.0.113.212' : 'BanRulePermGone';
      const [rule] =
        path === 'banned-ips'
          ? await h.db.insert(bannedIpRules).values({ pattern }).returning()
          : await h.db.insert(bannedNameRules).values({ pattern }).returning();
      if (!rule) throw new Error('rule missing');
      const headers = await sessionWithKeys(['mod:ban_perm']);
      // A concurrent DELETE lands after the handler read the rule: its read still sees the row.
      await h.db.delete(table).where(eq(table.id, rule.id));
      const realSelect = h.db.select.bind(h.db) as (...args: unknown[]) => {
        from: (from: unknown) => unknown;
      };
      const select = vi.spyOn(h.db, 'select').mockImplementation(((...args: unknown[]) => {
        const builder = realSelect(...args);
        const realFrom = builder.from.bind(builder);
        builder.from = (from: unknown) =>
          from === table && args.length === 0
            ? { where: () => ({ limit: async () => [rule] }) }
            : realFrom(from);
        return builder;
      }) as unknown as typeof h.db.select);

      let res: Awaited<ReturnType<typeof h.app.inject>>;
      try {
        res = await h.app.inject({
          method: 'PATCH',
          url: `/api/v1/${path}/${rule.id}`,
          headers,
          payload: JSON.stringify({ reason: 'late' }),
        });
      } finally {
        select.mockRestore();
      }

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'rule_not_found' });
    },
  );

  it.each(['banned-ips', 'banned-names'] as const)(
    'lets a database error of a %s PATCH other than a unique violation through as a 500',
    async (path) => {
      const table = path === 'banned-ips' ? bannedIpRules : bannedNameRules;
      const pattern = path === 'banned-ips' ? '203.0.113.213' : 'BanRulePermDbDown';
      const [rule] =
        path === 'banned-ips'
          ? await h.db.insert(bannedIpRules).values({ pattern }).returning()
          : await h.db.insert(bannedNameRules).values({ pattern }).returning();
      const headers = await sessionWithKeys(['mod:ban_perm']);
      const realUpdate = h.db.update.bind(h.db) as (target: unknown) => unknown;
      const update = vi.spyOn(h.db, 'update').mockImplementation(((target: unknown) => {
        if (target === table) throw new Error('connection lost');
        return realUpdate(target);
      }) as unknown as typeof h.db.update);

      let res: Awaited<ReturnType<typeof h.app.inject>>;
      try {
        res = await h.app.inject({
          method: 'PATCH',
          url: `/api/v1/${path}/${rule?.id}`,
          headers,
          payload: JSON.stringify({ reason: 'never' }),
        });
      } finally {
        update.mockRestore();
      }

      expect(res.statusCode).toBe(500);
      const [after] = await h.db
        .select()
        .from(table as typeof bannedNameRules)
        .where(eq(table.id, rule?.id ?? ''));
      expect(after?.reason).toBeNull();
    },
  );

  it.each(['banned-ips', 'banned-names'] as const)(
    'answers 409 rule_already_exists on a %s PATCH to a pattern another rule holds',
    async (path) => {
      const [taken, moving] =
        path === 'banned-ips'
          ? ['203.0.113.214', '203.0.113.215']
          : ['BanRulePermTaken', 'BanRulePermMoving'];
      const table = path === 'banned-ips' ? bannedIpRules : bannedNameRules;
      await h.db.insert(table as typeof bannedNameRules).values({ pattern: taken });
      const [rule] = await h.db
        .insert(table as typeof bannedNameRules)
        .values({ pattern: moving })
        .returning();

      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/${path}/${rule?.id}`,
        headers: await sessionWithKeys(['mod:ban_perm', 'mod:unban']),
        payload: JSON.stringify({ pattern: taken }),
      });

      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'rule_already_exists' });
      const [after] = await h.db
        .select()
        .from(table as typeof bannedNameRules)
        .where(eq(table.id, rule?.id ?? ''));
      expect(after?.pattern).toBe(moving);
    },
  );
});
