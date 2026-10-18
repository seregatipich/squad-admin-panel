import { randomUUID } from 'node:crypto';
import {
  adminsCfgSyncOutbox,
  alertEvents,
  auditLog,
  bonusTransactions,
  createDatabaseClient,
  players,
  roles,
  servers,
  vipSubscriptions,
  vipTiers,
} from '@squad/db';
import { and, eq, sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  chargeRenewal,
  createSubscriptionRenewalDeps,
  runSubscriptionRenewalTick,
} from '../../src/role-expirer/renewal.js';

const DATABASE_URL = process.env.DATABASE_URL;

const DAY_MS = 86_400_000;
const TIER_PRICE = 100;
const TIER_DAYS = 30;

/** Reserved test SteamID block for #171 (see the batch plan). */
const RICH_STEAM = 76561197999985800n;
const POOR_STEAM = 76561197999985801n;

const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

const richPlayerId = randomUUID();
const poorPlayerId = randomUUID();
const vipRoleId = randomUUID();
const tierId = randomUUID();
const richSubId = randomUUID();
const poorSubId = randomUUID();
const renewalServerId = randomUUID();
const tickNow = new Date(Date.now() + Number.parseInt(randomUUID().slice(0, 8), 16));
const renewalRequestId = `role-expirer:renewals:${tickNow.toISOString()}`;

function makeRedis() {
  const publish = vi.fn(async (_channel: string, _raw: string) => 1);
  return {
    redis: { publish } as unknown as Pick<Redis, 'publish'>,
    publish,
  };
}

const diag = { emit: vi.fn(async () => undefined) };

beforeAll(async () => {
  if (!db) return;
  // afterAll cleans these up, but a run killed mid-way (CI cancellation, a sibling
  // dropping the shared template) leaves the player rows behind, and the next run
  // then dies on players_steam_id64_unique_idx before reaching its first assertion.
  // Make setup idempotent so a crashed predecessor cannot wedge the suite.
  await db.delete(players).where(eq(players.steamId64, RICH_STEAM));
  await db.delete(players).where(eq(players.steamId64, POOR_STEAM));
  await db.insert(roles).values({ id: vipRoleId, name: `RenewalVip-${vipRoleId}` });
  await db.insert(vipTiers).values({
    id: tierId,
    name: `Renewal Tier ${tierId}`,
    roleId: vipRoleId,
    defaultDays: TIER_DAYS,
    priceBonuses: TIER_PRICE,
  });
  await db.insert(servers).values({
    id: renewalServerId,
    displayName: 'Renewal outbox server',
    slug: `renewal-outbox-${renewalServerId}`,
  });

  const dueAt = new Date(Date.now() - 60_000);
  const currentExpiry = new Date(Date.now() + 2 * DAY_MS);

  await db.insert(players).values([
    {
      id: richPlayerId,
      steamId64: RICH_STEAM,
      canonicalName: 'RenewalRich',
      canonicalNameNormalized: 'renewalrich',
      bonusBalance: 500,
      roleId: vipRoleId,
      roleExpiresAt: currentExpiry,
    },
    {
      id: poorPlayerId,
      steamId64: POOR_STEAM,
      canonicalName: 'RenewalPoor',
      canonicalNameNormalized: 'renewalpoor',
      bonusBalance: 5,
      roleId: vipRoleId,
      roleExpiresAt: currentExpiry,
    },
  ]);

  await db.insert(vipSubscriptions).values([
    {
      id: richSubId,
      playerId: richPlayerId,
      tierId,
      status: 'active',
      renewsEveryDays: TIER_DAYS,
      priceBonuses: TIER_PRICE,
      nextRenewalAt: dueAt,
    },
    {
      id: poorSubId,
      playerId: poorPlayerId,
      tierId,
      status: 'active',
      renewsEveryDays: TIER_DAYS,
      priceBonuses: TIER_PRICE,
      nextRenewalAt: dueAt,
    },
  ]);
});

