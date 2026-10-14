import { describe, expect, it, vi } from 'vitest';
import {
  type DueSubscription,
  runSubscriptionRenewalTick,
  type SubscriptionRenewalDeps,
} from '../../src/role-expirer/renewal.js';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-07-27T12:00:00.000Z');
const PLAYER_ID = '019e0000-0000-7000-8000-000000000501';
const SUB_ID = '019e0000-0000-7000-8000-000000000601';
const ROLE_ID = '019e0000-0000-7000-8000-000000000701';

function due(overrides: Partial<DueSubscription> = {}): DueSubscription {
  return {
    id: SUB_ID,
    playerId: PLAYER_ID,
    playerName: 'VipPlayer',
    tierId: '019e0000-0000-7000-8000-000000000801',
    tierName: 'VIP',
    roleId: ROLE_ID,
    priceBonuses: 100,
    renewsEveryDays: 30,
    nextRenewalAt: new Date(NOW.getTime() - 60_000),
    ...overrides,
  };
}

function makeDeps(opts: {
  dueSubscriptions: DueSubscription[];
  charge?: SubscriptionRenewalDeps['chargeRenewal'];
}) {
  const deps = {
    now: NOW,
    findDueSubscriptions: vi.fn().mockResolvedValue(opts.dueSubscriptions),
    chargeRenewal:
      opts.charge ??
      vi.fn().mockResolvedValue({
        status: 'ok',
        balance: 400,
        roleExpiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
        enqueued: 1,
      }),
    expireSubscription: vi.fn().mockResolvedValue(true),
    notifySubscriptionExpired: vi.fn().mockResolvedValue(undefined),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
  } satisfies SubscriptionRenewalDeps;
  return deps;
}

