import { randomInt, randomUUID } from 'node:crypto';
import {
  alertEvents,
  createDatabaseClient,
  expiryNotifications,
  players,
  roleExpirySettings,
  roles,
} from '@squad/db';
import { eq, inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createRoleExpiryReminderDeps,
  runRoleExpiryReminderTick,
} from '../../src/role-expirer/reminders.js';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

const DAY_MS = 86_400_000;
const NOW = new Date('2031-05-10T12:00:00.000Z');
const ROLE_EXPIRES_AT = new Date(NOW.getTime() + 2 * DAY_MS);

const roleId = randomUUID();
const playerId = randomUUID();
const steamId64 = 76561198915700000n + BigInt(randomInt(1, 100_000) * 10);

let savedWindows: number[] | null = null;

/** Writes only `windows_days`, so a concurrent test of `warn_in_game` keeps its value. */
async function setWindows(windowsDays: number[]): Promise<void> {
  if (!db) return;
  await db
    .insert(roleExpirySettings)
    .values({ id: 1, windowsDays })
    .onConflictDoUpdate({ target: roleExpirySettings.id, set: { windowsDays } });
}

beforeAll(async () => {
  if (!db) return;
  const [current] = await db
    .select({ windowsDays: roleExpirySettings.windowsDays })
    .from(roleExpirySettings)
    .where(eq(roleExpirySettings.id, 1));
  savedWindows = current?.windowsDays ?? null;
  await db.insert(roles).values({ id: roleId, name: `ReminderRole-${roleId}` });
  await db.insert(players).values({
    id: playerId,
    steamId64,
    canonicalName: 'Игрок с временной ролью',
    canonicalNameNormalized: 'игрок с временной ролью',
    roleId,
    roleExpiresAt: ROLE_EXPIRES_AT,
  });
});

afterAll(async () => {
  if (!db) return;
  const claims = await db
    .delete(expiryNotifications)
    .where(eq(expiryNotifications.playerId, playerId))
    .returning({ alertEventId: expiryNotifications.alertEventId });
  const alertIds = claims.flatMap((claim) => (claim.alertEventId ? [claim.alertEventId] : []));
  if (alertIds.length > 0) await db.delete(alertEvents).where(inArray(alertEvents.id, alertIds));
  await db.delete(players).where(eq(players.steamId64, steamId64));
  await db.delete(roles).where(eq(roles.id, roleId));
  if (savedWindows) await setWindows(savedWindows);
  await db.$client.end();
});

describeIfDb('role expiry reminders against a real database', () => {
  it('reminds at the window configured in role_expiry_settings (#252)', async () => {
    if (!db) throw new Error('database not configured');
    // Two days left: the default windows [7, 3, 1] would pick 3; the configured [2] must win.
    await setWindows([2]);
    const publish = vi.fn(async () => 1);
    const deps = createRoleExpiryReminderDeps(db, { publish } as unknown as Pick<Redis, 'publish'>);

    expect(await deps.loadReminderWindows()).toEqual([2]);

    const grants = await deps.findExpiringGrants(NOW, 7);
    expect(grants.map((grant) => grant.playerId)).toContain(playerId);

    await runRoleExpiryReminderTick({
      ...deps,
      now: NOW,
      findExpiringGrants: async (now, maxWindowDays) =>
        (await deps.findExpiringGrants(now, maxWindowDays)).filter(
          (grant) => grant.playerId === playerId,
        ),
      diag: { emit: vi.fn(async () => undefined) },
    });

    const claims = await db
      .select({
        windowDays: expiryNotifications.windowDays,
        recipient: expiryNotifications.recipient,
      })
      .from(expiryNotifications)
      .where(eq(expiryNotifications.playerId, playerId));
    expect(claims.sort((a, b) => a.recipient.localeCompare(b.recipient))).toEqual([
      { windowDays: 2, recipient: 'admin' },
      { windowDays: 2, recipient: 'player' },
    ]);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
