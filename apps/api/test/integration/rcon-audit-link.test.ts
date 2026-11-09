import { auditLog, players, servers } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { waitForAuditRows } from '../helpers/audit-since.js';
import { type FakeRconWorker, startFakeRconWorker } from '../helpers/fake-rcon-worker.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * #185: the audit row of an operator action and the RCON command journal share a key. The route
 * hands its RCON request id to the audit row (`context.rcon_request_ids`) and writes the route's
 * name into the stream entry (`source`), so "which command did this audited click send" is a join
 * on `rcon_command_journal.request_id`.
 */

let h: IntegrationHarness;
let serverId: string;
let worker: FakeRconWorker | null = null;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: testSteamId(189400) },
    seedOwnerGuard: true,
  });
});

beforeEach(async () => {
  serverId = uuidv7();
  await h.db
    .insert(servers)
    .values({ id: serverId, displayName: 'Audit Link Test', slug: `audit-link-${serverId}` });
});

afterEach(async () => {
  await worker?.stop();
  worker = null;
  await h.redis.del(`rcon:status:${serverId}`);
});

afterAll(async () => {
  await h?.cleanup();
});

describeIfDb('audit rows carry the RCON request id (#185)', () => {
  it('stores the request id of a broadcast in the audit context and names the route as the source', async () => {
    worker = await startFakeRconWorker(h.redis, serverId, () => ({
      kind: 'ok',
      response: 'Message broadcasted',
    }));

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/broadcast`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { message: 'hello everyone' },
    });

    expect(res.statusCode).toBe(200);
    const [request] = worker.requests;
    expect(request).toBeDefined();
    const [audit] = await waitForAuditRows(
      h.db,
      and(eq(auditLog.actionType, 'server.broadcast'), eq(auditLog.targetId, serverId)),
    );
    expect(audit?.context).toMatchObject({ rcon_request_ids: [request?.request_id] });
    const entries = await h.redis.xrange(`rcon:commands:${serverId}`, '-', '+');
    const fields = entries[0]?.[1] ?? [];
    expect(fields[fields.indexOf('source') + 1]).toBe('api:server.broadcast');
  });

  it('links a command that failed too: the row says which request to look for', async () => {
    worker = await startFakeRconWorker(h.redis, serverId, () => ({
      kind: 'error',
      error: 'rcon socket closed',
    }));

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/broadcast`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { message: 'hello again' },
    });

    expect(res.statusCode).toBe(502);
    const [audit] = await waitForAuditRows(
      h.db,
      and(
        eq(auditLog.actionType, 'server.broadcast'),
        eq(auditLog.targetId, serverId),
        eq(auditLog.statusCode, 502),
      ),
    );
    expect(audit?.context).toMatchObject({
      rcon_request_ids: [worker.requests[0]?.request_id],
    });
  });

  it('stores the request id of a moderation action in the audit context (#185)', async () => {
    worker = await startFakeRconWorker(h.redis, serverId, () => ({
      kind: 'ok',
      response: 'Kicked',
    }));
    const [target] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(189401),
        canonicalName: 'AuditLinkTarget',
        canonicalNameNormalized: 'auditlinktarget',
        eosId: 'eos-audit-link-target',
      })
      .returning({ id: players.id });
    if (!target) throw new Error('target seed failed');

    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${target.id}/moderation-actions`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { server_id: serverId, action_type: 'kick', reason: 'audit link' },
    });

    expect(res.statusCode).toBe(200);
    const [audit] = await waitForAuditRows(
      h.db,
      and(eq(auditLog.actionType, 'moderation.action'), eq(auditLog.targetId, target.id)),
    );
    expect(audit?.context).toMatchObject({ rcon_request_ids: [worker.requests[0]?.request_id] });
  });

  it('stores the request ids of a bulk action in the summary audit row (#185)', async () => {
    worker = await startFakeRconWorker(h.redis, serverId, () => ({
      kind: 'ok',
      response: 'Banned',
    }));
    const [target] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(189402),
        canonicalName: 'AuditLinkBulkTarget',
        canonicalNameNormalized: 'auditlinkbulktarget',
        eosId: 'eos-audit-link-bulk-target',
      })
      .returning({ id: players.id });
    if (!target) throw new Error('target seed failed');

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/moderation-actions/bulk',
      headers: { cookie: await loginAsOwner(h) },
      payload: {
        server_id: serverId,
        action_type: 'ban',
        player_ids: [target.id],
        reason: 'audit link',
        ban_length: '1d',
        confirm_bulk: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const [audit] = await waitForAuditRows(
      h.db,
      and(eq(auditLog.actionType, 'moderation.bulk_action'), eq(auditLog.targetId, serverId)),
    );
    expect(audit?.context).toMatchObject({ rcon_request_ids: [worker.requests[0]?.request_id] });
  });

  it('adds nothing when no command was enqueued', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/broadcast`,
      headers: { cookie: await loginAsOwner(h) },
      payload: { message: 'nobody listens' },
    });

    expect(res.statusCode).toBe(502);
    const [audit] = await waitForAuditRows(
      h.db,
      and(eq(auditLog.actionType, 'server.broadcast'), eq(auditLog.targetId, serverId)),
    );
    expect(audit?.context).not.toHaveProperty('rcon_request_ids');
  });
});
