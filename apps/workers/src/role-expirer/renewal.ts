import {
  appendAuditEntry,
  applyVipGrant,
  type DatabaseClient,
  enqueueAdminsCfgSyncForAllServers,
} from '@squad/db';
import {
  alertEvents,
  players,
  ROLE_EXPIRY_ALERT_RULE_ID,
  roles,
  vipSubscriptions,
  vipTiers,
} from '@squad/db/schema';
import type { Diag } from '@squad/diag';
import { errorMessage } from '@squad/shared-types';
import { and, asc, eq, lte } from 'drizzle-orm';
import type Redis from 'ioredis';
import { publishAlertFrame, type SystemAuditEntry } from './system-events.js';
import type { AdminsCfgSyncEvent } from './tick.js';

/** An active subscription whose `next_renewal_at` has come due. */
export interface DueSubscription {
  id: string;
  playerId: string;
  playerName: string;
  tierId: string;
  tierName: string;
  /** Read from the tier, not the subscription: the role a tier maps to may be re-pointed. */
  roleId: string;
  /** Snapshot price — never re-read from the catalog. */
  priceBonuses: number;
  /** Snapshot period — never re-read from the catalog. */
  renewsEveryDays: number;
  nextRenewalAt: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The billing date to store after charging one period for a subscription that
 * was due at `dueAt`: the first date on the subscription's period grid
 * (`dueAt + k * days`, k >= 1) that lies strictly after `now`.
 *
 * Advancing a single period from `dueAt` made a worker outage compound: every
 * hourly pass after it charged one more missed period until the stored date
 * caught up with the clock. Skipping straight to the next grid date after `now`
 * bills one period for an overdue subscription however long the outage lasted,
 * and keeps the date on the original grid (so the `VIP_RENEWAL_LEAD_MS` lead
 * built into `dueAt` survives).
 *
 * @param dueAt the `next_renewal_at` that just came due
 * @param days period length in days
 * @param now the time of the renewal pass
 */
export function nextRenewalAfterNow(dueAt: Date, days: number, now: Date): Date {
  const periodMs = days * DAY_MS;
  const elapsedPeriods = Math.max(0, Math.floor((now.getTime() - dueAt.getTime()) / periodMs));
  return new Date(dueAt.getTime() + (elapsedPeriods + 1) * periodMs);
}

/** Why a subscription could not be renewed and was therefore ended. */
type RenewalFailureReason =
  | 'insufficient_balance'
  | 'role_conflict'
  | 'role_permanent'
  | 'player_not_found'
  /** The tier now maps to a panel-access or system role, which a renewal must never grant. */
  | 'role_grants_panel_access';

export interface ChargeRenewalInput {
  subscriptionId: string;
  playerId: string;
  /** The tier the subscription belongs to; recorded in the renewal's audit row. */
  tierId: string;
  roleId: string;
  price: number;
  days: number;
  /**
   * The `next_renewal_at` read when this subscription was scanned as due.
   * The charge first locks the row and requires it to still carry exactly
   * this value (not only `status = 'active'`), so of two overlapping renewal
   * passes that both scanned the same due row only one charges it: the
   * second waits for the first to commit, finds `next_renewal_at` advanced
   * and returns `not_active` before touching the ledger (#990, #204). The
   * charge's UPDATE repeats the check as a second guard.
   */
  dueAt: Date;
  /** The billing date to store once the charge succeeds. */
  nextRenewalAt: Date;
  now: Date;
  syncEvent: AdminsCfgSyncEvent;
}

export type ChargeRenewalResult =
  | { status: 'ok'; balance: number; roleExpiresAt: Date; enqueued: number }
  | { status: 'insufficient_balance'; balance: number }
  | { status: 'role_conflict' }
  | { status: 'role_permanent' }
  | { status: 'player_not_found' }
  | { status: 'role_grants_panel_access' }
  /** Cancelled between the scan and the charge — nothing was billed. */
  | { status: 'not_active' };

/**
 * Live-bus / `alert_events` payload for a subscription that could not be
 * renewed. Deliberately carried on the seeded `role_expiring` alert rule with
 * its own `event_kind` discriminator rather than a new `alert_rules.type`,
 * which would need `alert_rules_type_chk` widened.
 */
interface SubscriptionExpiredAlertPayload {
  event_kind: 'subscription_expired';
  player_id: string;
  player_name: string;
  subscription_id: string;
  tier_id: string;
  tier_name: string;
  reason: RenewalFailureReason;
  price_bonuses: number;
  /** Balance at the moment of failure; `null` when the balance was not the cause. */
  balance: number | null;
}

/** The `player.subscription.expire` audit row written with an expiry. */
export interface SubscriptionAuditEntry extends SystemAuditEntry {
  actionType: 'player.subscription.expire';
}

export interface SubscriptionRenewalDeps {
  now?: Date;
  findDueSubscriptions(now: Date): Promise<DueSubscription[]>;
  chargeRenewal(input: ChargeRenewalInput): Promise<ChargeRenewalResult>;
  /**
   * Flips the subscription to `expired` and appends `audit` in one
   * transaction, so an expiry is never committed without its audit row (a
   * later pass would not find the `expired` row to retry it). Resolves `false`
   * when the subscription was no longer active: nothing changed or was audited.
   */
  expireSubscription(
    subscriptionId: string,
    now: Date,
    audit: SubscriptionAuditEntry,
  ): Promise<boolean>;
  notifySubscriptionExpired(payload: SubscriptionExpiredAlertPayload): Promise<void>;
  diag: Pick<Diag, 'emit'>;
}

export interface SubscriptionRenewalResult {
  renewed: number;
  expired: number;
  enqueued: number;
}

/**
 * VIPSUB-5 (#171) subscription renewal pass.
 *
 * For every active subscription whose `next_renewal_at` has come due, charges
 * the snapshot price against the player's bonus balance and pushes both
 * `players.role_expires_at` forward by one period and moves `next_renewal_at`
 * to the first date on the subscription's period grid after now
 * ({@link nextRenewalAfterNow}), so a subscription overdue after an outage is
 * charged once, never once per missed period. A
 * subscription that cannot be charged — short balance, or a role collision
 * that makes the grant impossible — flips to `expired` and the player is
 * notified; its role is NOT removed here, because the already-paid period must
 * run out first, which the existing `runRoleExpiryTick` handles on schedule.
 *
 * One failing subscription never aborts the batch. Every successful renewal
 * writes its Admins.cfg outbox rows and its `player.subscription.renew` audit
 * row in the same transaction as the charge, and every expiry its
 * `player.subscription.expire` audit row in the same transaction as the status
 * flip, so a crash can never leave either without its audit entry. The
 * expiry notification runs after that commit and is not retried.
 */
export async function runSubscriptionRenewalTick(
  deps: SubscriptionRenewalDeps,
): Promise<SubscriptionRenewalResult> {
  const now = deps.now ?? new Date();
  try {
    const due = await deps.findDueSubscriptions(now);
    let renewed = 0;
    let expired = 0;
    let enqueued = 0;
    const syncEvent: AdminsCfgSyncEvent = {
      reason: 'player.role.assign',
      actor_player_id: null,
      enqueued_at: now.toISOString(),
      request_id: `role-expirer:renewals:${now.toISOString()}`,
    };

    for (const subscription of due) {
      // Every subscription is isolated: a throwing writeAuditEntry,
      // expireSubscription or notifySubscriptionExpired for one row used to
      // escape to the outer catch and abort the rest of the batch, despite
      // both this docstring and the README claiming otherwise (#991).
      try {
        const result = await deps.chargeRenewal({
          subscriptionId: subscription.id,
          playerId: subscription.playerId,
          tierId: subscription.tierId,
          roleId: subscription.roleId,
          price: subscription.priceBonuses,
          days: subscription.renewsEveryDays,
          dueAt: subscription.nextRenewalAt,
          nextRenewalAt: nextRenewalAfterNow(
            subscription.nextRenewalAt,
            subscription.renewsEveryDays,
            now,
          ),
          now,
          syncEvent,
        });

        // Cancelled while the batch was in flight (or already renewed by an
        // overlapping pass, see `dueAt`): nothing was billed and the row is
        // no longer ours to touch.
        if (result.status === 'not_active') continue;

        if (result.status === 'ok') {
          renewed += 1;
          enqueued += result.enqueued;
          continue;
        }

        const reason: RenewalFailureReason = result.status;
        // Cancelled after the charge attempt: the row did not change, so there is
        // no transition to audit and nobody to notify.
        const expiredNow = await deps.expireSubscription(subscription.id, now, {
          actor: { kind: 'system', label: 'role-expirer' },
          actorIp: null,
          actionType: 'player.subscription.expire',
          targetType: 'player',
          targetId: subscription.playerId,
          before: { status: 'active' },
          after: { status: 'expired' },
          context: {
            subscription_id: subscription.id,
            tier_id: subscription.tierId,
            reason,
            price_bonuses: subscription.priceBonuses,
            expired_at: now.toISOString(),
          },
          statusCode: 200,
        });
        if (!expiredNow) continue;
        expired += 1;
        await deps.notifySubscriptionExpired({
          event_kind: 'subscription_expired',
          player_id: subscription.playerId,
          player_name: subscription.playerName,
          subscription_id: subscription.id,
          tier_id: subscription.tierId,
          tier_name: subscription.tierName,
          reason,
          price_bonuses: subscription.priceBonuses,
          balance: result.status === 'insufficient_balance' ? result.balance : null,
        });
      } catch (err) {
        const message = errorMessage(err);
        await deps.diag.emit({
          component: 'worker-role-expirer',
          kind: 'role_expirer.renewal_failed',
          severity: 'error',
          message: `renewal of subscription ${subscription.id} failed: ${message}`,
          payload: { subscription_id: subscription.id, player_id: subscription.playerId },
        });
      }
    }

    await deps.diag.emit({
      component: 'worker-role-expirer',
      kind: 'role_expirer.renewals_ok',
      severity: 'info',
      message: `renewed ${renewed} subscription(s), expired ${expired}`,
      payload: { renewed, expired, enqueued },
    });

    return { renewed, expired, enqueued };
  } catch (err) {
    const message = errorMessage(err);
    await deps.diag.emit({
      component: 'worker-role-expirer',
      kind: 'role_expirer.renewals_failed',
      severity: 'error',
      message: `subscription renewal failed: ${message}`,
      payload: { err: message },
    });
    throw err;
  }
}

export function createSubscriptionRenewalDeps(
  db: DatabaseClient,
  redis: Pick<Redis, 'publish'>,
  opts: { batchSize?: number } = {},
): Omit<SubscriptionRenewalDeps, 'now' | 'diag'> {
  const batchSize = opts.batchSize ?? 500;
  return {
    findDueSubscriptions: (now) => findDueSubscriptions(db, now, batchSize),
    chargeRenewal: (input) => chargeRenewal(db, input),
    expireSubscription: (subscriptionId, now, audit) =>
      expireSubscription(db, subscriptionId, now, audit),
    notifySubscriptionExpired: (payload) => notifySubscriptionExpired(db, redis, payload),
  };
}

async function findDueSubscriptions(
  db: DatabaseClient,
  now: Date,
  limit: number,
): Promise<DueSubscription[]> {
  const rows = await db
    .select({
      id: vipSubscriptions.id,
      playerId: vipSubscriptions.playerId,
      playerName: players.canonicalName,
      tierId: vipSubscriptions.tierId,
      tierName: vipTiers.name,
      roleId: vipTiers.roleId,
      priceBonuses: vipSubscriptions.priceBonuses,
      renewsEveryDays: vipSubscriptions.renewsEveryDays,
      nextRenewalAt: vipSubscriptions.nextRenewalAt,
    })
    .from(vipSubscriptions)
    .innerJoin(players, eq(players.id, vipSubscriptions.playerId))
    .innerJoin(vipTiers, eq(vipTiers.id, vipSubscriptions.tierId))
    .where(and(eq(vipSubscriptions.status, 'active'), lte(vipSubscriptions.nextRenewalAt, now)))
    .orderBy(asc(vipSubscriptions.nextRenewalAt))
    .limit(limit);
  return rows;
}

/**
 * Charges one period, moves the billing date and appends the renewal's audit
 * row, atomically. First locks the subscription row and re-checks that it is
 * still `active` and still due, so a cancellation or an overlapping pass
 * racing the tick cannot be billed (the later guarded UPDATE re-checks it).
 *
 * Also re-applies the purchase-time escalation guard (`resolveTier` in
 * `apps/api/src/routes/vip-subscriptions.ts`): the role is read from the tier
 * at renewal time, and a tier re-pointed at a panel-access or system role
 * after the player subscribed must end the subscription rather than grant
 * that role (#31). `applyVipGrant` itself performs no such check.
 */
export async function chargeRenewal(
  db: DatabaseClient,
  input: ChargeRenewalInput,
): Promise<ChargeRenewalResult> {
  try {
    return await chargeRenewalTx(db, input);
  } catch (err) {
    if (err instanceof SubscriptionVanishedError) return { status: 'not_active' };
    throw err;
  }
}

async function chargeRenewalTx(
  db: DatabaseClient,
  input: ChargeRenewalInput,
): Promise<ChargeRenewalResult> {
  return db.transaction(async (tx) => {
    // Claim the subscription before charging (#204). Two overlapping passes that both scanned
    // the row serialize here: the loser waits for the winner's commit, then no longer finds the
    // row due and charges nothing. Checking only after the ledger insert let the loser hit the
    // ledger's idempotency key instead whenever both transactions started in the same
    // microsecond (`created_at` defaults to the transaction start), which surfaced as a 23505
    // error instead of `not_active`. Lock order: subscription, then player (in applyVipGrant).
    const [due] = await tx
      .select({ id: vipSubscriptions.id })
      .from(vipSubscriptions)
      .where(
        and(
          eq(vipSubscriptions.id, input.subscriptionId),
          eq(vipSubscriptions.status, 'active'),
          // Still due exactly as scanned — see the `dueAt` doc comment.
          eq(vipSubscriptions.nextRenewalAt, input.dueAt),
        ),
      )
      .for('update');
    if (!due) return { status: 'not_active' as const };

    const [role] = await tx
      .select({ panelAccess: roles.panelAccess, isSystemRole: roles.isSystemRole })
      .from(roles)
      .where(eq(roles.id, input.roleId))
      .limit(1);
    if (!role || role.panelAccess || role.isSystemRole) {
      return { status: 'role_grants_panel_access' as const };
    }

    const applied = await applyVipGrant(tx, {
      playerId: input.playerId,
      tier: { roleId: input.roleId, days: input.days, price: input.price },
      actorPlayerId: null,
      referenceType: 'vip_subscription',
      referenceId: input.subscriptionId,
      now: input.now,
    });
    if (applied.status !== 'ok') return applied;

    const updated = await tx
      .update(vipSubscriptions)
      .set({ nextRenewalAt: input.nextRenewalAt })
      .where(
        and(
          eq(vipSubscriptions.id, input.subscriptionId),
          eq(vipSubscriptions.status, 'active'),
          // Still due exactly as scanned — see the `dueAt` doc comment.
          eq(vipSubscriptions.nextRenewalAt, input.dueAt),
        ),
      )
      .returning({ id: vipSubscriptions.id });
    if (!updated[0]) {
      // Cancelled between the scan and the charge, or already renewed by an
      // overlapping pass — undo the whole period.
      throw new SubscriptionVanishedError(input.subscriptionId);
    }
    const { enqueued } = await enqueueAdminsCfgSyncForAllServers(tx, input.syncEvent);

    await appendAuditEntry(tx, {
      actor: { kind: 'system', label: 'role-expirer' },
      actorIp: null,
      actionType: 'player.subscription.renew',
      targetType: 'player',
      targetId: input.playerId,
      before: { next_renewal_at: input.dueAt.toISOString() },
      after: {
        next_renewal_at: input.nextRenewalAt.toISOString(),
        role_expires_at: applied.roleExpiresAt.toISOString(),
        bonus_balance: applied.balance,
      },
      context: {
        subscription_id: input.subscriptionId,
        tier_id: input.tierId,
        price_bonuses: input.price,
        renewed_at: input.now.toISOString(),
      },
      statusCode: 200,
    });

    return {
      status: 'ok' as const,
      balance: applied.balance,
      roleExpiresAt: applied.roleExpiresAt,
      enqueued,
    };
  });
}

/** Raised to roll back a charge for a subscription that stopped being active. */
class SubscriptionVanishedError extends Error {
  constructor(subscriptionId: string) {
    super(`subscription ${subscriptionId} is no longer active`);
    this.name = 'SubscriptionVanishedError';
  }
}

export async function expireSubscription(
  db: DatabaseClient,
  subscriptionId: string,
  now: Date,
  audit: SubscriptionAuditEntry,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(vipSubscriptions)
      .set({ status: 'expired', cancelledAt: now })
      .where(and(eq(vipSubscriptions.id, subscriptionId), eq(vipSubscriptions.status, 'active')))
      .returning({ id: vipSubscriptions.id });
    if (updated.length === 0) return false;
    await appendAuditEntry(tx, audit);
    return true;
  });
}

/**
 * Records the failure as a broadcast `alert_events` row on the seeded VIPSUB-4
 * `role_expiring` rule and pushes the matching live-bus frame. The API filters
 * `subscription_expired` frames to sockets holding `can_assign_roles`
 * (`apps/api/src/routes/live.ts`); the player themselves sees the `expired`
 * status on their self-service page.
 */
async function notifySubscriptionExpired(
  db: DatabaseClient,
  redis: Pick<Redis, 'publish'>,
  payload: SubscriptionExpiredAlertPayload,
): Promise<void> {
  await db
    .insert(alertEvents)
    .values({ ruleId: ROLE_EXPIRY_ALERT_RULE_ID, severity: 'warning', payload });
  await publishAlertFrame(redis, payload);
}
