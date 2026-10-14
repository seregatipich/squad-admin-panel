import { randomUUID } from 'node:crypto';
import { createDatabaseClient, players, roles, sessions } from '@squad/db';
import { eq } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { createRoleExpiryDeps, runRoleExpiryTick } from '../../src/role-expirer/tick.js';

const DATABASE_URL = process.env.DATABASE_URL;

const ROLE_ID = randomUUID();
const PLAYER_ID = randomUUID();
const PLAYER_STEAM_ID = 76561198914200077n;
const SESSION_A = `role-expirer-revoke-${PLAYER_ID}-a`;
const SESSION_B = `role-expirer-revoke-${PLAYER_ID}-b`;
const NOW = new Date('2026-08-01T00:00:00.000Z');
const diag = { emit: vi.fn(async () => undefined) };

const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

function makeRedis() {
  const del = vi.fn(async () => 1);
  const publish = vi.fn(async (_channel: string, _raw: string) => 1);
  return { redis: { del, publish } as unknown as Pick<Redis, 'del' | 'publish'>, del, publish };
}

/** Session ids announced as revoked on the live bus for the test player. */
function revokedSessionIds(publish: ReturnType<typeof makeRedis>['publish']): string[] {
  return publish.mock.calls
    .filter(([channel]) => channel === 'live-bus')
    .map(([, raw]) => JSON.parse(raw as string) as { type: string; data: Record<string, string> })
    .filter((evt) => evt.type === 'session.revoked' && evt.data.player_id === PLAYER_ID)
    .map((evt) => evt.data.session_id as string);
}

beforeAll(async () => {
  if (!db) return;
  await db.insert(roles).values({ id: ROLE_ID, name: `SessionRevokeRole-${ROLE_ID}` });
  await db.insert(players).values({
    id: PLAYER_ID,
    steamId64: PLAYER_STEAM_ID,
    canonicalName: 'Истекающий модератор',
    canonicalNameNormalized: 'истекающий модератор',
    roleId: ROLE_ID,
    roleExpiresAt: new Date(NOW.getTime() - 60_000),
  });
});

afterAll(async () => {
  if (!db) return;
  await db.delete(sessions).where(eq(sessions.playerId, PLAYER_ID));
  await db.delete(players).where(eq(players.steamId64, PLAYER_STEAM_ID));
  await db.delete(roles).where(eq(roles.id, ROLE_ID));
  await db.$client.end();
});

describeIfDb('role-expirer session revocation when a role expires', () => {
  it('deletes the player sessions, clears their cache keys and pushes a session.revoked each', async () => {
    if (!db) throw new Error('database not configured');
    await db.insert(sessions).values([
      { id: SESSION_A, playerId: PLAYER_ID, expiresAt: new Date('2026-09-01T00:00:00.000Z') },
      { id: SESSION_B, playerId: PLAYER_ID, expiresAt: new Date('2026-09-01T00:00:00.000Z') },
    ]);
    const { redis, del, publish } = makeRedis();

    const result = await runRoleExpiryTick({
      ...createRoleExpiryDeps(db, redis),
      now: NOW,
      diag,
    });

    expect(result.expired).toBeGreaterThanOrEqual(1);
    const remaining = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.playerId, PLAYER_ID));
    expect(remaining).toHaveLength(0);
    expect(del).toHaveBeenCalledWith(`session:${SESSION_A}`, `session:${SESSION_B}`);
    expect(revokedSessionIds(publish).sort()).toEqual([SESSION_A, SESSION_B]);
  });

  it('publishes nothing for an expired player who has no sessions', async () => {
    if (!db) throw new Error('database not configured');
    await db
      .update(players)
      .set({ roleId: ROLE_ID, roleExpiresAt: new Date(NOW.getTime() - 60_000) })
      .where(eq(players.id, PLAYER_ID));
    const { redis, publish } = makeRedis();

    await runRoleExpiryTick({ ...createRoleExpiryDeps(db, redis), now: NOW, diag });

    expect(revokedSessionIds(publish)).toEqual([]);
  });
});
