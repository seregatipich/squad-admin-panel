import { randomInt, randomUUID } from 'node:crypto';
import {
  alertEvents,
  createDatabaseClient,
  type DatabaseClient,
  expiryNotifications,
  players,
  ROLE_EXPIRY_ALERT_RULE_ID,
  roles,
} from '@squad/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createRoleExpiryReminderDeps,
  type RoleExpiryAlertPayload,
  runRoleExpiryReminderTick,
} from '../../src/role-expirer/reminders.js';

/**
 * `releaseAdminAlert` and its claim counterpart against real Postgres: the unit
 * test mocks both, so only this file shows that a frame that could not be
 * published leaves neither a dedup row nor an alert behind, and that the
 * reminder is sent on the next pass.
 */
const DAY_MS = 86_400_000;
const NOW = new Date('2033-03-10T12:00:00.000Z');
const EXPIRES_AT = new Date(NOW.getTime() + 2 * DAY_MS);
const WINDOW_DAYS = 3;

describeIfDb('admin expiry alert claim and release against Postgres', () => {
  const roleId = randomUUID();
  const playerId = randomUUID();
  const otherPlayerId = randomUUID();
  const steamBase = 76561198930000000n + BigInt(randomInt(1, 100_000) * 10);
  let db: DatabaseClient;

  beforeAll(async () => {
    db = createDatabaseClient(process.env.DATABASE_URL as string);
    await db.insert(roles).values({ id: roleId, name: `ReleaseVip-${roleId}` });
    await db.insert(players).values([
      {
        id: playerId,
        steamId64: steamBase,
        canonicalName: 'Release Target',
        canonicalNameNormalized: 'release target',
        roleId,
        roleExpiresAt: EXPIRES_AT,
      },
      {
        id: otherPlayerId,
        steamId64: steamBase + 1n,
        canonicalName: 'Release Bystander',
        canonicalNameNormalized: 'release bystander',
        roleId,
        roleExpiresAt: EXPIRES_AT,
      },
    ]);
  });

  afterAll(async () => {
    await db
      .delete(alertEvents)
      .where(inArray(sql`${alertEvents.payload}->>'player_id'`, [playerId, otherPlayerId]));
    await db.delete(players).where(inArray(players.id, [playerId, otherPlayerId]));
    await db.delete(roles).where(eq(roles.id, roleId));
    await db.$client.end();
  });

  const claimFor = (forPlayer: string, windowDays = WINDOW_DAYS) => ({
    playerId: forPlayer,
    roleId,
    expiresAt: EXPIRES_AT,
    windowDays,
  });

  const payloadFor = (forPlayer: string, windowDays = WINDOW_DAYS): RoleExpiryAlertPayload => ({
    event_kind: 'role_expiring',
    player_id: forPlayer,
    player_name: 'Release Target',
    role_id: roleId,
    role_name: 'ReleaseVip',
    expires_at: EXPIRES_AT.toISOString(),
    window_days: windowDays,
  });

  async function notificationRows(forPlayer: string) {
    return db.select().from(expiryNotifications).where(eq(expiryNotifications.playerId, forPlayer));
  }

  async function alertRows(forPlayer: string) {
    return db
      .select()
      .from(alertEvents)
      .where(sql`${alertEvents.payload}->>'player_id' = ${forPlayer}`);
  }

  async function reset(): Promise<void> {
    await db
      .delete(alertEvents)
      .where(inArray(sql`${alertEvents.payload}->>'player_id'`, [playerId, otherPlayerId]));
    await db
      .delete(expiryNotifications)
      .where(inArray(expiryNotifications.playerId, [playerId, otherPlayerId]));
  }

  function publisher(publish: (channel: string, message: string) => Promise<number>) {
    return { publish: vi.fn(publish) } as Pick<Redis, 'publish'> & {
      publish: ReturnType<typeof vi.fn>;
    };
  }

  it('claims the admin window once, with its alert event linked to the dedup row', async () => {
    await reset();
    const deps = createRoleExpiryReminderDeps(
      db,
      publisher(async () => 1),
    );
    const input = { ruleId: ROLE_EXPIRY_ALERT_RULE_ID, payload: payloadFor(playerId) };

    expect(await deps.claimAdminAlert(claimFor(playerId), input)).toBe(true);
    expect(await deps.claimAdminAlert(claimFor(playerId), input)).toBe(false);

    const [notification] = await notificationRows(playerId);
    const alerts = await alertRows(playerId);
    expect(alerts).toHaveLength(1);
    expect(notification).toMatchObject({
      recipient: 'admin',
      windowDays: WINDOW_DAYS,
      alertEventId: alerts[0]?.id,
    });
    expect(alerts[0]).toMatchObject({ ruleId: ROLE_EXPIRY_ALERT_RULE_ID, severity: 'info' });
  });

  it('leaves no dedup row behind when the alert event cannot be inserted', async () => {
    await reset();
    const deps = createRoleExpiryReminderDeps(
      db,
      publisher(async () => 1),
    );

    await expect(
      deps.claimAdminAlert(claimFor(playerId), {
        ruleId: randomUUID(),
        payload: payloadFor(playerId),
      }),
    ).rejects.toThrow();

    expect(await notificationRows(playerId)).toEqual([]);
    expect(await alertRows(playerId)).toEqual([]);
  });

  it('releases the admin dedup row and its alert event, and only those', async () => {
    await reset();
    const deps = createRoleExpiryReminderDeps(
      db,
      publisher(async () => 1),
    );
    const input = (forPlayer: string, windowDays = WINDOW_DAYS) => ({
      ruleId: ROLE_EXPIRY_ALERT_RULE_ID,
      payload: payloadFor(forPlayer, windowDays),
    });
    await deps.claimAdminAlert(claimFor(playerId), input(playerId));
    await deps.claimAdminAlert(claimFor(playerId, 1), input(playerId, 1));
    await deps.claimAdminAlert(claimFor(otherPlayerId), input(otherPlayerId));
    await deps.claimNotification({ ...claimFor(playerId), recipient: 'player' });

    await deps.releaseAdminAlert(claimFor(playerId));

    const remaining = await notificationRows(playerId);
    expect(remaining.map((row) => [row.recipient, row.windowDays]).sort()).toEqual([
      ['admin', 1],
      ['player', WINDOW_DAYS],
    ]);
    const alerts = await alertRows(playerId);
    expect(alerts.map((row) => (row.payload as RoleExpiryAlertPayload).window_days)).toEqual([1]);
    expect(await notificationRows(otherPlayerId)).toHaveLength(1);
    expect(await alertRows(otherPlayerId)).toHaveLength(1);
  });

  it('treats releasing a window that was never claimed as a no-op', async () => {
    await reset();
    const deps = createRoleExpiryReminderDeps(
      db,
      publisher(async () => 1),
    );

    await expect(deps.releaseAdminAlert(claimFor(playerId))).resolves.toBeUndefined();

    expect(await notificationRows(playerId)).toEqual([]);
  });

  it('lets the claim be taken again after a release', async () => {
    await reset();
    const deps = createRoleExpiryReminderDeps(
      db,
      publisher(async () => 1),
    );
    const input = { ruleId: ROLE_EXPIRY_ALERT_RULE_ID, payload: payloadFor(playerId) };
    await deps.claimAdminAlert(claimFor(playerId), input);
    await deps.releaseAdminAlert(claimFor(playerId));

    expect(await deps.claimAdminAlert(claimFor(playerId), input)).toBe(true);
    expect(await alertRows(playerId)).toHaveLength(1);
  });

  describe('through the reminder tick', () => {
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };

    async function runTick(redis: Pick<Redis, 'publish'>) {
      const deps = createRoleExpiryReminderDeps(db, redis);
      return runRoleExpiryReminderTick({ ...deps, diag, now: NOW });
    }

    it('rolls the claim back when the live frame cannot be published and re-sends it on the next pass', async () => {
      await reset();
      diag.emit.mockClear();

      const failing = publisher(async () => {
        throw new Error('redis down');
      });
      await runTick(failing);

      expect(failing.publish).toHaveBeenCalled();
      expect(await notificationRows(playerId)).toEqual([]);
      expect(await alertRows(playerId)).toEqual([]);
      expect(diag.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'role_expirer.reminder_failed',
          payload: expect.objectContaining({ player_id: playerId, err: 'redis down' }),
        }),
      );

      const working = publisher(async () => 1);
      await runTick(working);

      const frames = working.publish.mock.calls
        .map(([, raw]) => JSON.parse(String(raw)) as { type: string; data: RoleExpiryAlertPayload })
        .filter((frame) => frame.data.player_id === playerId);
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({
        type: 'alert.triggered',
        data: { window_days: WINDOW_DAYS, role_id: roleId },
      });
      const rows = await notificationRows(playerId);
      expect(rows.map((row) => row.recipient).sort()).toEqual(['admin', 'player']);
      expect(await alertRows(playerId)).toHaveLength(1);
    });

    it('sends nothing on a repeat pass once the window is claimed and published', async () => {
      await reset();
      await runTick(publisher(async () => 1));

      const repeat = publisher(async () => 1);
      await runTick(repeat);

      const frames = repeat.publish.mock.calls.filter(
        ([, raw]) =>
          (JSON.parse(String(raw)) as { data: RoleExpiryAlertPayload }).data.player_id === playerId,
      );
      expect(frames).toEqual([]);
      expect(await alertRows(playerId)).toHaveLength(1);
    });

    it('keeps the player row unclaimed when the frame fails, so the in-game warning is not lost', async () => {
      await reset();

      await runTick(
        publisher(async () => {
          throw new Error('redis down');
        }),
      );

      const playerRows = (await notificationRows(playerId)).filter(
        (row) => row.recipient === 'player',
      );
      expect(playerRows).toEqual([]);
      expect(
        await db
          .select({ id: expiryNotifications.id })
          .from(expiryNotifications)
          .where(
            and(
              eq(expiryNotifications.playerId, playerId),
              eq(expiryNotifications.recipient, 'admin'),
            ),
          ),
      ).toEqual([]);
    });
  });
});
