import { chatMessages, players, servers } from '@squad/db/schema';
import { rconCommandStream } from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  type FakeRconWorker,
  type FakeRconWorkerReply,
  startFakeRconWorker,
} from '../helpers/fake-rcon-worker.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './harness.js';

/**
 * Characterization of origin/dev 9016f2d22 (T12.1, #182): what the three messaging routes
 * (`/broadcast` with `AdminBroadcast`, `/squads/:id/message` and `/players/:id/message` with
 * `AdminWarn`) answer and record for every delivery result of their RCON command. Expected values
 * are what the code did when this file was written; a surprising one is named in its title.
 *
 * These routes have no direct fallback: a worker that is not connected is a failure. The worker
 * path is driven through a fake worker on Redis (`startFakeRconWorker`), so the file does not
 * depend on the client, the codec or the outcome decoding it exercises. The journal rows of that
 * path are written by worker-rcon from the `source` field of the command stream entry, which is
 * what is asserted here.
 */

const OWNER_STEAM_ID = testSteamId(188400);
const TARGET_EOS_ID = 'eos-messaging-char-target';
const PAUSED_UNTIL = new Date(Date.now() + 600_000).toISOString();
const BROADCAST_REPLY = 'Message broadcasted <Server restarting soon>';
const BROADCAST_REJECTION = 'ERROR: AdminBroadcast is not a valid admin command';
const WARN_REJECTION = 'ERROR: Unable to find player with name or id (eos-a1)';

let h: IntegrationHarness;
let serverId: string;
let targetPlayerId: string;
let worker: FakeRconWorker | undefined;

/** How the worker side is arranged for one case. */
type Arrangement =
  | { kind: 'worker'; reply: (command: string, target: string | undefined) => FakeRconWorkerReply }
  | { kind: 'paused' }
  | { kind: 'none' };

async function arrange(arrangement: Arrangement): Promise<void> {
  if (arrangement.kind === 'worker') {
    const { reply } = arrangement;
    worker = await startFakeRconWorker(h.redis, serverId, (request) =>
      reply(request.command, request.args[0]),
    );
  } else if (arrangement.kind === 'paused') {
    await h.redis.set(
      `rcon:status:${serverId}`,
      JSON.stringify({ state: 'paused', until: PAUSED_UNTIL, by_name: 'Operator' }),
      'EX',
      120,
    );
  }
}

const ok = (response: string): Arrangement => ({
  kind: 'worker',
  reply: () => ({ kind: 'ok', response }),
});
const failed = (error: string): Arrangement => ({
  kind: 'worker',
  reply: () => ({ kind: 'error', error }),
});

/** The command stream entries of the server: command, arguments and the `source` field. */
async function streamOf() {
  const entries = await h.redis.xrange(rconCommandStream(serverId), '-', '+');
  return entries.map(([, fields]) => {
    const request = JSON.parse(fields[fields.indexOf('request') + 1] ?? '{}') as {
      command: string;
      args: string[];
    };
    return {
      command: request.command,
      args: request.args,
      source: fields[fields.indexOf('source') + 1],
      hasDeadline: fields.includes('deadline_at'),
    };
  });
}

async function chatRows() {
  return h.db.select().from(chatMessages).where(eq(chatMessages.serverId, serverId));
}

/** Failure results shared by the three routes: title, arrangement, reason and detail the routes report. */
const FAILURES: ReadonlyArray<{
  title: string;
  arrangement: Arrangement;
  reason: string;
  detail?: string;
  enqueued: boolean;
}> = [
  {
    title: 'game-rejected',
    arrangement: ok(BROADCAST_REJECTION),
    reason: 'game_rejected',
    detail: BROADCAST_REJECTION,
    enqueued: true,
  },
  {
    title: 'not sent (worker answers rcon not connected)',
    arrangement: failed('rcon not connected'),
    reason: 'worker_rejected',
    detail: 'rcon not connected',
    enqueued: true,
  },
  {
    title: 'not sent (no worker status)',
    arrangement: { kind: 'none' },
    reason: 'worker_not_connected',
    enqueued: false,
  },
  {
    title: 'indeterminate (worker answers rcon exec timeout)',
    arrangement: failed('rcon exec timeout'),
    reason: 'worker_rejected',
    detail: 'rcon exec timeout',
    enqueued: true,
  },
  {
    title: 'paused',
    arrangement: { kind: 'paused' },
    reason: 'rcon_paused',
    detail: PAUSED_UNTIL,
    enqueued: false,
  },
];

