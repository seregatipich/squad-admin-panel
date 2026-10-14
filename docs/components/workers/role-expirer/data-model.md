# Data Model

The worker owns no tables; it uses the schemas in [`packages/db/src/schema/`](../../../../packages/db/src/schema/) through `@squad/db`.

## Expiry tick

- Scan: up to 500 `players` rows ordered by `role_expires_at`. Skips the system `Owner` role (`is_system_role`) and any player with an `active` subscription whose tier `role_id` equals the player's current `role_id` and whose `next_renewal_at` is at most one day after `role_expires_at`.
- Per player, in one transaction: guarded `UPDATE players` (NULLs the three role columns; guarded by `id`, `role_id`, `role_expires_at` still matching the scan), `audit_log` insert (`action_type = 'player.role.expire'`, `actor_kind = 'system'`, `actor_system_label = 'role-expirer'`, snapshots of the three columns, `context.expired_at`), delete of the player's `sessions` (the deleted ids drive the Redis fan-out), and `admins_cfg_sync_outbox` rows (one per non-deleted `runtime = 'container'` server, via `enqueueAdminsCfgSyncForAllServers`).
- A player whose update matches no row (a renewal or edit won the race) is skipped without audit, session delete or outbox row.

## Reminder tick

- Windows come from `economy_settings.vip_expiry_windows_days` (`id = 1`), normalised to integers 1..90, deduplicated, sorted descending; falls back to `[7, 3, 1]`. Scan: up to 1000 `players` with `role_expires_at` in `(now, now + largest window]`; per grant the smallest window not smaller than the remaining time is used.
- `expiry_notifications` (`player_id`, `role_id`, `expires_at`, `window_days`, `recipient`; unique index `expiry_notifications_assignment_window_recipient_key`; CHECKs `recipient IN ('admin','player')`, `window_days` 1..90; `role_id` has no FK, so role deletion never blocks). Each grant yields up to two rows:
  - `admin`: claimed with the `alert_events` insert in one transaction (`rule_id = ROLE_EXPIRY_ALERT_RULE_ID` = `00000000-0000-7000-8000-000000000170`, `severity = 'info'`); `alert_event_id` is set on this row. Only this claim triggers the live-bus frame.
  - `player`: claimed after the admin claim; stays pending (`queued_at IS NULL`) until `worker-log-ingest` sends the in-game `AdminWarn` on the next connect and stamps `queued_at`. Recorded regardless of `vip_expiry_warn_in_game`; log-ingest reads that flag on delivery.

## Renewal tick

- Scan: `vip_subscriptions` with `status = 'active'` and `next_renewal_at <= now`, oldest first, at most 500. The tier name and `role_id` are read at renewal time; the role's `panel_access`/`is_system_role` drive the escalation guard.
- Charge (one transaction): `applyVipGrant` locks the `players` row `FOR UPDATE` and writes `bonus_balance`, `role_id`, `role_expires_at`; `bonus_transactions` insert (`amount = -price`, `type = 'spend'`, `reference_type = 'vip_subscription'`, `reference_id = <subscription id>`; skipped when the price is 0); `vip_subscriptions.next_renewal_at` moved to the next grid date (one charge however many periods are overdue), guarded by `status = 'active'` and `next_renewal_at` equal to the scanned value; outbox rows; `player.subscription.renew` audit row (`after_snapshot` has `next_renewal_at`, `role_expires_at`, `bonus_balance`).
- Failed renewal (non-`ok` status), separate non-transactional statements: `vip_subscriptions` set to `status = 'expired'`, `cancelled_at = now` (guarded by `status = 'active'`); `player.subscription.expire` audit row (`before` `{ status: 'active' }`, `after` `{ status: 'expired' }`, `context.reason`); `alert_events` insert on the same rule with `severity = 'warning'`.
- The `Истечение VIP` alert rule is seeded by migration `0092_vip_expiry_reminders.sql`. The partial unique index `vip_subscriptions_one_active_idx` allows one `active` subscription per player.

Redis keys are listed in [api.md](api.md).
