import { moderationActions, players, servers } from '@squad/db/schema';
import { rconCommandStream } from '@squad/shared-types';
import { inArray } from 'drizzle-orm';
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
 * Characterization of origin/dev 9016f2d22 (T12.1, #182): what a kick answers and records for
 * every delivery result of its `AdminKick`, through the single-target route
 * (`POST /api/v1/players/:id/moderation-actions`) and the bulk route
 * (`POST /api/v1/moderation-actions/bulk`). Both go through `enforceModerationAction`. Expected
 * values are what the code did when this file was written; a surprising one is named in its title.
 *
 * A kick has no direct fallback: a worker that is not connected is a failure. The worker path is
 * driven through a fake worker on Redis (`startFakeRconWorker`), so the file does not depend on
 * the client, the codec or the outcome decoding it exercises. worker-rcon writes the journal rows
 * of that path from the `source` field of the command stream entry, which is asserted here; the
 * ledger row joins to them through `context.rcon_request_id`.
 *
 * The game-rejected and unrecognised-reply cells of the single route are already pinned against a
 * fake worker by `rcon-game-rejection.test.ts`; this file adds the cells that file does not reach.
 */

const OWNER_STEAM_ID = testSteamId(188500);
const PAUSED_UNTIL = new Date(Date.now() + 600_000).toISOString();
const KICK_REJECTION = 'ERROR: Unable to find player with name or id (eos-kick-char)';

let h: IntegrationHarness;
let serverId: string;
let worker: FakeRconWorker | undefined;
/** Players of the current case, in roster order; the first is the single-route target. */
let targets: Array<{ id: string; eosId: string }>;
/** Bumped per case so every case seeds its own players. */
let round = 0;

type Arrangement =
  | { kind: 'worker'; reply: (target: string | undefined) => FakeRconWorkerReply }
  | { kind: 'paused' }
  | { kind: 'none' };

async function arrange(arrangement: Arrangement): Promise<void> {
  if (arrangement.kind === 'worker') {
    const { reply } = arrangement;
    worker = await startFakeRconWorker(h.redis, serverId, (request) => reply(request.args[0]));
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

async function ledgerRows() {
  return h.db
    .select()
    .from(moderationActions)
    .where(
      inArray(
        moderationActions.playerId,
        targets.map((target) => target.id),
      ),
    );
}

/**
 * Failure results shared by both routes. `single` is what the single route answers (it keeps the
 * worker's detail text but drops the pause deadline), `bulk` is the per-target `detail` (the reason
 * only, never the text).
 */
const FAILURES: ReadonlyArray<{
  title: string;
  arrangement: Arrangement;
  single: { reason: string; detail?: string };
  bulkDetail: string;
  enqueued: boolean;
}> = [
  {
    title: 'not sent (worker answers rcon not connected)',
    arrangement: failed('rcon not connected'),
    single: { reason: 'worker_rejected', detail: 'rcon not connected' },
    bulkDetail: 'worker_rejected',
    enqueued: true,
  },
  {
    title: 'not sent (no worker status)',
    arrangement: { kind: 'none' },
    single: { reason: 'worker_not_connected' },
    bulkDetail: 'worker_not_connected',
    enqueued: false,
  },
  {
    title: 'indeterminate (worker answers rcon exec timeout)',
    arrangement: failed('rcon exec timeout'),
    single: { reason: 'worker_rejected', detail: 'rcon exec timeout' },
    bulkDetail: 'worker_rejected',
    enqueued: true,
  },
  {
    title: 'paused (the deadline is dropped, surprise)',
    arrangement: { kind: 'paused' },
    single: { reason: 'rcon_paused' },
    bulkDetail: 'rcon_paused',
    enqueued: false,
  },
];

describeIfDbAndRedis('kick RCON outcomes (characterization of 9016f2d22)', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  beforeEach(async () => {
    round += 1;
    serverId = uuidv7();
    await h.db
      .insert(servers)
      .values({ id: serverId, displayName: 'Kick Char', slug: `kick-char-${serverId}` });
    targets = [];
    for (let index = 0; index < 2; index++) {
      const eosId = `eos-kick-char-${round}-${index}`;
      const [row] = await h.db
        .insert(players)
        .values({
          steamId64: testSteamId(188600 + round * 10 + index),
          canonicalName: `KickChar${round}x${index}`,
          canonicalNameNormalized: `kickchar${round}x${index}`,
          eosId,
        })
        .returning({ id: players.id });
      if (!row) throw new Error('target seed failed');
      targets.push({ id: row.id, eosId });
    }
    await h.redis.set(
      `rcon:roster:${serverId}`,
      JSON.stringify({
        server_id: serverId,
        polled_at: new Date().toISOString(),
        players: targets.map((target, index) => ({
          rcon_id: index,
          eos_id: target.eosId,
          steam_id64: null,
          name: `KickChar${index}`,
          team_id: 1,
          squad_id: 1,
          is_leader: false,
          role: null,
          first_seen_at: '2026-07-09T09:55:00.000Z',
        })),
      }),
    );
  });

  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
    await h.redis.del(`rcon:status:${serverId}`, `rcon:roster:${serverId}`);
  });

  describe('POST /api/v1/players/:playerId/moderation-actions', () => {
    async function kick() {
      return h.app.inject({
        method: 'POST',
        url: `/api/v1/players/${targets[0]?.id}/moderation-actions`,
        headers: { cookie: await loginAsOwner(h) },
        payload: { server_id: serverId, action_type: 'kick', reason: 'kick characterization' },
      });
    }

    it('replied: answers 200, joins the ledger row to the worker request and enqueues with the journal source', async () => {
      await arrange(ok('Kicked player'));

      const res = await kick();

      expect(res.statusCode).toBe(200);
      const requestId = worker?.requests[0]?.request_id;
      const rows = await ledgerRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.context).toMatchObject({
        rcon_request_id: requestId,
        reply_verdict: 'unknown',
        reply_outcome: 'unconfirmed',
        rcon_reply: 'Kicked player',
        target: targets[0]?.eosId,
      });
      expect(await streamOf()).toEqual([
        {
          command: 'AdminKick',
          args: [targets[0]?.eosId, 'kick characterization'],
          source: 'api:moderation',
          hasDeadline: true,
        },
      ]);
    });

    it.each(FAILURES)('$title: answers 502 action_failed and records no ledger row', async (c) => {
      await arrange(c.arrangement);

      const res = await kick();

      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({
        error: 'action_failed',
        reason: c.single.reason,
        ...(c.single.detail === undefined ? {} : { detail: c.single.detail }),
      });
      expect(await ledgerRows()).toEqual([]);
      expect((await streamOf()).map((entry) => entry.source)).toEqual(
        c.enqueued ? ['api:moderation'] : [],
      );
    });

    it('indeterminate (worker takes the command and never answers): answers 502 with the reason timeout and records nothing', async () => {
      await arrange({ kind: 'worker', reply: () => ({ kind: 'silence' }) });

      const res = await kick();

      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'action_failed', reason: 'timeout' });
      expect(await ledgerRows()).toEqual([]);
      expect(worker?.requests).toHaveLength(1);
    }, 15_000);
  });

  describe('POST /api/v1/moderation-actions/bulk (kick)', () => {
    async function bulkKick() {
      return h.app.inject({
        method: 'POST',
        url: '/api/v1/moderation-actions/bulk',
        headers: { cookie: await loginAsOwner(h) },
        payload: {
          server_id: serverId,
          action_type: 'kick',
          player_ids: targets.map((target) => target.id),
          reason: 'bulk kick characterization',
          confirm_bulk: true,
        },
      });
    }

    interface BulkBody {
      requested: number;
      applied: number;
      failed: number;
      results: Array<Record<string, unknown>>;
    }

    it('replied: applies every target, writes a ledger row each and audits the unconfirmed verdict', async () => {
      await arrange(ok('Kicked player'));

      const res = await bulkKick();

      expect(res.statusCode).toBe(200);
      const body = res.json<BulkBody>();
      expect([body.requested, body.applied, body.failed]).toEqual([2, 2, 0]);
      expect(body.results).toEqual(
        targets.map((target) => ({
          player_id: target.id,
          status: 'applied',
          moderation_action_id: expect.any(String),
        })),
      );
      expect(await ledgerRows()).toHaveLength(2);
      expect((await streamOf()).map((entry) => [entry.command, entry.source])).toEqual([
        ['AdminKick', 'api:moderation'],
        ['AdminKick', 'api:moderation'],
      ]);
      for (const target of targets) {
        const audit = await assertAuditRow(h, {
          action: 'moderation.bulk_action',
          resource: 'player',
          targetId: target.id,
        });
        expect(audit.afterSnapshot).toMatchObject({
          status: 'applied',
          reply_verdict: 'unknown',
          reply_outcome: 'unconfirmed',
        });
      }
    });

    it('game-rejected for one target: fails only that target with the reason (not the text) and audits the rejection', async () => {
      await arrange({
        kind: 'worker',
        reply: (target) =>
          target === targets[0]?.eosId
            ? { kind: 'ok', response: KICK_REJECTION }
            : { kind: 'ok', response: 'Kicked player' },
      });

      const res = await bulkKick();

      expect(res.statusCode).toBe(200);
      const body = res.json<BulkBody>();
      expect([body.applied, body.failed]).toEqual([1, 1]);
      expect(body.results[0]).toEqual({
        player_id: targets[0]?.id,
        status: 'failed',
        error: 'rcon_failed',
        detail: 'game_rejected',
      });
      expect(body.results[1]).toMatchObject({ player_id: targets[1]?.id, status: 'applied' });
      expect((await ledgerRows()).map((row) => row.playerId)).toEqual([targets[1]?.id]);
      const audit = await assertAuditRow(h, {
        action: 'moderation.bulk_action',
        resource: 'player',
        targetId: targets[0]?.id ?? '',
      });
      expect(audit.afterSnapshot).toMatchObject({
        status: 'failed',
        reply_verdict: 'rejected',
        reply_outcome: 'rejected',
      });
    });

    it.each(FAILURES)(
      '$title: fails every target as rcon_failed with the reason and records no ledger row',
      async (c) => {
        await arrange(c.arrangement);

        const res = await bulkKick();

        expect(res.statusCode).toBe(200);
        const body = res.json<BulkBody>();
        expect([body.requested, body.applied, body.failed]).toEqual([2, 0, 2]);
        expect(body.results).toEqual(
          targets.map((target) => ({
            player_id: target.id,
            status: 'failed',
            error: 'rcon_failed',
            detail: c.bulkDetail,
          })),
        );
        expect(await ledgerRows()).toEqual([]);
        expect((await streamOf()).map((entry) => entry.source)).toEqual(
          c.enqueued ? targets.map(() => 'api:moderation') : [],
        );
        const audit = await assertAuditRow(h, {
          action: 'moderation.bulk_action',
          resource: 'player',
          targetId: targets[0]?.id ?? '',
        });
        expect(audit.afterSnapshot).toMatchObject({ status: 'failed' });
      },
    );
  });
});
