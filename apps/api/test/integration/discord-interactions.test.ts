import { generateKeyPairSync, sign } from 'node:crypto';
import { auditLog, playerDiscordLinks, players, roles, servers } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { rawEd25519PublicKeyHex } from '../../src/lib/discord-interactions.js';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { waitForAuditRows } from '../helpers/audit-since.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, makeFakeBridge } from './harness.js';

/**
 * DISCORD-6 (#153): the slash-command half. Interactions arrive over Discord's
 * HTTP transport, so the whole path — Ed25519 signature, link + panel_access
 * gate, ephemeral answers, audit — is exercised here against the real route.
 */

const EPHEMERAL = 64;
const PONG = 1;
const CHANNEL_MESSAGE = 4;

const ADMIN_STEAM = testSteamId(992010);
const NOACCESS_STEAM = testSteamId(992011);
const TARGET_STEAM = testSteamId(992012);
const EXPIRED_STEAM = testSteamId(992013);

const ADMIN_DISCORD_ID = '800000000000000101';
const NOACCESS_DISCORD_ID = '800000000000000102';
const UNLINKED_DISCORD_ID = '800000000000000103';
const EXPIRED_DISCORD_ID = '800000000000000104';

const URL = '/api/v1/integrations/discord/interactions';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_KEY_HEX = rawEd25519PublicKeyHex(publicKey);

let h: IntegrationHarness;
let adminPlayerId: string;
let targetPlayerId: string;
let serverId: string;

function signedInject(body: unknown, overrides: { signature?: string; timestamp?: string } = {}) {
  const rawBody = JSON.stringify(body);
  const timestamp = overrides.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature =
    overrides.signature ??
    sign(null, Buffer.from(timestamp + rawBody, 'utf8'), privateKey).toString('hex');
  return h.app.inject({
    method: 'POST',
    url: URL,
    headers: {
      'content-type': 'application/json',
      'x-signature-ed25519': signature,
      'x-signature-timestamp': timestamp,
    },
    payload: rawBody,
  });
}

function command(name: string, discordUserId: string, options: unknown[] = []) {
  return {
    type: 2,
    id: '1',
    application_id: '2',
    token: 'interaction-token',
    data: { id: '3', name, options },
    member: { user: { id: discordUserId, username: 'tester' } },
  };
}

