import {
  alertEvents,
  alertRules,
  createDatabaseClient,
  events,
  moderationActions,
  playerLinks,
  players,
  processedEvents,
  servers,
} from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { eq, inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { handleAltBanConnect } from '../../src/log-ingest/alt-ban/store.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = '00000000-0000-7000-8000-000000000125';
const RULE_ID = '00000000-0000-7000-8000-000000001125';
const SECOND_RULE_ID = '00000000-0000-7000-8000-000000002125';
const BANNED_STEAM = 76561198125000001n;
const CONNECTING_STEAM = 76561198125000002n;

let bannedPlayerId: string;
let connectingPlayerId: string;

function makeRedis() {
  const redis = {
    exists: vi.fn(async () => 0),
    publish: vi.fn(async (_channel: string, _frame: string) => 1),
    set: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 1),
    xadd: vi.fn(async (..._args: string[]) => 'stream-id'),
  };
  return redis as unknown as Redis & typeof redis;
}

function connectEvent(): EventEnvelope {
  return {
    event_id: uuidv7(),
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: null,
    correlation_id: null,
    payload: {
      steam_id64: CONNECTING_STEAM.toString(),
      eos_id: null,
      name: 'ALT-7 connecting alt',
      ip: null,
    },
  };
}

async function seedRule(enabled = true): Promise<void> {
  await db.insert(alertRules).values({
    id: RULE_ID,
    name: 'ALT-7 ban evasion',
    type: 'custom',
    config: { eventKind: 'alt.ban_evasion_suspected', severity: 'critical' },
    channels: ['webpush'],
    enabled,
  });
}

async function seedLink(status: 'confirmed' | 'rejected'): Promise<void> {
  const [playerAId, playerBId] = [bannedPlayerId, connectingPlayerId].sort() as [string, string];
  await db.insert(playerLinks).values({
    playerAId,
    playerBId,
    linkType: 'alt',
    status,
  });
}

async function seedBan(
  revertedAt: Date | null = null,
  expiresAt: Date | null = null,
  context: Record<string, unknown> = {
    // Same shape apps/api/src/lib/moderation-enforce.ts writes for a temp ban.
    expires_at: expiresAt ? expiresAt.toISOString() : null,
  },
  createdAt?: Date,
): Promise<void> {
  await db.insert(moderationActions).values({
    playerId: bannedPlayerId,
    actionType: 'ban',
    authorSystemLabel: 'alt-ban-test',
    reason: 'ALT-7 active ban',
    revertedAt,
    context,
    ...(createdAt ? { createdAt } : {}),
  });
}

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'ALT-7 connect test server',
    slug: 'alt-7-connect-test',
  });
});

beforeEach(async () => {
  const inserted = await db
    .insert(players)
    .values([
      {
        id: uuidv7(),
        steamId64: BANNED_STEAM,
        canonicalName: 'ALT-7 banned player',
        canonicalNameNormalized: 'alt-7 banned player',
      },
      {
        id: uuidv7(),
        steamId64: CONNECTING_STEAM,
        canonicalName: 'ALT-7 connecting alt',
        canonicalNameNormalized: 'alt-7 connecting alt',
      },
    ])
    .returning({ id: players.id, steamId64: players.steamId64 });
  const banned = inserted.find((player) => player.steamId64 === BANNED_STEAM);
  const connecting = inserted.find((player) => player.steamId64 === CONNECTING_STEAM);
  if (!banned || !connecting) throw new Error('failed to seed ALT-7 players');
  bannedPlayerId = banned.id;
  connectingPlayerId = connecting.id;
});

afterEach(async () => {
  const signalEvents = await db
    .select({ eventId: events.eventId })
    .from(events)
    .where(eq(events.serverId, SERVER_ID));
  if (signalEvents.length > 0) {
    const eventIds = signalEvents.map((event) => event.eventId);
    await db.delete(processedEvents).where(inArray(processedEvents.eventId, eventIds));
  }
  await db.delete(events).where(eq(events.serverId, SERVER_ID));
  await db.delete(alertRules).where(inArray(alertRules.id, [RULE_ID, SECOND_RULE_ID]));
  await db.delete(players).where(inArray(players.steamId64, [BANNED_STEAM, CONNECTING_STEAM]));
});