describeIfDbAndRedis('messaging RCON outcomes (characterization of 9016f2d22)', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
    const [target] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(188401),
        canonicalName: 'MessagingCharTarget',
        canonicalNameNormalized: 'messagingchartarget',
        eosId: TARGET_EOS_ID,
      })
      .returning({ id: players.id });
    if (!target) throw new Error('target seed failed');
    targetPlayerId = target.id;
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  beforeEach(async () => {
    serverId = uuidv7();
    await h.db
      .insert(servers)
      .values({ id: serverId, displayName: 'Messaging Char', slug: `messaging-char-${serverId}` });
  });

  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
    await h.redis.del(`rcon:status:${serverId}`, `rcon:roster:${serverId}`);
  });

  describe('POST /api/v1/servers/:serverId/broadcast', () => {
    async function broadcast() {
      return h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${serverId}/broadcast`,
        headers: { cookie: await loginAsOwner(h) },
        payload: { message: 'Server restarting soon' },
      });
    }

    it('replied (captured success wording): answers confirmed, records the chat row and audits the verdict', async () => {
      await arrange(ok(BROADCAST_REPLY));

      const res = await broadcast();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        ok: true,
        request_id: worker?.requests[0]?.request_id,
        response: BROADCAST_REPLY,
        outcome: 'confirmed',
      });
      expect((await chatRows()).map((row) => [row.scope, row.source, row.message])).toEqual([
        ['broadcast', 'panel', 'Server restarting soon'],
      ]);
      expect(await streamOf()).toEqual([
        {
          command: 'AdminBroadcast',
          args: ['Server restarting soon'],
          source: 'api:server.broadcast',
          hasDeadline: true,
        },
      ]);
      const audit = await assertAuditRow(h, {
        action: 'server.broadcast',
        resource: 'server',
        targetId: serverId,
        statusCode: 200,
      });
      expect(audit.afterSnapshot).toEqual({
        message: 'Server restarting soon',
        reply_verdict: 'accepted',
        outcome: 'confirmed',
      });
      expect(audit.context).toMatchObject({ rcon_request_ids: [worker?.requests[0]?.request_id] });
    });

    it('replied (any other text): answers unconfirmed and still records the chat row', async () => {
      await arrange(ok('Broadcast sent'));

      const res = await broadcast();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        ok: true,
        response: 'Broadcast sent',
        outcome: 'unconfirmed',
      });
      expect(await chatRows()).toHaveLength(1);
      const audit = await assertAuditRow(h, {
        action: 'server.broadcast',
        resource: 'server',
        targetId: serverId,
        statusCode: 200,
      });
      expect(audit.afterSnapshot).toMatchObject({
        reply_verdict: 'unknown',
        outcome: 'unconfirmed',
      });
    });

    it.each(FAILURES)('$title: answers 502 broadcast_failed and records nothing', async (c) => {
      await arrange(c.arrangement);

      const res = await broadcast();

      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({
        error: 'broadcast_failed',
        reason: c.reason,
        ...(c.detail === undefined ? {} : { detail: c.detail }),
      });
      expect(await chatRows()).toEqual([]);
      expect((await streamOf()).map((entry) => entry.source)).toEqual(
        c.enqueued ? ['api:server.broadcast'] : [],
      );
      await assertAuditRow(h, {
        action: 'server.broadcast',
        resource: 'server',
        targetId: serverId,
        statusCode: 502,
      });
    });

    it('indeterminate (worker takes the command and never answers): answers 502 with the reason timeout and no detail', async () => {
      await arrange({ kind: 'worker', reply: () => ({ kind: 'silence' }) });

      const res = await broadcast();

      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'broadcast_failed', reason: 'timeout' });
      expect(await chatRows()).toEqual([]);
      expect(worker?.requests).toHaveLength(1);
    }, 15_000);
  });

  describe('POST /api/v1/servers/:serverId/squads/:squadId/message', () => {
    const MEMBERS = [
      { eos_id: 'eos-a1', name: 'Alpha' },
      { eos_id: 'eos-a2', name: 'Bravo' },
    ];

    async function seedRoster(): Promise<void> {
      await h.redis.set(
        `rcon:roster:${serverId}`,
        JSON.stringify({
          server_id: serverId,
          polled_at: new Date().toISOString(),
          players: MEMBERS.map((member, index) => ({
            rcon_id: index,
            eos_id: member.eos_id,
            steam_id64: null,
            name: member.name,
            team_id: 1,
            squad_id: 2,
            is_leader: false,
            role: null,
            first_seen_at: '2026-07-09T09:55:00.000Z',
          })),
        }),
      );
    }

    async function messageSquad() {
      await seedRoster();
      return h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${serverId}/squads/2/message?team_id=1`,
        headers: { cookie: await loginAsOwner(h) },
        payload: { message: 'Hold the line' },
      });
    }

    it('replied: answers 200 with an unconfirmed outcome per recipient and audits the recipients', async () => {
      await arrange(ok('Warned'));

      const res = await messageSquad();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        ok: true,
        squad_id: 2,
        team_id: 1,
        recipients: MEMBERS.map((member) => ({
          target: member.eos_id,
          name: member.name,
          ok: true,
          outcome: 'unconfirmed',
        })),
      });
      expect(await streamOf()).toEqual(
        MEMBERS.map((member) => ({
          command: 'AdminWarn',
          args: [member.eos_id, 'Hold the line'],
          source: 'api:server.squad-message',
          hasDeadline: true,
        })),
      );
      const audit = await assertAuditRow(h, {
        action: 'server.squad_message',
        resource: 'server',
        targetId: serverId,
        statusCode: 200,
      });
      expect(audit.afterSnapshot).toMatchObject({
        squad_id: 2,
        team_id: 1,
        message: 'Hold the line',
      });
    });

    it('game-rejected for one recipient: still answers 200 and marks only that recipient rejected', async () => {
      await arrange({
        kind: 'worker',
        reply: (_command, target) =>
          target === 'eos-a1'
            ? { kind: 'ok', response: WARN_REJECTION }
            : { kind: 'ok', response: 'Warned' },
      });

      const res = await messageSquad();

      expect(res.statusCode).toBe(200);
      expect(res.json().recipients).toEqual([
        {
          target: 'eos-a1',
          name: 'Alpha',
          ok: false,
          reason: 'game_rejected',
          outcome: 'rejected',
        },
        { target: 'eos-a2', name: 'Bravo', ok: true, outcome: 'unconfirmed' },
      ]);
    });

    it.each(FAILURES)(
      '$title: answers 502 squad_message_failed with the reason per recipient and no detail',
      async (c) => {
        await arrange(c.arrangement);

        const res = await messageSquad();

        expect(res.statusCode).toBe(502);
        const expectedOutcome = c.reason === 'game_rejected' ? { outcome: 'rejected' } : {};
        expect(res.json()).toEqual({
          error: 'squad_message_failed',
          squad_id: 2,
          team_id: 1,
          recipients: MEMBERS.map((member) => ({
            target: member.eos_id,
            name: member.name,
            ok: false,
            reason: c.reason,
            ...expectedOutcome,
          })),
        });
        expect((await streamOf()).map((entry) => entry.source)).toEqual(
          c.enqueued ? MEMBERS.map(() => 'api:server.squad-message') : [],
        );
        await assertAuditRow(h, {
          action: 'server.squad_message',
          resource: 'server',
          targetId: serverId,
          statusCode: 502,
        });
      },
    );
  });

  describe('POST /api/v1/servers/:serverId/players/:playerId/message', () => {
    async function messagePlayer(logToCard = true) {
      return h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${serverId}/players/${targetPlayerId}/message`,
        headers: { cookie: await loginAsOwner(h) },
        payload: { message: 'Stop teamkilling', log_to_card: logToCard },
      });
    }

    it('replied: answers 200 unconfirmed, writes the card chat row and audits the verdict', async () => {
      await arrange(ok('Warned'));

      const res = await messagePlayer();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        ok: true,
        request_id: worker?.requests[0]?.request_id,
        response: 'Warned',
        outcome: 'unconfirmed',
      });
      expect((await chatRows()).map((row) => [row.scope, row.playerId, row.message])).toEqual([
        ['direct', targetPlayerId, 'Stop teamkilling'],
      ]);
      expect(await streamOf()).toEqual([
        {
          command: 'AdminWarn',
          args: [TARGET_EOS_ID, 'Stop teamkilling'],
          source: 'api:server.player-message',
          hasDeadline: true,
        },
      ]);
      const audit = await assertAuditRow(h, {
        action: 'server.player_message',
        resource: 'server',
        targetId: serverId,
        statusCode: 200,
      });
      expect(audit.afterSnapshot).toMatchObject({
        target: TARGET_EOS_ID,
        reply_verdict: 'unknown',
        outcome: 'unconfirmed',
      });
    });

    it.each(FAILURES)('$title: answers 502 message_failed and writes no chat row', async (c) => {
      await arrange(c.arrangement);

      const res = await messagePlayer();

      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({
        error: 'message_failed',
        reason: c.reason,
        ...(c.detail === undefined ? {} : { detail: c.detail }),
      });
      expect(await chatRows()).toEqual([]);
      expect((await streamOf()).map((entry) => entry.source)).toEqual(
        c.enqueued ? ['api:server.player-message'] : [],
      );
      await assertAuditRow(h, {
        action: 'server.player_message',
        resource: 'server',
        targetId: serverId,
        statusCode: 502,
      });
    });
  });
});