afterAll(async () => {
  if (!db) return;
  await db
    .delete(adminsCfgSyncOutbox)
    .where(sql`${adminsCfgSyncOutbox.payload}->>'request_id' = ${renewalRequestId}`);
  await db.delete(alertEvents).where(sql`payload->>'subscription_id' = ${poorSubId}`);
  await db.delete(vipSubscriptions).where(eq(vipSubscriptions.tierId, tierId));
  await db.delete(bonusTransactions).where(eq(bonusTransactions.playerId, richPlayerId));
  await db.delete(bonusTransactions).where(eq(bonusTransactions.playerId, poorPlayerId));
  // `audit_log` is append-only — a DB trigger denies DELETE. The rows this test
  // writes are scoped to its own throwaway player ids and are left in place.
  await db.delete(players).where(eq(players.steamId64, RICH_STEAM));
  await db.delete(players).where(eq(players.steamId64, POOR_STEAM));
  await db.delete(servers).where(eq(servers.id, renewalServerId));
  await db.delete(vipTiers).where(eq(vipTiers.id, tierId));
  await db.delete(roles).where(eq(roles.id, vipRoleId));
  await db.$client.end();
});

describeIfDb('runSubscriptionRenewalTick against a real database', () => {
  it('renews the funded subscription and expires the unfunded one in a single pass, then does nothing on a second pass', async () => {
    if (!db) return;
    const { redis, publish } = makeRedis();
    const deps = createSubscriptionRenewalDeps(db, redis);
    const activeServerIds = (
      await db.select({ id: servers.id }).from(servers).where(sql`${servers.deletedAt} IS NULL`)
    ).map((row) => row.id);

    const result = await runSubscriptionRenewalTick({ ...deps, now: tickNow, diag });

    expect(result.renewed).toBeGreaterThanOrEqual(1);
    expect(result.expired).toBeGreaterThanOrEqual(1);
    const syncRows = await db
      .select({ serverId: adminsCfgSyncOutbox.serverId })
      .from(adminsCfgSyncOutbox)
      .where(sql`${adminsCfgSyncOutbox.payload}->>'request_id' = ${renewalRequestId}`);
    expect(syncRows).toHaveLength(activeServerIds.length * result.renewed);
    const rowsPerServer = new Map<string, number>();
    for (const row of syncRows) {
      rowsPerServer.set(row.serverId, (rowsPerServer.get(row.serverId) ?? 0) + 1);
    }
    expect(rowsPerServer).toEqual(
      new Map(activeServerIds.map((serverId) => [serverId, result.renewed])),
    );

    // Funded: charged, role extended, schedule advanced, still active.
    const [rich] = await db
      .select({
        balance: players.bonusBalance,
        roleExpiresAt: players.roleExpiresAt,
      })
      .from(players)
      .where(eq(players.id, richPlayerId));
    expect(rich?.balance).toBe(500 - TIER_PRICE);
    expect(rich?.roleExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 30 * DAY_MS);

    const [richSub] = await db
      .select()
      .from(vipSubscriptions)
      .where(eq(vipSubscriptions.id, richSubId));
    expect(richSub?.status).toBe('active');
    expect(richSub?.nextRenewalAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);

    const spends = await db
      .select()
      .from(bonusTransactions)
      .where(
        and(eq(bonusTransactions.playerId, richPlayerId), eq(bonusTransactions.type, 'spend')),
      );
    expect(spends).toHaveLength(1);
    expect(spends[0]?.amount).toBe(-TIER_PRICE);
    expect(spends[0]?.referenceId).toBe(richSubId);

    const renewAudit = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.targetId, richPlayerId),
          eq(auditLog.actionType, 'player.subscription.renew'),
        ),
      );
    expect(renewAudit).toHaveLength(1);

    // Unfunded: expired, balance untouched, paid period NOT clawed back.
    const [poorSub] = await db
      .select()
      .from(vipSubscriptions)
      .where(eq(vipSubscriptions.id, poorSubId));
    expect(poorSub?.status).toBe('expired');

    const [poor] = await db
      .select({ balance: players.bonusBalance, roleId: players.roleId })
      .from(players)
      .where(eq(players.id, poorPlayerId));
    expect(poor?.balance).toBe(5);
    expect(poor?.roleId).toBe(vipRoleId);

    const expireAudit = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.targetId, poorPlayerId),
          eq(auditLog.actionType, 'player.subscription.expire'),
        ),
      );
    expect(expireAudit).toHaveLength(1);

    // The player is notified over the real VIPSUB-4 channel, not a stub.
    const frames = publish.mock.calls
      .filter(([channel]) => channel === 'live-bus')
      .map(
        ([, raw]) => JSON.parse(raw as string) as { type: string; data: { event_kind: string } },
      );
    expect(
      frames.some(
        (f) => f.type === 'alert.triggered' && f.data.event_kind === 'subscription_expired',
      ),
    ).toBe(true);

    // The second pass belongs to this scenario rather than to a test of its
    // own: on its own it depended on running after this one, which a shuffled
    // order does not guarantee. Nothing is due any more, so nothing is charged
    // twice.
    const secondPass = await runSubscriptionRenewalTick({
      ...createSubscriptionRenewalDeps(db, makeRedis().redis),
      diag,
    });
    expect(secondPass).toEqual({ renewed: 0, expired: 0, enqueued: 0 });
    const spendsAfterSecondPass = await db
      .select()
      .from(bonusTransactions)
      .where(
        and(eq(bonusTransactions.playerId, richPlayerId), eq(bonusTransactions.type, 'spend')),
      );
    expect(spendsAfterSecondPass).toHaveLength(1);
  }, 60_000);
});

