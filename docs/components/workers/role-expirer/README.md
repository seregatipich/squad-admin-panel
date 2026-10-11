# worker-role-expirer

`worker-role-expirer` removes temporary panel roles after `players.role_expires_at`
passes. Each tick:

1. Finds players with `role_id IS NOT NULL` and expired `role_expires_at`.
2. Clears `role_id`, `role_expires_at`, and `role_comment`.
3. Writes `player.role.expire` audit rows as system actor `role-expirer`.
4. Revokes panel sessions for affected players.
5. Inserts one `admins_cfg_sync_outbox` row per non-deleted container server
   (relayed by `worker-config-sync`).

A second, daily reminder job (VIPSUB-4, #170) warns about upcoming expiries
before the main tick removes them. Each reminder tick:

1. Loads the reminder windows from `economy_settings.vip_expiry_windows_days`
   (default `[7, 3, 1]` days).
2. Finds active grants whose `role_expires_at` falls inside a window and picks
   the smallest crossed window per grant. A grant an active VIP subscription
   is about to renew is skipped, with the same rule the expiry tick uses.
3. Claims a `(player, role, expires_at, window, recipient)` row in
   `expiry_notifications` (`ON CONFLICT DO NOTHING`) so each window fires at
   most once; renewing a grant re-arms the windows because `expires_at` is
   part of the unique key.
4. On a successful claim, inserts one broadcast `role_expiring` `alert_events`
   row (rule `Истечение VIP` (VIP expiry), seeded by migration 0092) and publishes the
   matching `alert.triggered` live-bus frame — visible only to admins with
   `can_assign_roles`. When the frame cannot be published the claim and its
   `alert_events` row are deleted again, so the next pass re-sends the
   reminder.
5. Records a pending `player` row that worker-log-ingest turns into a one-shot
   in-game `AdminWarn` on the player's next connect (disabled via
   `economy_settings.vip_expiry_warn_in_game`).

One failing grant is reported as `role_expirer.reminder_failed` and never stops
the grants after it.

A third, hourly job (VIPSUB-5, #171) bills recurring VIP subscriptions. Each
renewal tick:

1. Selects `vip_subscriptions` rows with `status = 'active'` and
   `next_renewal_at <= now` (index `vip_subscriptions_due_idx`).
2. For each, charges the row's **snapshot** `price_bonuses` via the shared
   `applyVipGrant` helper in `@squad/db`: one `bonus_transactions` `spend` row,
   the new balance, and `players.role_expires_at` pushed forward by
   `renews_every_days` from the later of now and the current expiry.
3. Moves `next_renewal_at` to the first date on the subscription's period grid
   (`due date + k * renews_every_days`, k >= 1) that lies strictly after now. The
   grid is anchored on the date that was due, not on the wall clock, so the
   billing phase (including the renewal lead) survives an outage, but a
   subscription that is overdue by several periods is charged **one** period only:
   the missed periods are never billed one per hourly pass. Because the next
   date can fall up to one period after now, the player's paid coverage may run
   ahead of the billing date by up to a period after an outage.
4. If the balance cannot cover the price, the tier's role can no longer be
   granted, or the tier now maps to a panel-access or system role (reason
   `role_grants_panel_access` — the same escalation guard as a purchase, #31),
   charges nothing and flips the row to `expired` together with its
   `player.subscription.expire` audit row (one transaction), then records a broadcast `alert_events` row on the seeded
   `role_expiring` rule with `event_kind: 'subscription_expired'`, and publishes
   the matching `alert.triggered` live-bus frame. The role itself is **not**
   removed here — the already-paid period runs out first and the main tick
   removes it on schedule.
5. Enqueues the Admins.cfg sync outbox rows (one per panel-hosted server) inside each renewal transaction, so a charge and its sync are committed or rolled back together.

A subscription cancelled between the scan and the charge is skipped and nothing
is billed. One failing subscription never aborts the batch.

The worker publishes `worker:heartbeat:role-expirer` and `role_expirer.*`
diagnostic events (including `role_expirer.reminders_ok` /
`role_expirer.reminders_failed` for the reminder job and
`role_expirer.renewals_ok` / `role_expirer.renewals_failed` for the renewal
job).
