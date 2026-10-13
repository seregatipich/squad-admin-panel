# worker-clan-priority-expirer - Troubleshooting

```bash
redis-cli GET worker:heartbeat:clan-priority-expirer
docker compose logs worker-clan-priority-expirer --since 10m | grep -E 'tick|failed'
```

## An expired clan still has reserved slots in Admins.cfg

```sql
SELECT id, name, priority_expires_at, priority_expiry_processed, deleted_at FROM clans WHERE name = '<clan name>';
SELECT server_id, created_at, relayed_at, applied_at, last_error, reload_outcome
FROM admins_cfg_sync_outbox WHERE payload->>'reason' = 'clan.priority.expire' ORDER BY created_at DESC LIMIT 20;
```

1. The worker is down (no heartbeat) or every tick fails: look for `clan-priority-expirer tick failed` and `clan_priority_expirer.run_failed`.
2. `priority_expiry_processed` is `true` but the sync never reached the server: check `worker-config-sync` and the `relayed_at` / `applied_at` / `last_error` columns; see [config-sync troubleshooting](../config-sync/troubleshooting.md).
3. The clan is soft-deleted: skipped.
4. The server is `runtime = 'external'` or soft-deleted: no outbox row, its Admins.cfg is not panel-managed.

## Expired clan but no audit row or outbox row

The clan had no member with `has_priority = true` at the deadline, so it was marked processed silently. Check `SELECT count(*) FROM clan_members WHERE clan_id = '<clan id>' AND has_priority;`.

## Priorities did not come back after extending the deadline

`PATCH /api/v1/clans/:id/expire` resets `priority_expiry_processed` and enqueues a sync. If the deadline was changed directly in the database the flag stays `true` and the clan is never expired again; reset it manually. `has_priority` flags are never cleared by the worker.

## Restart loop

`DATABASE_URL is required` / `REDIS_URL is required`: missing variable (exit 1). A failing first tick (Postgres unreachable, missing migration) is also fatal. An invalid `CLAN_PRIORITY_EXPIRER_INTERVAL_MS` throws `CLAN_PRIORITY_EXPIRER_INTERVAL_MS must be a positive integer, got "<value>"` at startup.