describeIfDb('chargeRenewal concurrency (#990)', () => {
  it('charges a subscription exactly once when two renewal passes race the same due row', async () => {
    if (!db) throw new Error('DATABASE_URL is required for this test');
    const racePlayerId = randomUUID();
    const raceSubId = randomUUID();
    const raceSteam = 76561197999985802n;
    const dueAt = new Date(Date.now() - 60_000);
    const startingBalance = 1000;

    await db.insert(players).values({
      id: racePlayerId,
      steamId64: raceSteam,
      canonicalName: 'RenewalRace',
      canonicalNameNormalized: 'renewalrace',
      bonusBalance: startingBalance,
      roleId: vipRoleId,
      roleExpiresAt: new Date(Date.now() + DAY_MS),
    });
    await db.insert(vipSubscriptions).values({
      id: raceSubId,
      playerId: racePlayerId,
      tierId,
      status: 'active',
      renewsEveryDays: TIER_DAYS,
      priceBonuses: TIER_PRICE,
      nextRenewalAt: dueAt,
    });

    try {
      const input = {
        subscriptionId: raceSubId,
        playerId: racePlayerId,
        tierId,
        roleId: vipRoleId,
        price: TIER_PRICE,
        days: TIER_DAYS,
        dueAt,
        nextRenewalAt: new Date(dueAt.getTime() + TIER_DAYS * DAY_MS),
        now: new Date(),
        syncEvent: {
          reason: 'player.role.assign' as const,
          actor_player_id: null,
          enqueued_at: new Date().toISOString(),
          request_id: `race-${raceSubId}`,
        },
      };

      // Two "passes" reading the same due row and racing to charge it — the
      // scenario in #990 (two worker instances during a deploy, or an
      // unguarded overlapping tick).
      const [a, b] = await Promise.all([chargeRenewal(db, input), chargeRenewal(db, input)]);

      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual(['not_active', 'ok']);

      const [player] = await db
        .select({ balance: players.bonusBalance })
        .from(players)
        .where(eq(players.id, racePlayerId));
      // Charged exactly once, not twice.
      expect(player?.balance).toBe(startingBalance - TIER_PRICE);

      const [subscription] = await db
        .select({ nextRenewalAt: vipSubscriptions.nextRenewalAt })
        .from(vipSubscriptions)
        .where(eq(vipSubscriptions.id, raceSubId));
      expect(subscription?.nextRenewalAt?.getTime()).toBe(input.nextRenewalAt.getTime());
    } finally {
      await db.delete(vipSubscriptions).where(eq(vipSubscriptions.id, raceSubId));
      await db.delete(bonusTransactions).where(eq(bonusTransactions.playerId, racePlayerId));
      await db.delete(players).where(eq(players.id, racePlayerId));
    }
  }, 30_000);
});

