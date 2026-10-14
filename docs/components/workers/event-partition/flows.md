# worker-event-partition - Flows

## Startup

1. Read `DATABASE_URL` (fatal exit if missing) and the retention windows (`loadRetentionConfig`; an invalid value stops the worker); connect Postgres (`max: 1`) and Redis if `REDIS_URL` is set.
2. Run `runPartitionTick({ sql, diag })` immediately: `ensureMonthlyPartitions` (events), `ensureDiagPartitions`, `ensurePlayerSessionPartitions` and `ensureDefaultBackedMonthlyPartitions` for each of `chat_messages`, `bonus_transactions`, `combat_events`, concurrently via `Promise.allSettled`, plus the journal retention and the opt-in monthly retention of `chat_messages`, `combat_events` and `player_sessions`; then emit `event_partition.run_ok` or `run_failed`.
3. `setInterval(runPartitionTick, 3_600_000)` and start the heartbeat.

Rotation details (create buffers, drop cutoffs, DEFAULT-move transaction) are in [api.md](./api.md) and [data-model.md](./data-model.md). The DEFAULT move normally finds DEFAULT empty for the next month, so the lock is held for milliseconds, once per table per month.

## Graceful shutdown

Stop heartbeat, `clearInterval`, `sql.end({ timeout: 5 })`, `redis.quit()`, exit 0.

## Error handling

| Scenario | Behaviour |
|---|---|
| DDL error in a rotation | Logged, isolated via `Promise.allSettled`, `event_partition.run_failed`; other rotations complete; retried next tick |
| Postgres unavailable on start | Fatal exit |
| Redis unavailable | Heartbeat skipped; worker continues |
| Parent table (`events`, `diagnostic_events`) missing | Create and drop both fail, logged at `error`; `diagnostic_events` stays unrotated until migration `0017` has run |
| `<name>_default` missing | `LOCK TABLE` fails, `run_failed`; fix by applying migration `0117_monthly_partition_defaults` or `0144_partition_defaults_events_player_sessions` |
| Long query holds `<name>_default` while a month is added | DDL gives up after 5 s (`lock_timeout`, SQLSTATE `55P03`) instead of queueing readers behind it; `run_failed`; next tick retries |