describe('runSubscriptionRenewalTick', () => {
  it('reports a no-op run when nothing is due', async () => {
    const deps = makeDeps({ dueSubscriptions: [] });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toEqual({ renewed: 0, expired: 0, enqueued: 0 });
    expect(deps.chargeRenewal).not.toHaveBeenCalled();
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'role_expirer.renewals_ok' }),
    );
  });

  it('charges the snapshot price and advances the schedule from the due date', async () => {
    const subscription = due({ nextRenewalAt: new Date('2026-07-27T00:00:00.000Z') });
    const deps = makeDeps({ dueSubscriptions: [subscription] });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ renewed: 1, expired: 0 });
    expect(deps.chargeRenewal).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionId: SUB_ID,
        playerId: PLAYER_ID,
        roleId: ROLE_ID,
        price: 100,
        days: 30,
        nextRenewalAt: new Date('2026-08-26T00:00:00.000Z'),
      }),
    );
    expect(deps.expireSubscription).not.toHaveBeenCalled();
  });

  it.each([
    ['exactly due', 0, 30],
    ['overdue by part of a period', 0.5, 30],
    ['overdue by exactly one period', 1, 60],
    ['overdue by several periods', 3.2, 120],
  ])(
    'charges once when %s and lands on the first grid date after now',
    async (_label, overduePeriods, gridDays) => {
      const dueAt = new Date(NOW.getTime() - overduePeriods * 30 * DAY_MS);
      const deps = makeDeps({ dueSubscriptions: [due({ nextRenewalAt: dueAt })] });

      const result = await runSubscriptionRenewalTick(deps);

      expect(result).toMatchObject({ renewed: 1, expired: 0 });
      expect(deps.chargeRenewal).toHaveBeenCalledTimes(1);
      const { nextRenewalAt } = vi.mocked(deps.chargeRenewal).mock.calls[0]?.[0] ?? {};
      expect(nextRenewalAt).toEqual(new Date(dueAt.getTime() + gridDays * DAY_MS));
      expect(nextRenewalAt?.getTime()).toBeGreaterThan(NOW.getTime());
      expect(nextRenewalAt?.getTime() - NOW.getTime()).toBeLessThanOrEqual(30 * DAY_MS);
    },
  );

  it('keeps an overdue subscription on its original period grid', async () => {
    const dueAt = new Date('2026-05-01T06:00:00.000Z');
    const deps = makeDeps({
      dueSubscriptions: [due({ nextRenewalAt: dueAt, renewsEveryDays: 7 })],
    });

    await runSubscriptionRenewalTick(deps);

    const { nextRenewalAt } = vi.mocked(deps.chargeRenewal).mock.calls[0]?.[0] ?? {};
    expect(nextRenewalAt).toEqual(new Date('2026-07-31T06:00:00.000Z'));
  });

  it('still expires an overdue subscription whose balance is short, without touching the schedule', async () => {
    const deps = makeDeps({
      dueSubscriptions: [due({ nextRenewalAt: new Date(NOW.getTime() - 95 * DAY_MS) })],
      charge: vi.fn().mockResolvedValue({ status: 'insufficient_balance', balance: 3 }),
    });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ renewed: 0, expired: 1 });
    expect(deps.expireSubscription).toHaveBeenCalledTimes(1);
    expect(deps.notifySubscriptionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'insufficient_balance', balance: 3 }),
    );
  });

  it('hands the tier to the charge, which audits the renewal in its own transaction (#991, #992)', async () => {
    const deps = makeDeps({ dueSubscriptions: [due(), due({ id: 'sub-2' })] });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ renewed: 2, enqueued: 2 });
    expect(deps.chargeRenewal).toHaveBeenCalledWith(
      expect.objectContaining({ playerId: PLAYER_ID, tierId: expect.any(String) }),
    );
    expect(deps.expireSubscription).not.toHaveBeenCalled();
  });

  it('expires the subscription and notifies the player when the balance is short', async () => {
    const charge = vi.fn().mockResolvedValue({ status: 'insufficient_balance', balance: 10 });
    const deps = makeDeps({ dueSubscriptions: [due()], charge });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ renewed: 0, expired: 1 });
    expect(deps.expireSubscription).toHaveBeenCalledWith(
      SUB_ID,
      NOW,
      expect.objectContaining({
        actionType: 'player.subscription.expire',
        context: expect.objectContaining({ reason: 'insufficient_balance' }),
      }),
    );
    expect(deps.notifySubscriptionExpired).toHaveBeenCalledWith(
      expect.objectContaining({
        event_kind: 'subscription_expired',
        player_id: PLAYER_ID,
        player_name: 'VipPlayer',
        subscription_id: SUB_ID,
        reason: 'insufficient_balance',
        price_bonuses: 100,
        balance: 10,
      }),
    );
  });

  it('skips the audit row and the alert when the subscription was cancelled before expiry', async () => {
    const charge = vi.fn().mockResolvedValue({ status: 'insufficient_balance', balance: 10 });
    const deps = makeDeps({ dueSubscriptions: [due()], charge });
    deps.expireSubscription.mockResolvedValue(false);

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ renewed: 0, expired: 0 });
    expect(deps.notifySubscriptionExpired).not.toHaveBeenCalled();
  });

  it('expires the subscription when the tier role can no longer be granted', async () => {
    const charge = vi.fn().mockResolvedValue({ status: 'role_conflict' });
    const deps = makeDeps({ dueSubscriptions: [due()], charge });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ renewed: 0, expired: 1 });
    expect(deps.notifySubscriptionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'role_conflict' }),
    );
  });

  it('keeps renewing the rest of the batch when one subscription fails', async () => {
    const charge = vi
      .fn()
      .mockResolvedValueOnce({ status: 'insufficient_balance', balance: 0 })
      .mockResolvedValue({
        status: 'ok',
        balance: 400,
        roleExpiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
        enqueued: 1,
      });
    const deps = makeDeps({
      dueSubscriptions: [due(), due({ id: 'sub-2', playerId: 'player-2' })],
      charge,
    });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ renewed: 1, expired: 1 });
  });

  it('passes the scanned due date through as dueAt, for the charge to re-check (#990)', async () => {
    const scannedAt = new Date('2026-07-27T00:00:00.000Z');
    const subscription = due({ nextRenewalAt: scannedAt });
    const deps = makeDeps({ dueSubscriptions: [subscription] });

    await runSubscriptionRenewalTick(deps);

    expect(deps.chargeRenewal).toHaveBeenCalledWith(expect.objectContaining({ dueAt: scannedAt }));
  });

  it('does not abort the batch when the expiry and its audit fail for one subscription (#991)', async () => {
    const charge = vi.fn().mockResolvedValue({ status: 'insufficient_balance', balance: 0 });
    const deps = makeDeps({
      dueSubscriptions: [due(), due({ id: 'sub-2', playerId: 'player-2' })],
      charge,
    });
    deps.expireSubscription = vi
      .fn()
      .mockRejectedValueOnce(new Error('audit_log write failed'))
      .mockResolvedValue(true);

    const result = await runSubscriptionRenewalTick(deps);

    // The first subscription's expiry rolled back with its audit; the second is still processed.
    expect(result).toMatchObject({ expired: 1 });
    expect(deps.notifySubscriptionExpired).toHaveBeenCalledOnce();
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'role_expirer.renewal_failed' }),
    );
  });

  it('does not abort the batch when notifySubscriptionExpired throws for one subscription (#991)', async () => {
    const charge = vi.fn().mockResolvedValue({ status: 'insufficient_balance', balance: 0 });
    const deps = makeDeps({
      dueSubscriptions: [due(), due({ id: 'sub-2', playerId: 'player-2' })],
      charge,
    });
    deps.notifySubscriptionExpired = vi
      .fn()
      .mockRejectedValueOnce(new Error('redis publish failed'))
      .mockResolvedValue(undefined);

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toMatchObject({ expired: 2 });
    expect(deps.expireSubscription).toHaveBeenCalledTimes(2);
  });

  it('skips a subscription cancelled between the scan and the charge', async () => {
    const charge = vi.fn().mockResolvedValue({ status: 'not_active' });
    const deps = makeDeps({ dueSubscriptions: [due()], charge });

    const result = await runSubscriptionRenewalTick(deps);

    expect(result).toEqual({ renewed: 0, expired: 0, enqueued: 0 });
    expect(deps.expireSubscription).not.toHaveBeenCalled();
    expect(deps.notifySubscriptionExpired).not.toHaveBeenCalled();
  });

  it('emits a failure diag event and rethrows when the scan itself fails', async () => {
    const deps = makeDeps({ dueSubscriptions: [] });
    deps.findDueSubscriptions = vi.fn().mockRejectedValue(new Error('db down'));

    await expect(runSubscriptionRenewalTick(deps)).rejects.toThrow('db down');
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'role_expirer.renewals_failed',
        severity: 'error',
      }),
    );
  });
});