describeIfDb('chargeRenewal claims the subscription before charging (#204)', () => {
  it('returns not_active for a second pass without touching the ledger', async () => {
    if (!db) throw new Error('DATABASE_URL is required for this test');
    const playerId = randomUUID();
    const subscriptionId = randomUUID();
    const dueAt = new Date(Date.now() - 60_000);
    await db.insert(players).values({
      id: playerId,
      steamId64: 76561197999985803n,
      canonicalName: 'RenewalClaim',
      canonicalNameNormalized: 'renewalclaim',
      bonusBalance: 1000,
      roleId: vipRoleId,
      roleExpiresAt: new Date(Date.now() + DAY_MS),
    });
    await db.insert(vipSubscriptions).values({
      id: subscriptionId,
      playerId,
      tierId,
      status: 'active',
      renewsEveryDays: TIER_DAYS,
      priceBonuses: TIER_PRICE,
      nextRenewalAt: dueAt,
    });
    const input = {
      subscriptionId,
      playerId,
      tierId,
      roleId: vipRoleId,
      price: TIER_PRICE,
      days: TIER_DAYS,
      dueAt,
      nextRenewalAt: new Date(dueAt.getTime() + TIER_DAYS * DAY_MS),
      now: new Date(),
      syncEvent: {
        reason: 'player.role.assign' as const,
        actor_player_id: null,
        enqueued_at: new Date().toISOString(),
        request_id: `claim-${subscriptionId}`,
      },
    };
    // Stands in for the ledger collision of #204: any further ledger insert for this player
    // fails like the duplicate idempotency key did. A pass that charges before checking the
    // subscription hits it; a pass that checks first never gets there.
    const trigger = `renewal_claim_${subscriptionId.replaceAll('-', '')}`;
    try {
      expect((await chargeRenewal(db, input)).status).toBe('ok');
      await db.execute(
        sql.raw(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            RAISE unique_violation USING MESSAGE = 'ledger collision';
          END $$`),
      );
      await db.execute(
        sql.raw(`CREATE TRIGGER ${trigger} BEFORE INSERT ON bonus_transactions
          FOR EACH ROW WHEN (NEW.player_id = '${playerId}') EXECUTE FUNCTION ${trigger}()`),
      );

      await expect(chargeRenewal(db, input)).resolves.toEqual({ status: 'not_active' });

      const [player] = await db
        .select({ balance: players.bonusBalance })
        .from(players)
        .where(eq(players.id, playerId));
      expect(player?.balance).toBe(1000 - TIER_PRICE);
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${trigger} ON bonus_transactions`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${trigger}()`));
      await db.delete(vipSubscriptions).where(eq(vipSubscriptions.id, subscriptionId));
      await db.delete(bonusTransactions).where(eq(bonusTransactions.playerId, playerId));
      await db.delete(players).where(eq(players.id, playerId));
    }
  }, 30_000);
});

describeIfDb('renewal audit shares the charge transaction (#991, #992)', () => {
  async function seedRenewable(steam: bigint) {
    if (!db) throw new Error('DATABASE_URL is required for this test');
    const playerId = randomUUID();
    const subscriptionId = randomUUID();
    const dueAt = new Date(Date.now() - 60_000);
    await db.delete(players).where(eq(players.steamId64, steam));
    await db.insert(players).values({
      id: playerId,
      steamId64: steam,
      canonicalName: 'RenewalAudit',
      canonicalNameNormalized: 'renewalaudit',
      bonusBalance: 1000,
      roleId: vipRoleId,
      roleExpiresAt: new Date(Date.now() + DAY_MS),
    });
    await db.insert(vipSubscriptions).values({
      id: subscriptionId,
      playerId,
      tierId,
      status: 'active',
      renewsEveryDays: TIER_DAYS,
      priceBonuses: TIER_PRICE,
      nextRenewalAt: dueAt,
    });
    const input = {
      subscriptionId,
      playerId,
      tierId,
      roleId: vipRoleId,
      price: TIER_PRICE,
      days: TIER_DAYS,
      dueAt,
      nextRenewalAt: new Date(dueAt.getTime() + TIER_DAYS * DAY_MS),
      now: new Date(),
      syncEvent: {
        reason: 'player.role.assign' as const,
        actor_player_id: null,
        enqueued_at: new Date().toISOString(),
        request_id: `audit-${subscriptionId}`,
      },
    };
    return { playerId, subscriptionId, input };
  }

  async function cleanup(steam: bigint, subscriptionId: string, playerId: string) {
    if (!db) return;
    await db.delete(vipSubscriptions).where(eq(vipSubscriptions.id, subscriptionId));
    await db.delete(bonusTransactions).where(eq(bonusTransactions.playerId, playerId));
    await db.delete(players).where(eq(players.steamId64, steam));
  }

  it('writes the renew audit row as part of the charge', async () => {
    if (!db) throw new Error('DATABASE_URL is required for this test');
    const steam = 76561197999985803n;
    const { playerId, subscriptionId, input } = await seedRenewable(steam);
    try {
      const result = await chargeRenewal(db, input);
      expect(result.status).toBe('ok');

      const rows = await db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.targetId, playerId),
            eq(auditLog.actionType, 'player.subscription.renew'),
          ),
        );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.context).toMatchObject({ subscription_id: subscriptionId, tier_id: tierId });
      expect(rows[0]?.afterSnapshot).toMatchObject({ bonus_balance: 1000 - TIER_PRICE });
    } finally {
      await cleanup(steam, subscriptionId, playerId);
    }
  });

  it('rolls the charge back when the audit row cannot be written', async () => {
    if (!db) throw new Error('DATABASE_URL is required for this test');
    const steam = 76561197999985804n;
    const { playerId, subscriptionId, input } = await seedRenewable(steam);
    const realDb = db;
    const failingAuditDb = new Proxy(realDb, {
      get(target, property, receiver) {
        if (property !== 'transaction') return Reflect.get(target, property, receiver);
        return (callback: (tx: unknown) => Promise<unknown>) =>
          target.transaction((tx) =>
            callback(
              new Proxy(tx, {
                get(txTarget, txProperty) {
                  if (txProperty !== 'insert') return Reflect.get(txTarget, txProperty, txTarget);
                  return (table: unknown) => {
                    if (table === auditLog) throw new Error('audit_log write failed');
                    return txTarget.insert(table as typeof auditLog);
                  };
                },
              }),
            ),
          );
      },
    });
    try {
      await expect(chargeRenewal(failingAuditDb, input)).rejects.toThrow('audit_log write failed');

      const [player] = await realDb
        .select({ balance: players.bonusBalance })
        .from(players)
        .where(eq(players.id, playerId));
      expect(player?.balance).toBe(1000);
      const [subscription] = await realDb
        .select({ nextRenewalAt: vipSubscriptions.nextRenewalAt })
        .from(vipSubscriptions)
        .where(eq(vipSubscriptions.id, subscriptionId));
      expect(subscription?.nextRenewalAt.getTime()).toBe(input.dueAt.getTime());
    } finally {
      await cleanup(steam, subscriptionId, playerId);
    }
  });
});
