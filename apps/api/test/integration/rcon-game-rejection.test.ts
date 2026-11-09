import {
  chatMessages,
  events,
  layers,
  moderationActions,
  players,
  servers,
} from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { auditLogMark } from '../helpers/audit-since.js';
import { type FakeRconWorker, startFakeRconWorker } from '../helpers/fake-rcon-worker.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './harness.js';

/**
 * #182: worker-rcon reports `ok: true` for any reply the socket delivered, so a command the game
 * answered with a failure text used to be recorded and shown as applied. These tests drive the real
 * routes against a fake worker that answers `ok` with the game's rejection text (the pattern of
 * server-squad-actions.test.ts) and assert nothing is written as applied. A reply that is no known
 * rejection is `unconfirmed` (no success wording of these commands was ever observed): the response,
 * the audit row and the ledger row say so.
 */

const NOT_FOUND = 'ERROR: Unable to find player with name or id (eos-rejection-target)';
const LAYER = `RejectionTestLayer_${Date.now().toString(36)}`;

let h: IntegrationHarness;
let serverId: string;
let targetId: string;
let worker: FakeRconWorker | null = null;

async function startWorker(response: string) {
  worker = await startFakeRconWorker(h.redis, serverId, () => ({ kind: 'ok', response }));
  return worker;
}

function moderate(cookie: string, action: { action_type: 'kick' | 'ban'; ban_length?: string }) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/players/${targetId}/moderation-actions`,
    headers: { cookie },
    payload: { server_id: serverId, reason: 'rejection test', ...action },
  });
}

function kickPlayer(cookie: string) {
  return moderate(cookie, { action_type: 'kick' });
}

function post(cookie: string, path: string, payload?: Record<string, unknown>) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${serverId}${path}`,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });
}

async function seedSquad(eosIds: string[]) {
  await h.redis.set(
    `rcon:roster:${serverId}`,
    JSON.stringify({
      server_id: serverId,
      polled_at: new Date().toISOString(),
      players: eosIds.map((eos, index) => ({
        rcon_id: index,
        eos_id: eos,
        steam_id64: null,
        name: `Member${index}`,
        team_id: 1,
        squad_id: 4,
        is_leader: false,
        role: null,
        first_seen_at: '2026-07-09T09:55:00.000Z',
      })),
    }),
  );
}

async function chatRows() {
  return h.db.select().from(chatMessages).where(eq(chatMessages.serverId, serverId));
}

/** EVT-1 `moderation.*` events of the test server: the Discord notification reads these. */
async function moderationEvents() {
  const rows = await h.db.select().from(events).where(eq(events.serverId, serverId));
  return rows.filter((row) => row.kind.startsWith('moderation.'));
}

async function ledgerRows() {
  return h.db.select().from(moderationActions).where(eq(moderationActions.playerId, targetId));
}

