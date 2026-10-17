import {
  clans,
  createDatabaseClient,
  moderationActions,
  playerSessions,
  players,
  servers,
} from '@squad/db';
import { and, eq, inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { createClanGuardDeps } from '../../src/clan-guard/deps.js';
import { runClanGuardTick } from '../../src/clan-guard/tick.js';
import { fakeRconRedis } from '../_shared/fake-rcon-redis.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = uuidv7();
const CLAN_ID = uuidv7();
const CLAN_TAG = 'Q19';
const CONNECTED_AT = new Date();

const INNOCENT = {
  id: uuidv7(),
  steamId64: 76561198910001901n,
  name: 'Q19rush',
  eosId: '19191919191919191919191919191901',
};
const IMPOSTOR = {
  id: uuidv7(),
  steamId64: 76561198910001902n,
  name: 'Q19 Самозванец',
  eosId: '19191919191919191919191919191902',
};
const TEST_PLAYERS = [INNOCENT, IMPOSTOR];

function redisOf(fake: ReturnType<typeof fakeRconRedis>): Pick<Redis, 'xadd' | 'get'> {
  return fake as unknown as Pick<Redis, 'xadd' | 'get'>;
}

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Сервер проверки недоставленного предупреждения',
    slug: `clan-guard-dropped-${SERVER_ID.slice(0, 8)}`,
  });
  await db.insert(clans).values({
    id: CLAN_ID,
    name: 'Недоставленное предупреждение',
    tags: [CLAN_TAG],
    isTagProtected: true,
  });
  await db.insert(players).values(
    TEST_PLAYERS.map((player) => ({
      id: player.id,
      steamId64: player.steamId64,
      canonicalName: player.name,
      canonicalNameNormalized: player.name.toLowerCase(),
      eosId: player.eosId,
    })),
  );
  await db.insert(playerSessions).values(
    TEST_PLAYERS.map((player) => ({
      playerId: player.id,
      serverId: SERVER_ID,
      connectedAt: CONNECTED_AT,
      mode: 'online' as const,
    })),
  );
});

afterAll(async () => {
  await db.delete(moderationActions).where(eq(moderationActions.serverId, SERVER_ID));
  await db.delete(playerSessions).where(eq(playerSessions.serverId, SERVER_ID));
  await db.delete(clans).where(eq(clans.id, CLAN_ID));
  await db.delete(players).where(
    inArray(
      players.steamId64,
      TEST_PLAYERS.map((player) => player.steamId64),
    ),
  );
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

async function clanGuardActionsFor(playerId: string) {
  return db
    .select({ context: moderationActions.context })
    .from(moderationActions)
    .where(
      and(
        eq(moderationActions.playerId, playerId),
        eq(moderationActions.actionType, 'clan_tag_protection'),
      ),
    );
}

/**
 * #192: the clan-guard warn marker (the ledger row that starts the grace period) used to be written
 * before the command was sent and regardless of its fate, so a warn dropped by worker-rcon as stale
 * or while disconnected still led to a kick after the grace period for a player nobody had told.
 */
describeIfDb('clan-guard undelivered warn integration (#192)', () => {
  it('leaves no warn marker when worker-rcon drops the warn, then warns once the worker answers', async () => {
    const dropped = fakeRconRedis(() => ({ ok: false, error: 'rcon not connected' }));
    const tickAt = (redis: Pick<Redis, 'xadd' | 'get'>, now: Date) =>
      runClanGuardTick({
        ...createClanGuardDeps(db, redis),
        now,
        diag: { emit: vi.fn().mockResolvedValue(undefined) },
      });

    const first = await tickAt(redisOf(dropped), CONNECTED_AT);
    expect(first.errors).toBe(0);

    // The drop was retried once under a derived id, and no marker was written for either.
    const warnsForImpostor = dropped.requests.filter(
      (request) => request.args[0] === IMPOSTOR.eosId,
    );
    expect(warnsForImpostor.map((request) => request.request_id)).toHaveLength(2);
    expect(await clanGuardActionsFor(IMPOSTOR.id)).toHaveLength(0);

    // Long after the grace period: still nothing to kick, because no warn was ever delivered.
    const later = new Date(CONNECTED_AT.getTime() + 3_600_000);
    await tickAt(redisOf(dropped), later);
    expect(
      dropped.requests.filter(
        (request) => request.command === 'AdminKick' && request.args[0] === IMPOSTOR.eosId,
      ),
    ).toEqual([]);
    expect(await clanGuardActionsFor(IMPOSTOR.id)).toHaveLength(0);

    const answering = fakeRconRedis();
    await tickAt(redisOf(answering), later);
    const impostorActions = await clanGuardActionsFor(IMPOSTOR.id);
    expect(impostorActions).toHaveLength(1);
    expect(impostorActions[0]?.context).toMatchObject({ phase: 'warn' });
  });
});
