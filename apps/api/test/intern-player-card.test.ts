import { chatMessages, moderationActions, roleSquadPermissions } from '@squad/db/schema';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../src/lib/rbac.js';
import { createSession } from '../src/lib/sessions.js';
import { seedPlayer, seedRole, seedServer } from './helpers/seed.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  makeFakeBridge,
} from './integration/harness.js';

const STEAM_RUN_BASE = 76561198300000000n + BigInt(Date.now() % 1_000_000_000);
const OWNER_STEAM_ID = STEAM_RUN_BASE + 5_000_000n;

/** The live-Squad permissions migration 0015 seeds for `Intern`: no `kick`, no `ban`. */
const INTERN_SQUAD_PERMISSIONS = [
  'balance',
  'chat',
  'cameraman',
  'reserve',
  'teamchange',
  'canseeadminchat',
] as const;

async function loginAs(h: IntegrationHarness, playerId: string): Promise<string> {
  invalidatePermissionCache(playerId);
  const { token } = await createSession(h.db, h.redis, {
    playerId,
    ip: null,
    userAgent: 'intern-player-card-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

/** An `Intern`-shaped role: the 0015 flags and Squad permissions, with `panel_access` as given. */
async function seedInternRole(h: IntegrationHarness, panelAccess: boolean): Promise<string> {
  const roleId = await seedRole(h.db, {
    panelAccess,
    combatView: true,
    canViewIps: false,
    canAssignRoles: false,
    canEditRoles: false,
  });
  await h.db
    .insert(roleSquadPermissions)
    .values(INTERN_SQUAD_PERMISSIONS.map((key) => ({ roleId, squadPermissionKey: key })));
  return roleId;
}

/**
 * The user story: a trainee moderator opens a player card and reads the player's history —
 * kills, teamkills, chat, warns, kicks and bans — without being able to kick or ban.
 */
describeIfDb('intern reads the player-card history', () => {
  let h: IntegrationHarness;
  let serverId: string;
  let suspect: string;
  let victim: string;
  let teammate: string;
  let veteran: string;
  let clean: string;
  let internCookie: string;
  let noPanelCookie: string;

  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM_ID },
      bridge: makeFakeBridge(),
      reusePublicSchema: true,
    });

    serverId = await seedServer(h.db, 'Intern Card');
    suspect = await seedPlayer(h.db, { name: 'Intern Suspect' });
    victim = await seedPlayer(h.db, { name: 'Intern Victim' });
    teammate = await seedPlayer(h.db, { name: 'Intern Teammate' });
    veteran = await seedPlayer(h.db, { name: 'Intern Veteran' });
    clean = await seedPlayer(h.db, { name: 'Intern Clean' });

    await h.db.execute(sql`
      INSERT INTO combat_events
        (event_type, server_id, match_id, attacker_player_id, victim_player_id,
         weapon, is_teamkill, occurred_at)
      VALUES
        ('death', ${serverId}::uuid, 7001, ${suspect}::uuid, ${victim}::uuid,
         'M4 M68', false, now() - interval '10 minutes'),
        ('death', ${serverId}::uuid, 7001, ${suspect}::uuid, ${teammate}::uuid,
         'Grenade', true, now() - interval '5 minutes')
    `);
    await h.db.insert(chatMessages).values({
      playerId: suspect,
      serverId,
      sentAt: new Date(),
      scope: 'all',
      message: 'intern-card chat line',
      source: 'log',
      isFlagged: false,
    });
    await h.db.insert(moderationActions).values(
      (['warn', 'kick', 'ban'] as const).map((actionType, index) => ({
        playerId: suspect,
        actionType,
        authorSystemLabel: 'intern-card-test',
        reason: `intern-card ${actionType}`,
        createdAt: new Date(Date.now() - (index + 1) * 60_000),
      })),
    );
    // The veteran's ban ran out long ago, one warn was reverted, the kick is the latest action.
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    await h.db.insert(moderationActions).values(
      [
        {
          playerId: veteran,
          actionType: 'ban',
          context: { ban_length: '1d' },
          createdAt: daysAgo(40),
        },
        { playerId: veteran, actionType: 'warn', createdAt: daysAgo(35) },
        { playerId: veteran, actionType: 'warn', createdAt: daysAgo(2) },
        { playerId: veteran, actionType: 'warn', createdAt: daysAgo(1), revertedAt: new Date() },
        { playerId: veteran, actionType: 'kick', reason: 'veteran kick', createdAt: daysAgo(0.5) },
        { playerId: veteran, actionType: 'note', createdAt: new Date() },
      ].map((row) => ({ authorSystemLabel: 'intern-card-test', ...row })),
    );

    const intern = await seedPlayer(h.db, {
      name: 'Intern Viewer',
      roleId: await seedInternRole(h, true),
    });
    const noPanel = await seedPlayer(h.db, {
      name: 'Intern Seeded',
      roleId: await seedInternRole(h, false),
    });
    internCookie = await loginAs(h, intern);
    noPanelCookie = await loginAs(h, noPanel);
  });

  afterAll(async () => {
    await h.db.execute(sql`DELETE FROM combat_events WHERE server_id = ${serverId}::uuid`);
    await h.db.execute(sql`DELETE FROM chat_messages WHERE server_id = ${serverId}::uuid`);
    await h.db.execute(
      sql`DELETE FROM moderation_actions WHERE player_id IN (${suspect}::uuid, ${veteran}::uuid)`,
    );
    await h.cleanup();
  });

  async function get(cookie: string, url: string) {
    return h.app.inject({ method: 'GET', url, headers: { cookie } });
  }

  describe('with panel_access', () => {
    it('opens the card itself', async () => {
      const res = await get(internCookie, `/api/v1/players/${suspect}`);
      expect(res.statusCode).toBe(200);
    });

    it('reads the kills, excluding teamkills', async () => {
      const res = await get(
        internCookie,
        `/api/v1/combat-events?attackerPlayerId=${suspect}&type=death&excludeTeamkills=true&limit=20`,
      );
      expect(res.statusCode).toBe(200);
      const rows = res.json<{ rows: { weapon: string; victim: { player_id: string } }[] }>().rows;
      expect(rows.map((row) => [row.weapon, row.victim.player_id])).toEqual([['M4 M68', victim]]);
    });

    it('reads the teamkills', async () => {
      const res = await get(internCookie, `/api/v1/players/${suspect}/teamkills`);
      expect(res.statusCode).toBe(200);
      expect(res.json<{ stats: { tk_total: number } }>().stats.tk_total).toBe(1);
    });

    it('reads the chat', async () => {
      const res = await get(internCookie, `/api/v1/chat/messages?playerId=${suspect}`);
      expect(res.statusCode).toBe(200);
      const messages = res.json<{ items: { message: string }[] }>().items.map((row) => row.message);
      expect(messages).toEqual(['intern-card chat line']);
    });

    it('reads the warns, kicks and bans', async () => {
      const res = await get(internCookie, `/api/v1/players/${suspect}/moderation-actions`);
      expect(res.statusCode).toBe(200);
      const types = res
        .json<{ actions: { action_type: string }[] }>()
        .actions.map((action) => action.action_type);
      expect(types).toEqual(['warn', 'kick', 'ban']);
    });

    it('reads the moderation summary: counts, the ban in force and the latest action', async () => {
      const res = await get(internCookie, `/api/v1/players/${suspect}/moderation-summary`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        warn: { total: 1, last_30d: 1 },
        kick: { total: 1, last_30d: 1 },
        ban: { total: 1, last_30d: 1 },
        // A ban without ban_length never expires.
        active_ban: { permanent: true },
        last_action: {
          action_type: 'warn',
          reason: 'intern-card warn',
          created_at: expect.any(String),
        },
      });
    });

    it('leaves reverted rows, expired bans and other action types out of the summary', async () => {
      const res = await get(internCookie, `/api/v1/players/${veteran}/moderation-summary`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        warn: { total: 2, last_30d: 1 },
        kick: { total: 1, last_30d: 1 },
        ban: { total: 1, last_30d: 0 },
        active_ban: null,
        last_action: {
          action_type: 'kick',
          reason: 'veteran kick',
          created_at: expect.any(String),
        },
      });
    });

    it('answers zeros for a player with no moderation history', async () => {
      const res = await get(internCookie, `/api/v1/players/${clean}/moderation-summary`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        warn: { total: 0, last_30d: 0 },
        kick: { total: 0, last_30d: 0 },
        ban: { total: 0, last_30d: 0 },
        active_ban: null,
        last_action: null,
      });
    });

    it('holds no kick, warn, ban, unban or IP-history permission', async () => {
      const res = await get(internCookie, '/api/v1/me');
      expect(res.statusCode).toBe(200);
      const me = res.json<{ permissions: string[]; combat_view: boolean }>();
      expect(me.permissions).toContain('player:view');
      expect(me.permissions).toContain('events:view');
      expect(me.combat_view).toBe(true);
      for (const key of ['mod:kick', 'mod:warn', 'mod:ban_temp', 'mod:ban_perm', 'mod:unban']) {
        expect(me.permissions).not.toContain(key);
      }
      expect(me.permissions).not.toContain('player:view_ips');
    });

    it('is refused a kick through the card', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/players/${suspect}/moderation-actions`,
        headers: { cookie: internCookie },
        payload: { action_type: 'kick', server_id: serverId, reason: 'intern tries' },
      });
      expect(res.statusCode).toBe(403);
    });
  });

  // Migration 0015 seeds `Intern` with panel_access = false: such a session is anonymous.
  it('without panel_access the card is closed', async () => {
    const res = await get(noPanelCookie, `/api/v1/players/${suspect}`);
    expect(res.statusCode).toBe(401);
    const summary = await get(noPanelCookie, `/api/v1/players/${suspect}/moderation-summary`);
    expect(summary.statusCode).toBe(401);
  });
});
