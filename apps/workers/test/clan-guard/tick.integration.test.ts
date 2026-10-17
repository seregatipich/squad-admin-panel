import {
  auditLog,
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
const PLAYER_ID = uuidv7();
const PLAYER_STEAM_ID = 76561198910000091n;
const PLAYER_EOS_ID = '91919191919191919191919191919191';
const CONNECTED_AT = new Date();
const MESSAGE = 'Тег [91] защищён кланом Защитники. Смените ник.';

function makeRedis(): Pick<Redis, 'xadd' | 'get'> {
  return fakeRconRedis() as unknown as Pick<Redis, 'xadd' | 'get'>;
}

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Сервер проверки защиты тега',
    slug: `clan-guard-audit-${SERVER_ID.slice(0, 8)}`,
  });
  await db.insert(clans).values({
    id: CLAN_ID,
    name: 'Защитники',
    tags: ['[91]'],
    isTagProtected: true,
  });
  await db.insert(players).values({
    id: PLAYER_ID,
    steamId64: PLAYER_STEAM_ID,
    canonicalName: '[91] Самозванец',
    canonicalNameNormalized: '[91] самозванец',
    eosId: PLAYER_EOS_ID,
  });
  await db.insert(playerSessions).values({
    playerId: PLAYER_ID,
    serverId: SERVER_ID,
    connectedAt: CONNECTED_AT,
    mode: 'online',
  });
});

afterAll(async () => {
  await db.delete(moderationActions).where(eq(moderationActions.serverId, SERVER_ID));
  await db.delete(playerSessions).where(eq(playerSessions.serverId, SERVER_ID));
  await db.delete(clans).where(eq(clans.id, CLAN_ID));
  await db.delete(players).where(eq(players.steamId64, PLAYER_STEAM_ID));
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

/**
 * `runClanGuardTick` returns counters for *every* server it swept, not just the one
 * this test created. Asserting `warned: 1` / `kicked: 1` therefore compared a global
 * number against a local expectation and failed whenever any other row in the shared
 * database happened to be actionable — which the pre-push checklist reliably produces
 * by running many packages against one DATABASE_URL.
 *
 * Assert the fields this test genuinely owns (`skipped`, `errors`) exactly, and prove
 * the warn/kick by the rows written for this test's own player — which the assertions
 * immediately below already do, and which is the stronger claim anyway.
 */
describeIfDb('clan-guard audit integration', () => {
  it('writes one audit row for the warn and another for the subsequent kick', async () => {
    const redis = makeRedis();
    const deps = createClanGuardDeps(db, redis);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    const kickedBefore = 0;
    const warnResult = await runClanGuardTick({ ...deps, now: CONNECTED_AT, diag });
    expect(warnResult.skipped).toBe(false);
    expect(warnResult.errors).toBe(0);
    expect(warnResult.warned).toBeGreaterThanOrEqual(1);
    expect(warnResult.kicked).toBe(kickedBefore);

    const warnActions = await db
      .select()
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.playerId, PLAYER_ID),
          eq(moderationActions.actionType, 'clan_tag_protection'),
        ),
      );
    expect(warnActions).toHaveLength(1);
    expect(warnActions[0]).toMatchObject({
      serverId: SERVER_ID,
      authorSystemLabel: 'clan-guard',
      reason: MESSAGE,
      context: {
        phase: 'warn',
        clan_id: CLAN_ID,
        tag: '[91]',
        matched_name: '[91] Самозванец',
      },
    });

    const warnAuditRows = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.targetType, 'player'),
          eq(auditLog.targetId, PLAYER_ID),
          eq(auditLog.actionType, 'clan.tag_protection.warn'),
        ),
      );
    expect(warnAuditRows).toHaveLength(1);
    expect(warnAuditRows[0]).toMatchObject({
      actorKind: 'system',
      actorPlayerId: null,
      actorTokenId: null,
      actorSystemLabel: 'clan-guard',
      actionType: 'clan.tag_protection.warn',
      targetType: 'player',
      targetId: PLAYER_ID,
      context: { server_id: SERVER_ID, clan_id: CLAN_ID, message: MESSAGE },
    });

    const kickResult = await runClanGuardTick({
      ...deps,
      now: new Date(CONNECTED_AT.getTime() + 301_000),
      diag,
    });
    expect(kickResult.skipped).toBe(false);
    expect(kickResult.errors).toBe(0);
    expect(kickResult.kicked).toBeGreaterThanOrEqual(1);

    const actions = await db
      .select({ context: moderationActions.context })
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.playerId, PLAYER_ID),
          eq(moderationActions.actionType, 'clan_tag_protection'),
        ),
      );
    expect(actions).toHaveLength(2);
    expect(actions.map((row) => row.context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: 'warn' }),
        expect.objectContaining({ phase: 'kick' }),
      ]),
    );

    const auditRows = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.targetType, 'player'),
          eq(auditLog.targetId, PLAYER_ID),
          inArray(auditLog.actionType, ['clan.tag_protection.warn', 'clan.tag_protection.kick']),
        ),
      );
    expect(auditRows).toHaveLength(2);

    const repeatResult = await runClanGuardTick({
      ...deps,
      now: new Date(CONNECTED_AT.getTime() + 421_000),
      diag,
    });
    expect(repeatResult.errors).toBe(0);
    const actionsAfterRepeat = await db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.playerId, PLAYER_ID),
          eq(moderationActions.actionType, 'clan_tag_protection'),
        ),
      );
    expect(actionsAfterRepeat).toHaveLength(2);
    const auditAfterRepeat = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.targetType, 'player'),
          eq(auditLog.targetId, PLAYER_ID),
          inArray(auditLog.actionType, ['clan.tag_protection.warn', 'clan.tag_protection.kick']),
        ),
      );
    expect(auditAfterRepeat).toHaveLength(2);

    expect(auditRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actionType: 'clan.tag_protection.warn' }),
        expect.objectContaining({
          actorKind: 'system',
          actorSystemLabel: 'clan-guard',
          actionType: 'clan.tag_protection.kick',
          targetType: 'player',
          targetId: PLAYER_ID,
          context: { server_id: SERVER_ID, clan_id: CLAN_ID, message: MESSAGE },
        }),
      ]),
    );
  });
});
