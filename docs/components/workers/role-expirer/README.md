# worker-role-expirer

Three timed jobs around temporary panel roles and VIP subscriptions. It publishes `worker:heartbeat:role-expirer` and `role_expirer.*` diagnostic events.

## Expiry tick (every minute)

1. Finds players with `role_id IS NOT NULL` and `role_expires_at` in the past.
2. Clears `role_id`, `role_expires_at`, `role_comment`.
3. Writes `player.role.expire` audit rows as system actor `role-expirer`.
4. Revokes the players' panel sessions.
5. Inserts one `admins_cfg_sync_outbox` row per non-deleted container server (relayed by `worker-config-sync`).

## Expiry reminder tick (daily)

1. Loads `economy_settings.vip_expiry_windows_days` (default `[7, 3, 1]`).
2. Finds active grants whose `role_expires_at` falls in a window and picks the smallest crossed window per grant. A grant an active VIP subscription is about to renew is skipped (same rule as the expiry tick).
3. Claims an `expiry_notifications` row `(player, role, expires_at, window, recipient)` with `ON CONFLICT DO NOTHING`, so each window fires once; renewing re-arms the windows because `expires_at` is in the unique key.
4. On a successful claim inserts a broadcast `role_expiring` `alert_events` row (rule `Истечение VIP`) and publishes the `alert.triggered` live-bus frame, visible only to admins with `can_assign_roles`. If publishing fails, the claim and alert row are deleted so the next pass re-sends.
5. Records a pending `player` row that `worker-log-ingest` turns into a one-shot in-game `AdminWarn` on the player's next connect (disabled via `economy_settings.vip_expiry_warn_in_game`).

One failing grant is reported as `role_expirer.reminder_failed` and never stops the rest.

## Subscription renewal tick (hourly)

1. Selects `vip_subscriptions` with `status = 'active'` and `next_renewal_at <= now` (index `vip_subscriptions_due_idx`).
2. Charges the row's snapshot `price_bonuses` through `applyVipGrant` in `@squad/db`: one `bonus_transactions` `spend` row, the new balance, and `players.role_expires_at` pushed forward by `renews_every_days` from the later of now and the current expiry.
3. Moves `next_renewal_at` to the first date on the grid `due date + k * renews_every_days` (k >= 1) strictly after now. The grid is anchored on the date that was due, so billing phase survives an outage, but a subscription overdue by several periods is charged one period only. After an outage, paid coverage may run ahead of the billing date by up to a period.
4. If the balance cannot cover the price, the tier's role can no longer be granted, or the tier now maps to a panel-access or system role (`role_grants_panel_access`, the same escalation guard as a purchase), nothing is charged. The row flips to `expired` together with its `player.subscription.expire` audit row (one transaction), then a broadcast `alert_events` row (`event_kind: 'subscription_expired'`) and the `alert.triggered` frame follow. The role is not removed here: the paid period runs out and the expiry tick removes it.
5. Admins.cfg outbox rows are enqueued inside each renewal transaction, so charge and sync commit or roll back together.

A subscription cancelled between scan and charge is skipped. One failing subscription never aborts the batch.

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
