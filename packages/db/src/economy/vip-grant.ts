import { eq } from 'drizzle-orm';
import type { DatabaseClient } from '../client.js';
import { type BonusTransactionRow, bonusTransactions } from '../schema/bonus-transactions.js';
import { players } from '../schema/players.js';

const DAY_MS = 86_400_000;

/**
 * The subset of the drizzle client this module needs. Both `app.db` and a
 * `db.transaction()` handle satisfy it structurally, so the API and the
 * worker can call the same code inside their own transaction (precedent:
 * `publishAdminsCfgSyncForAllServers`).
 */
export type VipGrantExecutor = Pick<DatabaseClient, 'select' | 'insert' | 'update'>;

/** The purchasable shape of a VIP tier, already resolved and priced. */
export interface VipGrantTier {
  /** RBAC role the tier grants. */
  roleId: string;
  /** Length of one paid period, in days. */
  days: number;
  /** Bonus-point price of one period; `0` is a valid free grant. */
  price: number;
}

/** The buyer's state, read under `FOR UPDATE` before the decision is made. */
export interface VipGrantTargetState {
  balance: number;
  roleId: string | null;
  roleExpiresAt: Date | null;
}

export type VipGrantPlan =
  | {
      status: 'ok';
      price: number;
      nextBalance: number;
      roleId: string;
      roleExpiresAt: Date;
    }
  | { status: 'insufficient_balance'; balance: number }
  | { status: 'role_conflict' }
  | { status: 'role_permanent' };

/**
 * Decides whether a VIP tier can be charged to `state` and what the resulting
 * balance and role expiry would be. Pure — no I/O — so the rules that matter
 * (balance floor, role collisions — where a timed role past its expiry counts
 * as no role, even before worker-role-expirer clears it — "extend from the
 * later of now and the current expiry") are testable without a database and are shared by the
 * privilege shop (ECON-6), self-service purchases and the subscription
 * renewal tick (VIPSUB-5).
 *
 * @param state buyer's balance and current role assignment
 * @param tier resolved tier: role, period length and price
 * @param now reference clock
 * @returns an applicable plan, or the reason the grant is refused
 */
export function planVipGrant(
  state: VipGrantTargetState,
  tier: VipGrantTier,
  now: Date,
): VipGrantPlan {
  const nextBalance = state.balance - tier.price;
  if (nextBalance < 0) return { status: 'insufficient_balance', balance: state.balance };

  // A timed role whose expiry has passed is already lapsed even while
  // worker-role-expirer has not cleared it yet (same `<= now` test it uses):
  // it neither blocks a different tier nor extends the same one.
  const lapsed = state.roleExpiresAt !== null && state.roleExpiresAt <= now;
  const heldRoleId = lapsed ? null : state.roleId;
  const sameRole = heldRoleId === tier.roleId;
  if (heldRoleId !== null && !sameRole) return { status: 'role_conflict' };
  if (sameRole && state.roleExpiresAt === null) return { status: 'role_permanent' };

  const base = sameRole && state.roleExpiresAt !== null ? state.roleExpiresAt : now;

  return {
    status: 'ok',
    price: tier.price,
    nextBalance,
    roleId: tier.roleId,
    roleExpiresAt: new Date(base.getTime() + tier.days * DAY_MS),
  };
}

/**
 * How long before a subscriber's role expires the subscription is billed (#364).
 *
 * The role-expiry tick runs every minute and the renewal tick every hour, so a
 * billing date equal to the role expiry let the role lapse — and Admins.cfg
 * drop the player — for up to an hour before each renewal. Billing this far
 * ahead (several renewal ticks, and well under the shortest one-day period)
 * keeps the renewed period contiguous: `planVipGrant` extends an unexpired role
 * from its current expiry. {@link nextRenewalAfter} preserves the lead for
 * every later period. Migration 0129 applies the same offset to subscriptions
 * created before this lead existed.
 */
export const VIP_RENEWAL_LEAD_MS = 6 * 60 * 60 * 1000;

/**
 * Advances a subscription's billing date by one period.
 *
 * Anchored on the date that was due, not on the wall clock. This is a single
 * step: `worker-role-expirer` uses its own `nextRenewalAfterNow` instead, which
 * skips the periods an outage left overdue rather than charging each of them.
 *
 * @param dueAt the `next_renewal_at` that just came due
 * @param days period length in days
 */
export function nextRenewalAfter(dueAt: Date, days: number): Date {
  return new Date(dueAt.getTime() + days * DAY_MS);
}

export interface ApplyVipGrantInput {
  playerId: string;
  tier: VipGrantTier;
  /** Ledger actor; `null` for machine-driven renewals. */
  actorPlayerId: string | null;
  /** `bonus_transactions.reference_type`, e.g. `purchase` or `vip_subscription`. */
  referenceType: string;
  /** `bonus_transactions.reference_id`, e.g. the tier id or the subscription id. */
  referenceId: string;
  now?: Date;
}

export type ApplyVipGrantResult =
  | {
      status: 'ok';
      balance: number;
      roleId: string;
      roleExpiresAt: Date;
      /** `null` for a free tier — `bonus_transactions_amount_nonzero_chk` forbids a 0 row. */
      transaction: BonusTransactionRow | null;
    }
  | { status: 'player_not_found' }
  | { status: 'insufficient_balance'; balance: number }
  | { status: 'role_conflict' }
  | { status: 'role_permanent' };

/**
 * Charges a VIP tier to a player and grants the matching timed role, inside
 * the caller's transaction.
 *
 * Locks the player row `FOR UPDATE`, applies {@link planVipGrant}, then writes
 * the `spend` ledger row and the new `bonus_balance`/`role_id`/
 * `role_expires_at` in one shot. The caller remains responsible for anything
 * outside the ledger: the tier lookup and its escalation guard, the
 * `economy_enabled` check, the Admins.cfg sync fan-out, the permission-cache
 * invalidation and the audit row.
 *
 * @param tx an open transaction (or the db handle) — see {@link VipGrantExecutor}
 * @param input target player, resolved tier and ledger reference
 * @returns the applied outcome, or the reason the grant was refused
 */
export async function applyVipGrant(
  tx: VipGrantExecutor,
  input: ApplyVipGrantInput,
): Promise<ApplyVipGrantResult> {
  const now = input.now ?? new Date();
  const locked = await tx
    .select({
      balance: players.bonusBalance,
      roleId: players.roleId,
      roleExpiresAt: players.roleExpiresAt,
    })
    .from(players)
    .where(eq(players.id, input.playerId))
    .for('update')
    .limit(1);
  const current = locked[0];
  if (!current) return { status: 'player_not_found' };

  const plan = planVipGrant(current, input.tier, now);
  if (plan.status !== 'ok') return plan;

  let transaction: BonusTransactionRow | null = null;
  if (plan.price !== 0) {
    const inserted = await tx
      .insert(bonusTransactions)
      .values({
        playerId: input.playerId,
        amount: -plan.price,
        type: 'spend',
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        actorPlayerId: input.actorPlayerId,
      })
      .returning();
    transaction = inserted[0] ?? null;
    if (!transaction) throw new Error('bonus_transactions insert returned no row');
  }

  await tx
    .update(players)
    .set({
      bonusBalance: plan.nextBalance,
      roleId: plan.roleId,
      roleExpiresAt: plan.roleExpiresAt,
      updatedAt: now,
    })
    .where(eq(players.id, input.playerId));

  return {
    status: 'ok',
    balance: plan.nextBalance,
    roleId: plan.roleId,
    roleExpiresAt: plan.roleExpiresAt,
    transaction,
  };
}
