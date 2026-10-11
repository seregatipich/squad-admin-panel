import { auditLog, players, roles, servers } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from '../../src/lib/sessions.js';
import { waitForAuditRows } from '../helpers/audit-since.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness } from './harness.js';

const OWNER_STEAM_ID = testSteamId(143000);
const SUBSCRIBER_STEAM_ID = testSteamId(143001);

let h: IntegrationHarness;
let serverId: string;
let subscriberCookie: string;
let subscriberPlayerId: string;

// One app + database per file. Each test gets its own server, so subscriptions
// and audit rows (all keyed by server id) never leak between tests.
beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID }, seedOwnerGuard: true });
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: `SeedSubscriber-${roleId}`,
    color: 'blue',
    isSystemRole: false,
    panelAccess: true,
  });
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: SUBSCRIBER_STEAM_ID,
      canonicalName: 'Seed Subscriber',
      canonicalNameNormalized: 'seed subscriber',
      roleId,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('subscriber insert failed');
  subscriberPlayerId = player.id;
  const { token } = await createSession(h.db, h.redis, {
    playerId: player.id,
    ip: null,
    userAgent: 'seed-notification-test',
    ttlMs: 21_600_000,
  });
  subscriberCookie = `__Host-sid=${token}`;
});

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(async () => {
  serverId = uuidv7();
  await h.db.insert(servers).values({
    id: serverId,
    displayName: 'Seed Notification Server',
    slug: `seed-notification-${serverId}`,
  });
});

describe('SEED-4 seed-alert subscriptions', () => {
  it('requires authentication', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/seed-subscriptions' });
    expect(list.statusCode).toBe(401);

    const subscribe = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/seed-subscription`,
      payload: { channel: 'webpush', enabled: true },
    });
    expect(subscribe.statusCode).toBe(401);
  });

  it('subscribes idempotently, lists the subscription, unsubscribes, and audits the actor', async () => {
    const subscribe = () =>
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/seed-subscription`,
        headers: { cookie: subscriberCookie },
        payload: { channel: 'webpush', enabled: true },
      });
    expect((await subscribe()).statusCode).toBe(200);
    expect((await subscribe()).statusCode).toBe(200);

    const listed = await h.app.inject({
      method: 'GET',
      url: '/api/v1/seed-subscriptions',
      headers: { cookie: subscriberCookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(
      listed
        .json<{ subscriptions: Array<{ server_id: string }> }>()
        .subscriptions.filter((entry) => entry.server_id === serverId),
    ).toEqual([
      { server_id: serverId, server_name: 'Seed Notification Server', channel: 'webpush' },
    ]);

    const unsubscribe = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/seed-subscription`,
      headers: { cookie: subscriberCookie },
      payload: { channel: 'webpush', enabled: false },
    });
    expect(unsubscribe.statusCode).toBe(200);

    const relisted = await h.app.inject({
      method: 'GET',
      url: '/api/v1/seed-subscriptions',
      headers: { cookie: subscriberCookie },
    });
    expect(
      relisted
        .json<{ subscriptions: Array<{ server_id: string }> }>()
        .subscriptions.filter((entry) => entry.server_id === serverId),
    ).toEqual([]);

    const audit = await waitForAuditRows(
      h.db,
      and(eq(auditLog.actionType, 'seed.subscription.update'), eq(auditLog.targetId, serverId)),
      3,
    );
    expect(audit.every((entry) => entry.actorPlayerId === subscriberPlayerId)).toBe(true);
  });

  it('answers 404 for an unknown server', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${uuidv7()}/seed-subscription`,
      headers: { cookie: subscriberCookie },
      payload: { channel: 'email', enabled: true },
    });
    expect(res.statusCode).toBe(404);
  });
});
