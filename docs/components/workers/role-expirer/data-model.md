# Data Model

The worker owns no tables; it uses the schemas in [`packages/db/src/schema/`](../../../../packages/db/src/schema/) through `@squad/db`.

## Expiry tick

- Scan: up to 500 `players` rows ordered by `role_expires_at`. Skips the system `Owner` role (`is_system_role`).
- Per player, in one transaction: guarded `UPDATE players` (NULLs the three role columns; guarded by `id`, `role_id`, `role_expires_at` still matching the scan), `audit_log` insert (`action_type = 'player.role.expire'`, `actor_kind = 'system'`, `actor_system_label = 'role-expirer'`, snapshots of the three columns, `context.expired_at`), delete of the player's `sessions` (the deleted ids drive the Redis fan-out), and `admins_cfg_sync_outbox` rows (one per non-deleted `runtime = 'container'` server, via `enqueueAdminsCfgSyncForAllServers`).
- A player whose update matches no row (an operator's renewal or edit won the race) is skipped without audit, session delete or outbox row.

Redis keys are listed in [api.md](api.md).
