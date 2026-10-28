# worker-role-expirer

One timed job around temporary panel roles (VIP and any other role granted until a date). It publishes `worker:heartbeat:role-expirer` and `role_expirer.*` diagnostic events.

## Expiry tick (every minute)

1. Finds players with `role_id IS NOT NULL` and `role_expires_at` in the past.
2. Clears `role_id`, `role_expires_at`, `role_comment`.
3. Writes `player.role.expire` audit rows as system actor `role-expirer`.
4. Revokes the players' panel sessions.
5. Inserts one `admins_cfg_sync_outbox` row per non-deleted container server (relayed by `worker-config-sync`).

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
