# worker-event-partition - API surface

No HTTP surface and no Redis stream output. Heartbeat `worker:heartbeat:event-partition` (every 5 s, TTL 30 s, status `idle`).

## Diagnostic events (`diag:queue`)

Via `@squad/diag`, `component: 'worker-event-partition'`. `Diag.emit` swallows Redis failures and falls back to pino, so telemetry never derails a tick.

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `event_partition.started` | `info` | After `startHeartbeat`, before the first `runPartitionTick` | `pid` |
| `event_partition.run_ok` | `info` | Hourly tick where every rotation resolved | `{}` |
| `event_partition.run_failed` | `error` | One or more rotations rejected (isolated per rotation via `Promise.allSettled`) | `failures: string[]` |
| `event_partition.stopped` | `info` | SIGTERM/SIGINT handler | `sig` |

## Exported functions

All take a `postgres-js` `Sql` (the worker uses `postgres(databaseUrl, { max: 1 })`), return `Promise<void>`, propagate any DDL/query error to the caller (`runPartitionTick` logs it and emits `run_failed`), and are idempotent.

- `ensureDiagPartitions(sql, retentionDays = 1)`: creates `diagnostic_events_<YYYYMMDD> PARTITION OF diagnostic_events` for offsets `[-1, 0, +1, +2]` (UTC days; bounds are explicit `'<yyyy-mm-dd>T00:00:00Z'` via `utcDayBound`) and `DROP TABLE IF EXISTS` for every child sorting before the name of the day `retentionDays` ago. Logs `ensured diag partition` / `dropped stale diag partition` with `partname`.
- `ensureMonthlyPartitions(sql, retentionMonths = 24)`: `events`. Runs `ensureDefaultBackedMonthlyPartitions` for key `occurred_at`, then drops every monthly child (`relname ~ '^events_[0-9]{4}_[0-9]{2}$'`, never `events_default`) sorting before `events_<YYYY_MM>` of the month `retentionMonths` before the current one (`dropExpiredMonthlyPartitions`). Logs `ensured events partition` / `dropped stale events partition`.
- `ensurePlayerSessionPartitions(sql)`: same creation for `player_sessions` (`connected_at`); nothing dropped here.
- `pruneMonthlyTable(sql, table, keyColumn, months, batchSize = 5000, now)` (`src/monthly-retention.ts`): returns `{ droppedPartitions, deletedDefaultRows }`. With `months <= 0` it does nothing. Otherwise it drops the `<table>_YYYY_MM` partitions older than the window and deletes rows older than the window's first day from `<table>_default`, `batchSize` rows per statement, until a statement deletes fewer. `runPartitionTick` calls it for `chat_messages`, `combat_events` and `player_sessions` with their opt-in windows.
- `pruneScheduledTaskRuns(sql, retentionDays = 90)` and `pruneJournalTables(sql, retention)` take their windows from `RetentionConfig`; `runPartitionTick({ sql, diag, retention })` passes the one `loadRetentionConfig()` read at startup (default `DEFAULT_RETENTION`).
- `ensureDefaultBackedMonthlyPartitions(sql, table)`: for `{ name, keyColumn }` entries of `DEFAULT_BACKED_MONTHLY_TABLES` (`chat_messages` `sent_at`, `combat_events` `occurred_at`; `bonus_transactions` left the list with the economy, #252, and was dropped by #254); the `events` and `player_sessions` steps call it with their own entries. Both strings are trusted constants interpolated into DDL. For the current and next 3 UTC months, one `DO` block (one transaction) that returns if `<name>_YYYY_MM` exists; else sets `lock_timeout` 5 s, takes `ACCESS EXCLUSIVE` on `<name>_default`, creates `<name>_YYYY_MM (LIKE <name> INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`, moves the DEFAULT partition's rows for that month into it (`DELETE ... RETURNING` then `INSERT`) and `ATTACH`es it. Rows are moved first because Postgres refuses to add a partition whose range DEFAULT still holds rows for. Fails with SQLSTATE `55P03` if a long query holds `<name>_default` (the next tick retries), and fails if `<name>_default` does not exist (migration `0117_monthly_partition_defaults` for `chat_messages`, `0144_partition_defaults_events_player_sessions` for `events`/`player_sessions`). Logs `ensured <name> partition`.