describeIfDb('POST /api/v1/integrations/discord/interactions', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: ADMIN_STEAM },
      bridge: makeFakeBridge(),
      discordInteractionsPublicKey: PUBLIC_KEY_HEX,
    });
    adminPlayerId = h.seed.ownerPlayerId as string;

    const noAccessRoleId = uuidv7();
    await h.db.insert(roles).values({
      id: noAccessRoleId,
      name: 'discord-cmd-noaccess',
      color: 'sky',
      panelAccess: false,
    });
    const [noAccess] = await h.db
      .insert(players)
      .values({
        steamId64: NOACCESS_STEAM,
        canonicalName: 'DiscordCmdNoAccess',
        canonicalNameNormalized: 'discordcmdnoaccess',
        roleId: noAccessRoleId,
      })
      .returning({ id: players.id });
    const [target] = await h.db
      .insert(players)
      .values({
        steamId64: TARGET_STEAM,
        canonicalName: 'DiscordCmdTarget',
        canonicalNameNormalized: 'discordcmdtarget',
      })
      .returning({ id: players.id });
    targetPlayerId = target?.id as string;

    // A panel-access role whose grant already lapsed but that the role-expirer
    // tick has not stripped yet: RBAC treats it as no role at all (#140).
    const expiredRoleId = uuidv7();
    await h.db.insert(roles).values({
      id: expiredRoleId,
      name: 'discord-cmd-expired-admin',
      color: 'sky',
      panelAccess: true,
    });
    const [expired] = await h.db
      .insert(players)
      .values({
        steamId64: EXPIRED_STEAM,
        canonicalName: 'DiscordCmdExpired',
        canonicalNameNormalized: 'discordcmdexpired',
        roleId: expiredRoleId,
        roleExpiresAt: new Date(Date.now() - 60_000),
      })
      .returning({ id: players.id });

    await h.db.insert(playerDiscordLinks).values([
      { playerId: adminPlayerId, discordUserId: ADMIN_DISCORD_ID, discordUsername: 'admin#1' },
      {
        playerId: noAccess?.id as string,
        discordUserId: NOACCESS_DISCORD_ID,
        discordUsername: 'noaccess#1',
      },
      {
        playerId: expired?.id as string,
        discordUserId: EXPIRED_DISCORD_ID,
        discordUsername: 'expired#1',
      },
    ]);

    serverId = uuidv7();
    await h.db.insert(servers).values({
      id: serverId,
      displayName: 'Interactions Test',
      slug: `interactions-${serverId}`,
    });
    invalidateAllPermissionCaches();
  }, 60_000);

  afterAll(async () => {
    invalidateAllPermissionCaches();
    await h.redis.del(`rcon:status:${serverId}`, `rcon:roster:${serverId}`);
    await h.cleanup();
  }, 60_000);

  beforeEach(async () => {
    // Own the cache keys this suite reads: clear them at the top of setup so a
    // previous test's roster never leaks into the next assertion.
    await h.redis.del(`rcon:status:${serverId}`, `rcon:roster:${serverId}`);
  });

  it('answers Discord PING with PONG', async () => {
    const res = await signedInject({ type: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ type: PONG });
  });

  it('rejects an interaction whose signature does not verify', async () => {
    const res = await signedInject({ type: 1 }, { signature: '00'.repeat(64) });
    expect(res.statusCode).toBe(401);
  });

  it('rejects a validly signed interaction whose timestamp is stale (#141)', async () => {
    const stale = String(Math.floor(Date.now() / 1000) - 10 * 60);
    const res = await signedInject({ type: 1 }, { timestamp: stale });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'stale_timestamp' });
  });

  it('rejects a signed interaction whose timestamp is not a unix time (#141)', async () => {
    const res = await signedInject({ type: 1 }, { timestamp: 'not-a-number' });
    expect(res.statusCode).toBe(401);
  });

  it('rejects an interaction with no signature headers at all', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ type: 1 }),
    });
    expect(res.statusCode).toBe(401);
  });

  it('refuses /status from a Discord account that is not linked, with a linking hint', async () => {
    const res = await signedInject(command('status', UNLINKED_DISCORD_ID));

    expect(res.statusCode).toBe(200);
    const body = res.json() as { type: number; data: { content: string; flags: number } };
    expect(body.type).toBe(CHANNEL_MESSAGE);
    expect(body.data.flags).toBe(EPHEMERAL);
    expect(body.data.content).toContain('привяж');
  });

  it('refuses /status from a linked player whose role has no panel access', async () => {
    const res = await signedInject(command('status', NOACCESS_DISCORD_ID));

    const body = res.json() as { data: { content: string; flags: number } };
    expect(body.data.flags).toBe(EPHEMERAL);
    expect(body.data.content).toContain('доступ');
  });

  it('refuses every command from a linked player whose panel-access role has expired', async () => {
    for (const name of ['status', 'player', 'online-admins']) {
      const res = await signedInject(
        command(name, EXPIRED_DISCORD_ID, [{ name: 'query', value: 'DiscordCmdTarget' }]),
      );
      const body = res.json() as { data: { content: string; flags: number } };
      expect(body.data.flags).toBe(EPHEMERAL);
      expect(body.data.content, name).toContain('нет доступа');
    }
  });

  it('answers /status with the live map, players and queue, ephemerally', async () => {
    await h.redis.set(
      `rcon:status:${serverId}`,
      JSON.stringify({
        state: 'connected',
        current_map: 'Gorodok_RAAS_v1',
        player_count: 78,
        public_queue: 4,
      }),
      'EX',
      300,
    );

    const res = await signedInject(command('status', ADMIN_DISCORD_ID));

    const body = res.json() as { type: number; data: { content: string; flags: number } };
    expect(body.type).toBe(CHANNEL_MESSAGE);
    expect(body.data.flags).toBe(EPHEMERAL);
    expect(body.data.content).toContain('Gorodok_RAAS_v1');
    expect(body.data.content).toContain('78');
    expect(body.data.content).toContain('4');
  });

  it('shows a server as offline when its status snapshot has no usable state', async () => {
    await h.redis.set(`rcon:status:${serverId}`, JSON.stringify({ state: 5 }), 'EX', 300);

    const res = await signedInject(command('status', ADMIN_DISCORD_ID));

    const body = res.json() as { data: { content: string } };
    expect(body.data.content).toContain('офлайн');
  });

  it('ignores display fields of the wrong type in a status snapshot', async () => {
    await h.redis.set(
      `rcon:status:${serverId}`,
      JSON.stringify({
        state: 'connected',
        current_map: 'Gorodok_RAAS_v1',
        player_count: 'many',
        public_queue: { queued: 4 },
      }),
      'EX',
      300,
    );

    const res = await signedInject(command('status', ADMIN_DISCORD_ID));

    const body = res.json() as { data: { content: string } };
    expect(body.data.content).toContain('Gorodok_RAAS_v1');
    expect(body.data.content).toContain('игроков: 0 · очередь: 0');
  });

  it('answers a validly signed body that is not a JSON object instead of failing', async () => {
    const res = await signedInject(null);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { content: string; flags: number } };
    expect(body.data.flags).toBe(EPHEMERAL);
    expect(body.data.content).toContain('Неизвестный тип запроса');
  });

  it('finds a player by name and links to the panel page', async () => {
    const res = await signedInject(
      command('player', ADMIN_DISCORD_ID, [{ name: 'query', value: 'DiscordCmdTarget' }]),
    );

    const body = res.json() as { data: { content: string; flags: number } };
    expect(body.data.flags).toBe(EPHEMERAL);
    expect(body.data.content).toContain('DiscordCmdTarget');
    expect(body.data.content).toContain(`https://panel.test/players/${targetPlayerId}`);
  });

  it('finds the same player by steam_id64', async () => {
    const res = await signedInject(
      command('player', ADMIN_DISCORD_ID, [{ name: 'query', value: TARGET_STEAM.toString() }]),
    );

    const body = res.json() as { data: { content: string } };
    expect(body.data.content).toContain('DiscordCmdTarget');
    expect(body.data.content).toContain(`https://panel.test/players/${targetPlayerId}`);
  });

  it('treats LIKE wildcards in a /player query literally instead of matching anyone', async () => {
    for (const wildcard of ['%', '_', '%_%']) {
      const res = await signedInject(
        command('player', ADMIN_DISCORD_ID, [{ name: 'query', value: wildcard }]),
      );
      const body = res.json() as { data: { content: string } };
      expect(body.data.content, wildcard).toContain('не найден');
    }
  });

  it('reports no match for an unknown player query', async () => {
    const res = await signedInject(
      command('player', ADMIN_DISCORD_ID, [{ name: 'query', value: 'nobody-by-that-name-xyz' }]),
    );

    const body = res.json() as { data: { content: string } };
    expect(body.data.content).toContain('не найден');
  });

  it('lists only roster players whose role grants panel access for /online-admins', async () => {
    await h.redis.set(
      `rcon:roster:${serverId}`,
      JSON.stringify({
        server_id: serverId,
        polled_at: new Date().toISOString(),
        players: [
          { steam_id64: ADMIN_STEAM.toString(), name: 'AdminOnline' },
          { steam_id64: TARGET_STEAM.toString(), name: 'DiscordCmdTarget' },
        ],
      }),
      'EX',
      90,
    );

    const res = await signedInject(command('online-admins', ADMIN_DISCORD_ID));

    const body = res.json() as { data: { content: string; flags: number } };
    expect(body.data.flags).toBe(EPHEMERAL);
    expect(body.data.content).toContain('AdminOnline');
    expect(body.data.content).not.toContain('DiscordCmdTarget');
  });

  it('does not list a roster player whose panel-access role has expired for /online-admins', async () => {
    await h.redis.set(
      `rcon:roster:${serverId}`,
      JSON.stringify({
        server_id: serverId,
        polled_at: new Date().toISOString(),
        players: [
          { steam_id64: ADMIN_STEAM.toString(), name: 'AdminOnline' },
          { steam_id64: EXPIRED_STEAM.toString(), name: 'ExpiredAdminOnline' },
        ],
      }),
      'EX',
      90,
    );

    const res = await signedInject(command('online-admins', ADMIN_DISCORD_ID));

    const body = res.json() as { data: { content: string } };
    expect(body.data.content).toContain('AdminOnline');
    expect(body.data.content).not.toContain('ExpiredAdminOnline');
  });

  it('writes an audit row with the linked player as actor for every command', async () => {
    const cases: Array<[string, string]> = [
      ['status', 'discord.command.status'],
      ['online-admins', 'discord.command.online_admins'],
    ];
    for (const [name, actionType] of cases) {
      const before = await h.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(and(eq(auditLog.actionType, actionType), eq(auditLog.actorPlayerId, adminPlayerId)));
      await signedInject(command(name, ADMIN_DISCORD_ID));
      const rows = await waitForAuditRows(
        h.db,
        and(eq(auditLog.actionType, actionType), eq(auditLog.actorPlayerId, adminPlayerId)),
        before.length + 1,
      );
      const row = rows.at(-1);
      expect(row, `expected an audit row for ${actionType}`).toBeDefined();
      expect(row?.actorKind).toBe('steam');
      expect(row?.targetType).toBe('discord_command');
    }
  });

  it('audits a refused command from an unlinked account as a bare interaction, not as a command', async () => {
    const commandRows = () =>
      h.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(eq(auditLog.actionType, 'discord.command.status'));
    const interactionRows = () =>
      h.db.select().from(auditLog).where(eq(auditLog.actionType, 'discord.interaction'));
    const commandsBefore = (await commandRows()).length;
    const interactionsBefore = (await interactionRows()).length;

    await signedInject(command('status', UNLINKED_DISCORD_ID));

    const interactions = await waitForAuditRows(
      h.db,
      eq(auditLog.actionType, 'discord.interaction'),
      interactionsBefore + 1,
    );
    expect(interactions.at(-1)).toMatchObject({
      actorKind: 'system',
      actorSystemLabel: 'http-anonymous',
      targetType: 'discord_command',
      statusCode: 200,
    });
    expect((await commandRows()).length).toBe(commandsBefore);
  });

  it('answers an unknown command name without crashing', async () => {
    const res = await signedInject(command('definitely-not-a-command', ADMIN_DISCORD_ID));
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { content: string; flags: number } };
    expect(body.data.flags).toBe(EPHEMERAL);
  });
});