describeIfDb('game-side rejection of operator commands (#182)', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: testSteamId(189300) },
      seedOwnerGuard: true,
    });
    const [target] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(189301),
        canonicalName: 'RejectionTarget',
        canonicalNameNormalized: 'rejectiontarget',
        eosId: 'eos-rejection-target',
      })
      .returning({ id: players.id });
    if (!target) throw new Error('target seed failed');
    targetId = target.id;
    await h.db.insert(layers).values({
      id: uuidv7(),
      name: LAYER,
      map: 'Rejection Test Map',
      gamemode: 'RAAS',
      version: 'v1',
      isSeed: false,
      teams: {},
    });
  });

  beforeEach(async () => {
    serverId = uuidv7();
    await h.db
      .insert(servers)
      .values({ id: serverId, displayName: 'Rejection Test', slug: `rejection-${serverId}` });
    await h.db.delete(moderationActions).where(eq(moderationActions.playerId, targetId));
  });

  afterEach(async () => {
    await worker?.stop();
    worker = null;
    await h.redis.del(`rcon:status:${serverId}`, `rcon:roster:${serverId}`);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('refuses a kick the game answered with "player not found" and records no ledger row', async () => {
    const fake = await startWorker(NOT_FOUND);

    const res = await kickPlayer(await loginAsOwner(h));

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({
      error: 'action_failed',
      reason: 'game_rejected',
      detail: NOT_FOUND,
    });
    expect(fake.requests).toHaveLength(1);
    expect(await ledgerRows()).toEqual([]);
    expect(await moderationEvents()).toEqual([]);
  });

  it('records an unrecognised kick reply as applied but marks its verdict unknown', async () => {
    await startWorker('Kicked player 3');

    const res = await kickPlayer(await loginAsOwner(h));

    expect(res.statusCode).toBe(200);
    const rows = await ledgerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.context).toMatchObject({
      reply_verdict: 'unknown',
      reply_outcome: 'unconfirmed',
      rcon_reply: 'Kicked player 3',
    });
    expect((await moderationEvents()).map((event) => event.kind)).toEqual(['moderation.kick']);
  });

  it('refuses a ban the game answered with "player not found" and records no ledger row', async () => {
    const fake = await startWorker(NOT_FOUND);

    const res = await moderate(await loginAsOwner(h), { action_type: 'ban', ban_length: '1d' });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'action_failed', reason: 'game_rejected' });
    expect(fake.requests.map((request) => request.command)).toEqual(['AdminBan']);
    expect(await ledgerRows()).toEqual([]);
    expect(await moderationEvents()).toEqual([]);
  });

  it('records an unrecognised ban reply as unconfirmed until the game log confirms it', async () => {
    await startWorker('Banned player 3');

    const res = await moderate(await loginAsOwner(h), { action_type: 'ban', ban_length: '1d' });

    expect(res.statusCode).toBe(200);
    const rows = await ledgerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.context).toMatchObject({
      reply_verdict: 'unknown',
      reply_outcome: 'unconfirmed',
    });
    expect(rows[0]?.context).not.toHaveProperty('game_observed_event_id');
  });

  it('answers 502 for a rejected player message and logs nothing to the card', async () => {
    await startWorker(NOT_FOUND);

    const res = await post(await loginAsOwner(h), `/players/${targetId}/message`, {
      message: 'please read the rules',
      log_to_card: true,
    });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'message_failed', reason: 'game_rejected' });
    expect(await chatRows()).toEqual([]);
  });

  it('marks an unrecognised player-message reply unconfirmed in the response and the audit row', async () => {
    await startWorker('Warned');
    const cookie = await loginAsOwner(h);
    const since = await auditLogMark(h.db);

    const res = await post(cookie, `/players/${targetId}/message`, {
      message: 'please read the rules',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, response: 'Warned', outcome: 'unconfirmed' });
    const audit = await assertAuditRow(h, {
      action: 'server.player_message',
      resource: 'server',
      targetId: serverId,
      since,
    });
    expect(audit.afterSnapshot).toMatchObject({
      reply_verdict: 'unknown',
      outcome: 'unconfirmed',
    });
  });

  it('marks an unrecognised broadcast reply unconfirmed in the response and the audit row', async () => {
    await startWorker('Broadcast sent');
    const cookie = await loginAsOwner(h);
    const since = await auditLogMark(h.db);

    const res = await post(cookie, '/broadcast', { message: 'hello everyone' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, outcome: 'unconfirmed' });
    const audit = await assertAuditRow(h, {
      action: 'server.broadcast',
      resource: 'server',
      targetId: serverId,
      since,
    });
    expect(audit.afterSnapshot).toMatchObject({ outcome: 'unconfirmed' });
  });

  it('marks the broadcast reply captured on Training confirmed in the response and the audit row', async () => {
    await startWorker('Message broadcasted <hello everyone>');
    const cookie = await loginAsOwner(h);
    const since = await auditLogMark(h.db);

    const res = await post(cookie, '/broadcast', { message: 'hello everyone' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, outcome: 'confirmed' });
    const audit = await assertAuditRow(h, {
      action: 'server.broadcast',
      resource: 'server',
      targetId: serverId,
      since,
    });
    expect(audit.afterSnapshot).toMatchObject({ reply_verdict: 'accepted', outcome: 'confirmed' });
  });

  it('fails a squad message only when every recipient was rejected, and tells which one was', async () => {
    await seedSquad([`${'a'.repeat(30)}01`, `${'a'.repeat(30)}02`]);
    await startWorker(NOT_FOUND);

    const res = await post(await loginAsOwner(h), '/squads/4/message?team_id=1', {
      message: 'regroup now',
    });

    expect(res.statusCode).toBe(502);
    expect(res.json().recipients).toEqual([
      expect.objectContaining({ ok: false, reason: 'game_rejected', outcome: 'rejected' }),
      expect.objectContaining({ ok: false, reason: 'game_rejected', outcome: 'rejected' }),
    ]);
  });

  it('reports a squad message delivered to one recipient and rejected for the other', async () => {
    const [first, second] = [`${'b'.repeat(30)}01`, `${'b'.repeat(30)}02`];
    await seedSquad([first, second]);
    worker = await startFakeRconWorker(h.redis, serverId, (request) =>
      request.args[0] === second
        ? { kind: 'ok', response: NOT_FOUND }
        : { kind: 'ok', response: 'Warned' },
    );

    const res = await post(await loginAsOwner(h), '/squads/4/message?team_id=1', {
      message: 'regroup now',
    });

    expect(res.statusCode).toBe(200);
    const { recipients } = res.json();
    expect(recipients).toEqual([
      expect.objectContaining({ target: first, ok: true, outcome: 'unconfirmed' }),
      expect.objectContaining({
        target: second,
        ok: false,
        reason: 'game_rejected',
        outcome: 'rejected',
      }),
    ]);
  });

  it('answers 502 for a rejected broadcast and writes no chat_messages row', async () => {
    await startWorker('Missing argument 1: (Message).');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/broadcast`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { message: 'hello everyone' },
    });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'broadcast_failed', reason: 'game_rejected' });
    const rows = await h.db.select().from(chatMessages).where(eq(chatMessages.serverId, serverId));
    expect(rows).toEqual([]);
  });

  it('does not patch next_layer when the game rejected AdminSetNextLayer', async () => {
    await startWorker('ERROR: AdminSetNextLayer is not a valid admin command');
    await h.redis.set(
      `rcon:status:${serverId}`,
      JSON.stringify({ state: 'connected', next_layer: 'Anvil_RAAS_v1' }),
      'EX',
      120,
    );

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { layer: LAYER },
    });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'rcon_failed', reason: 'game_rejected' });
    const status = JSON.parse((await h.redis.get(`rcon:status:${serverId}`)) ?? '{}');
    expect(status.next_layer).toBe('Anvil_RAAS_v1');
  });

  it('does not patch next_layer when the game answered that the layer was not found', async () => {
    await startWorker(`ERROR: Unable to set next layer : layer Not Found : ${LAYER}`);
    await h.redis.set(
      `rcon:status:${serverId}`,
      JSON.stringify({ state: 'connected', next_layer: 'Anvil_RAAS_v1' }),
      'EX',
      120,
    );

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/map/next`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { layer: LAYER },
    });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({
      error: 'rcon_failed',
      reason: 'game_rejected',
      detail: `ERROR: Unable to set next layer : layer Not Found : ${LAYER}`,
    });
    const status = JSON.parse((await h.redis.get(`rcon:status:${serverId}`)) ?? '{}');
    expect(status.next_layer).toBe('Anvil_RAAS_v1');
  });

  it('does not announce a layer change the game rejected', async () => {
    await startWorker('ERROR: Unable to parse argument 1: (LayerName)');
    const since = await auditLogMark(h.db);

    const res = await post(await loginAsOwner(h), '/map/change', { layer: LAYER });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'rcon_failed', reason: 'game_rejected' });
    const audit = await assertAuditRow(h, {
      action: 'server.map.change',
      resource: 'server',
      targetId: serverId,
      since,
    });
    expect(audit.afterSnapshot).toBeNull();
  });

  it('does not announce an end match the game rejected', async () => {
    await startWorker('ERROR: AdminEndMatch is not a valid admin command');

    const res = await post(await loginAsOwner(h), '/map/end-match');

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'rcon_failed', reason: 'game_rejected' });
  });

  it.each([
    ['/map/next', { layer: LAYER }, 'server.map.set_next', `Set next layer to ${LAYER}`],
    ['/map/change', { layer: LAYER }, 'server.map.change', `Change layer to ${LAYER}`],
    ['/map/end-match', undefined, 'server.map.end_match', 'Match ended'],
  ] as const)(
    'marks the reply captured on Training to %s confirmed in the response and the audit row',
    async (path, payload, action, reply) => {
      await startWorker(reply);
      const cookie = await loginAsOwner(h);
      const since = await auditLogMark(h.db);

      const res = await post(cookie, path, payload);

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, outcome: 'confirmed' });
      const audit = await assertAuditRow(h, {
        action,
        resource: 'server',
        targetId: serverId,
        since,
      });
      expect(audit.afterSnapshot).toMatchObject({
        reply_verdict: 'accepted',
        outcome: 'confirmed',
      });
    },
  );

  it.each([
    ['/map/next', { layer: LAYER }, 'server.map.set_next'],
    ['/map/change', { layer: LAYER }, 'server.map.change'],
    ['/map/end-match', undefined, 'server.map.end_match'],
  ] as const)(
    'marks an unrecognised reply to %s unconfirmed in the response and the audit row',
    async (path, payload, action) => {
      await startWorker('OK');
      const cookie = await loginAsOwner(h);
      const since = await auditLogMark(h.db);

      const res = await post(cookie, path, payload);

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, outcome: 'unconfirmed' });
      const audit = await assertAuditRow(h, {
        action,
        resource: 'server',
        targetId: serverId,
        since,
      });
      expect(audit.afterSnapshot).toMatchObject({
        reply_verdict: 'unknown',
        outcome: 'unconfirmed',
      });
    },
  );
});