afterAll(async () => {
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

describeIfDb('handleAltBanConnect', () => {
  it('raises a domain event and gated alert when a confirmed alt of an actively banned player connects', async () => {
    await seedRule();
    await seedLink('confirmed');
    await seedBan();
    const redis = makeRedis();

    const result = await handleAltBanConnect(db, redis, connectEvent());

    expect(result).toMatchObject({
      outcome: 'detected',
      connectingPlayerId,
      bannedPlayerIds: [bannedPlayerId],
      alertsRaised: 1,
    });
    const signalEvents = await db.select().from(events).where(eq(events.serverId, SERVER_ID));
    expect(signalEvents).toHaveLength(1);
    expect(signalEvents[0]).toMatchObject({ kind: 'alt.ban_evasion_suspected' });
    expect(signalEvents[0]?.payload).toMatchObject({
      target_player_id: connectingPlayerId,
      confirmed_alt_ids: [bannedPlayerId],
      candidate_ids: [],
      trigger: 'player_connected',
      server_id: SERVER_ID,
    });
    const alerts = await db.select().from(alertEvents).where(eq(alertEvents.ruleId, RULE_ID));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: 'critical' });
    expect(alerts[0]?.payload).toMatchObject({
      target_player_id: connectingPlayerId,
      confirmed_alt_ids: [bannedPlayerId],
      trigger: 'player_connected',
    });
    expect(redis.publish).toHaveBeenCalledWith(
      'live-bus',
      expect.stringContaining('alert.triggered'),
    );
  });

  it('signals a reconnecting alt once per cooldown window (#910)', async () => {
    await seedRule();
    await seedLink('confirmed');
    await seedBan();
    const redis = makeRedis();
    redis.set.mockResolvedValueOnce('OK').mockResolvedValue(null as never);

    const first = await handleAltBanConnect(db, redis, connectEvent());
    const second = await handleAltBanConnect(db, redis, connectEvent());

    expect(first.outcome).toBe('detected');
    expect(second).toEqual({ outcome: 'cooldown', connectingPlayerId });
    expect(redis.set).toHaveBeenCalledWith(
      `altban:cooldown:${connectingPlayerId}`,
      '1',
      'EX',
      expect.any(Number),
      'NX',
    );
    const signals = redis.publish.mock.calls.filter(([, frame]) =>
      String(frame).includes('alert.triggered'),
    );
    expect(signals).toHaveLength(1);
  });

  it('publishes one classifiable frame per stored alert, without player ids', async () => {
    await seedRule();
    await db.insert(alertRules).values({
      id: SECOND_RULE_ID,
      name: 'ALT-7 ban evasion (second)',
      type: 'custom',
      config: { eventKind: 'alt.ban_evasion_suspected' },
      channels: ['webpush'],
      enabled: true,
    });
    await seedLink('confirmed');
    await seedBan();
    const redis = makeRedis();

    const result = await handleAltBanConnect(db, redis, connectEvent());

    expect(result).toMatchObject({ outcome: 'detected', alertsRaised: 2 });
    const alerts = await db
      .select({ id: alertEvents.id, ruleId: alertEvents.ruleId, severity: alertEvents.severity })
      .from(alertEvents)
      .where(inArray(alertEvents.ruleId, [RULE_ID, SECOND_RULE_ID]));
    expect(alerts).toHaveLength(2);
    const frames = redis.publish.mock.calls
      .filter((call) => call[0] === 'live-bus')
      .map((call) => JSON.parse(String(call[1])) as { type: string; data: Record<string, unknown> })
      .filter((frame) => frame.type === 'alert.triggered');
    expect(
      frames
        .map((frame) => frame.data)
        .sort((a, b) => String(a.rule_id).localeCompare(String(b.rule_id))),
    ).toEqual(
      [...alerts]
        .sort((a, b) => a.ruleId.localeCompare(b.ruleId))
        .map((alert) => ({
          event_kind: 'alt.ban_evasion_suspected',
          alert_event_id: alert.id,
          rule_id: alert.ruleId,
          severity: alert.severity,
          trigger: 'player_connected',
          server_id: SERVER_ID,
        })),
    );
    expect(alerts.find((alert) => alert.ruleId === SECOND_RULE_ID)?.severity).toBe('warning');
  });

  it('stores every matching alert even when the live publish fails', async () => {
    await seedRule();
    await db.insert(alertRules).values({
      id: SECOND_RULE_ID,
      name: 'ALT-7 ban evasion (second)',
      type: 'custom',
      config: { eventKind: 'alt.ban_evasion_suspected' },
      channels: ['webpush'],
      enabled: true,
    });
    await seedLink('confirmed');
    await seedBan();
    const redis = makeRedis();
    redis.publish.mockRejectedValue(new Error('redis down'));

    await handleAltBanConnect(db, redis, connectEvent()).catch(() => undefined);

    const alerts = await db
      .select({ id: alertEvents.id })
      .from(alertEvents)
      .where(inArray(alertEvents.ruleId, [RULE_ID, SECOND_RULE_ID]));
    expect(alerts).toHaveLength(2);
  });

  it('does not raise the signal when the linked account has no active ban', async () => {
    await seedRule();
    await seedLink('confirmed');
    await seedBan(new Date());

    const result = await handleAltBanConnect(db, makeRedis(), connectEvent());

    expect(result).toMatchObject({ outcome: 'no_active_ban', connectingPlayerId });
    expect(await db.select().from(events).where(eq(events.serverId, SERVER_ID))).toHaveLength(0);
    expect(await db.select().from(alertEvents).where(eq(alertEvents.ruleId, RULE_ID))).toHaveLength(
      0,
    );
  });

  it('does not raise the signal for a link that is not confirmed', async () => {
    await seedRule();
    await seedLink('rejected');
    await seedBan();

    const result = await handleAltBanConnect(db, makeRedis(), connectEvent());

    expect(result).toMatchObject({ outcome: 'no_confirmed_alt', connectingPlayerId });
    expect(await db.select().from(events).where(eq(events.serverId, SERVER_ID))).toHaveLength(0);
    expect(await db.select().from(alertEvents).where(eq(alertEvents.ruleId, RULE_ID))).toHaveLength(
      0,
    );
  });

  it('persists the signal but honors a disabled AUTO-3 alert rule', async () => {
    await seedRule(false);
    await seedLink('confirmed');
    await seedBan();

    const result = await handleAltBanConnect(db, makeRedis(), connectEvent());

    expect(result).toMatchObject({ outcome: 'detected', alertsRaised: 0 });
    expect(await db.select().from(events).where(eq(events.serverId, SERVER_ID))).toHaveLength(1);
    expect(await db.select().from(alertEvents).where(eq(alertEvents.ruleId, RULE_ID))).toHaveLength(
      0,
    );
  });

  it.each([
    ['a missing steam_id64', { eos_id: null, name: 'Alt', ip: null }],
    [
      'a non-string steam_id64',
      { steam_id64: 76561198000000000, eos_id: null, name: 'Alt', ip: null },
    ],
    ['a payload that is not an object', 'connected'],
  ])('ignores a player.connected event with %s', async (_name, payload) => {
    await seedRule();
    await seedLink('confirmed');
    await seedBan();

    const result = await handleAltBanConnect(db, makeRedis(), { ...connectEvent(), payload });

    expect(result).toEqual({ outcome: 'ignored' });
    expect(await db.select().from(events).where(eq(events.serverId, SERVER_ID))).toHaveLength(0);
  });

  it('ignores a temporary ban that has already expired (#901)', async () => {
    await seedRule();
    await seedLink('confirmed');
    await seedBan(null, new Date(Date.now() - 24 * 3600 * 1000));

    const result = await handleAltBanConnect(db, makeRedis(), connectEvent());

    expect(result).toMatchObject({ outcome: 'no_active_ban', connectingPlayerId });
    expect(await db.select().from(events).where(eq(events.serverId, SERVER_ID))).toHaveLength(0);
  });

  it('ignores an expired temporary ban that recorded only ban_length (#196, one isBanInForce rule)', async () => {
    await seedRule();
    await seedLink('confirmed');
    await seedBan(null, null, { ban_length: '1d' }, new Date(Date.now() - 3 * 24 * 3600 * 1000));

    const result = await handleAltBanConnect(db, makeRedis(), connectEvent());

    expect(result).toMatchObject({ outcome: 'no_active_ban', connectingPlayerId });
  });

  it('still raises the signal for a temporary ban that has not expired yet (#901)', async () => {
    await seedRule();
    await seedLink('confirmed');
    await seedBan(null, new Date(Date.now() + 24 * 3600 * 1000));

    const result = await handleAltBanConnect(db, makeRedis(), connectEvent());

    expect(result).toMatchObject({ outcome: 'detected', bannedPlayerIds: [bannedPlayerId] });
  });
});
