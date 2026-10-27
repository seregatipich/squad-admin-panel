import { createDatabaseClient, expiryNotifications, players, roleExpirySettings } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { handleVipExpiryWarnConnect } from '../../src/log-ingest/vip-expiry/warn.js';
import { fakeRconRedis } from '../_shared/fake-rcon-redis.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = '00000000-0000-7000-8000-000000000171';
const ROLE_ID = '00000000-0000-7000-8000-000000000172';
const PLAYER_STEAM = '76561198100001701';
const PLAYER_EOS = 'abcdef0123456789abcdef0123456701';
const PLAYER_NAME = 'VipExpiryWarnTestPlayer';

function connectEvent(overrides: { eos_id?: string | null } = {}): EventEnvelope {
  return {
    event_id: '00000000-0000-7000-8000-000000000173',
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: null,
    correlation_id: null,
    payload: {
      steam_id64: PLAYER_STEAM,
      eos_id: overrides.eos_id !== undefined ? overrides.eos_id : null,
      name: PLAYER_NAME,
      ip: null,
    },
  };
}

async function seedPlayerWithPendingWarn(windowDays = 3): Promise<string> {
  const expiresAt = new Date(Date.now() + windowDays * 24 * 60 * 60 * 1000 - 60_000);
  const [player] = await db
    .insert(players)
    .values({
      steamId64: BigInt(PLAYER_STEAM),
      canonicalName: PLAYER_NAME,
      canonicalNameNormalized: PLAYER_NAME.toLowerCase(),
    })
    .returning({ id: players.id });
  if (!player) throw new Error('player insert failed');
  await db.insert(expiryNotifications).values({
    playerId: player.id,
    roleId: ROLE_ID,
    expiresAt,
    windowDays,
    recipient: 'player',
  });
  return player.id;
}

async function pendingRows(playerId: string) {
  return db
    .select({
      queuedAt: expiryNotifications.queuedAt,
      windowDays: expiryNotifications.windowDays,
    })
    .from(expiryNotifications)
    .where(eq(expiryNotifications.playerId, playerId));
}

afterEach(async () => {
  const rows = await db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, BigInt(PLAYER_STEAM)));
  const ids = rows.map((row) => row.id);
  if (ids.length > 0) {
    await db.delete(expiryNotifications).where(inArray(expiryNotifications.playerId, ids));
  }
  await db.delete(players).where(eq(players.steamId64, BigInt(PLAYER_STEAM)));
});

afterAll(async () => {
  await db.$client.end();
});

