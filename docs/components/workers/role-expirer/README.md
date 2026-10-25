# worker-role-expirer

Two timed jobs around temporary panel roles (VIP and any other role granted until a date). It publishes `worker:heartbeat:role-expirer` and `role_expirer.*` diagnostic events.

## Expiry tick (every minute)

1. Finds players with `role_id IS NOT NULL` and `role_expires_at` in the past.
2. Clears `role_id`, `role_expires_at`, `role_comment`.
3. Writes `player.role.expire` audit rows as system actor `role-expirer`.
4. Revokes the players' panel sessions.
5. Inserts one `admins_cfg_sync_outbox` row per non-deleted container server (relayed by `worker-config-sync`).

## Expiry reminder tick (daily)

1. Loads `role_expiry_settings.windows_days` (default `[7, 3, 1]`), edited at `/settings/role-expiry` through `PUT /api/v1/settings/role-expiry`.
2. Finds active grants whose `role_expires_at` falls in a window and picks the smallest crossed window per grant.
3. Claims an `expiry_notifications` row `(player, role, expires_at, window, recipient)` with `ON CONFLICT DO NOTHING`, so each window fires once; renewing re-arms the windows because `expires_at` is in the unique key.
4. On a successful claim inserts a broadcast `role_expiring` `alert_events` row (rule `Истечение VIP`) and publishes the `alert.triggered` live-bus frame, visible only to admins with `can_assign_roles`. If publishing fails, the claim and alert row are deleted so the next pass re-sends.
5. Records a pending `player` row that `worker-log-ingest` turns into a one-shot in-game `AdminWarn` on the player's next connect (disabled via `role_expiry_settings.warn_in_game`).

One failing grant is reported as `role_expirer.reminder_failed` and never stops the rest.

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