describeIfDb('handleVipExpiryWarnConnect', () => {
  it('enqueues AdminWarn once on connect and stamps queued_at', async () => {
    const playerId = await seedPlayerWithPendingWarn(3);
    const redis = fakeRconRedis();

    const result = await handleVipExpiryWarnConnect(db, redis, {
      serverId: SERVER_ID,
      event: connectEvent(),
    });

    expect(result).toMatchObject({ outcome: 'warned', windowDays: 3 });
    expect(redis.xadd).toHaveBeenCalledTimes(1);
    expect(redis.xadd).toHaveBeenCalledWith(
      `rcon:commands:${SERVER_ID}`,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.stringContaining('VIP истекает через 3 дн.'),
      'source',
      expect.any(String),
    );
    const rows = await pendingRows(playerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.queuedAt).not.toBeNull();
  });

  it('second connect does not re-warn', async () => {
    await seedPlayerWithPendingWarn(3);
    const redis = fakeRconRedis();

    await handleVipExpiryWarnConnect(db, redis, { serverId: SERVER_ID, event: connectEvent() });
    const second = await handleVipExpiryWarnConnect(db, redis, {
      serverId: SERVER_ID,
      event: connectEvent(),
    });

    expect(second).toEqual({ outcome: 'no_pending' });
    expect(redis.xadd).toHaveBeenCalledTimes(1);
  });

  // Regression: the pending rows were read, the warning sent and the rows
  // stamped afterwards, so connects racing for the same rows warned twice.
  it('warns once when two connects of the player race for the same pending rows', async () => {
    const playerId = await seedPlayerWithPendingWarn(3);
    const redis = fakeRconRedis();

    const results = await Promise.all([
      handleVipExpiryWarnConnect(db, redis, { serverId: SERVER_ID, event: connectEvent() }),
      handleVipExpiryWarnConnect(db, redis, { serverId: SERVER_ID, event: connectEvent() }),
    ]);

    expect(results.map((result) => result.outcome).sort()).toEqual(['no_pending', 'warned']);
    expect(redis.xadd).toHaveBeenCalledTimes(1);
    expect((await pendingRows(playerId))[0]?.queuedAt).not.toBeNull();
  });

  it('leaves the rows pending when the warning could not be queued', async () => {
    const playerId = await seedPlayerWithPendingWarn(3);
    const redis = fakeRconRedis();
    redis.xadd.mockRejectedValue(new Error('redis down'));

    await expect(
      handleVipExpiryWarnConnect(db, redis, {
        serverId: SERVER_ID,
        event: connectEvent(),
      }),
    ).rejects.toThrow('not delivered to the game: enqueue_failed');

    expect((await pendingRows(playerId))[0]?.queuedAt).toBeNull();
  });

  // #192: the warn used to be stamped as sent as soon as the XADD succeeded.
  it.each([
    ['worker-rcon drops the warn as stale', { ok: false, error: 'stale' }, 'not_sent', 2],
    [
      'the game rejects the warn',
      { ok: true, response: 'ERROR: Unable to find player with name or id (x)' },
      'rejected',
      1,
    ],
  ] as const)('leaves the rows pending when %s', async (_name, result, label, sends) => {
    const playerId = await seedPlayerWithPendingWarn(3);
    const redis = fakeRconRedis(() => result);

    await expect(
      handleVipExpiryWarnConnect(db, redis, { serverId: SERVER_ID, event: connectEvent() }),
    ).rejects.toThrow(`not delivered to the game: ${label}`);

    expect(redis.xadd).toHaveBeenCalledTimes(sends);
    expect((await pendingRows(playerId))[0]?.queuedAt).toBeNull();
  });

  it.each([
    ['the game answers without a known rejection', { ok: true, response: 'Warned' }],
    ['the warn times out on the socket', { ok: false, error: 'rcon exec timeout' }],
    ['the warn is not answered in time', null],
  ] as const)(
    'keeps the rows stamped as sent when %s: the warn may have reached the player',
    async (_name, result) => {
      const playerId = await seedPlayerWithPendingWarn(3);
      const redis = fakeRconRedis(() => result);

      await expect(
        handleVipExpiryWarnConnect(db, redis, { serverId: SERVER_ID, event: connectEvent() }),
      ).resolves.toMatchObject({ outcome: 'warned' });

      expect(redis.xadd).toHaveBeenCalledTimes(1);
      expect((await pendingRows(playerId))[0]?.queuedAt).not.toBeNull();
    },
    15_000,
  );

  it('targets eos_id when present, steam_id64 otherwise', async () => {
    await seedPlayerWithPendingWarn(1);
    const redis = fakeRconRedis();
    await handleVipExpiryWarnConnect(db, redis, {
      serverId: SERVER_ID,
      event: connectEvent({ eos_id: PLAYER_EOS }),
    });
    expect(redis.xadd).toHaveBeenCalledWith(
      `rcon:commands:${SERVER_ID}`,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.stringContaining(PLAYER_EOS),
      'source',
      expect.any(String),
    );

    // Reset the queue and warn again without an EOS id: falls back to SteamID64.
    await db
      .update(expiryNotifications)
      .set({ queuedAt: null })
      .where(eq(expiryNotifications.roleId, ROLE_ID));
    const redis2 = fakeRconRedis();
    await handleVipExpiryWarnConnect(db, redis2, { serverId: SERVER_ID, event: connectEvent() });
    expect(redis2.xadd).toHaveBeenCalledWith(
      `rcon:commands:${SERVER_ID}`,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.stringContaining(PLAYER_STEAM),
      'source',
      expect.any(String),
    );
  });

  it('respects role_expiry_settings.warn_in_game=false (#252)', async () => {
    const playerId = await seedPlayerWithPendingWarn(3);
    const redis = fakeRconRedis();
    await db
      .insert(roleExpirySettings)
      .values({ id: 1, warnInGame: false })
      .onConflictDoUpdate({ target: roleExpirySettings.id, set: { warnInGame: false } });
    try {
      const result = await handleVipExpiryWarnConnect(db, redis, {
        serverId: SERVER_ID,
        event: connectEvent(),
      });

      expect(result).toMatchObject({ outcome: 'warn_disabled' });
      expect(redis.xadd).not.toHaveBeenCalled();
      // The row is still stamped so the warn does not stay pending forever.
      const rows = await pendingRows(playerId);
      expect(rows[0]?.queuedAt).not.toBeNull();
    } finally {
      await db
        .update(roleExpirySettings)
        .set({ warnInGame: true })
        .where(eq(roleExpirySettings.id, 1));
    }
  });
});
