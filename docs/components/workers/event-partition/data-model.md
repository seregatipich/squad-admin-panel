# worker-event-partition — Data model

## Postgres tables managed

### `events` (partitioned table)

Declared in `packages/db/src/schema/events.ts`. Partitioned by `occurred_at` (range, monthly).

Initial 12 monthly partitions (6 look-back + current + 5 look-ahead months) are bootstrapped by `packages/db/drizzle/0000_init.sql`. The look-back margin exists so fixture data in tests migrated well after this file was authored still lands in a partition that exists.

The worker keeps the current month and three months ahead present (`ensureMonthlyPartitions`, hourly) and drops any monthly partition entirely older than the 24-month retention window — a dropped partition's rows are gone, not archived elsewhere.

Since migration `0144_partition_defaults_events_player_sessions` the table also has an `events_default` DEFAULT partition. A worker outage longer than the three-month horizon therefore no longer makes inserts fail with `no partition of relation "events" found for row`: the rows are parked in DEFAULT and moved into the month's partition when the worker creates it (Postgres refuses to add a partition whose range DEFAULT still holds rows for, so the worker moves them first, see `ensureDefaultBackedMonthlyPartitions`). Rows older than the current month (the outage outlasted the horizon) and rows past the horizon stay in DEFAULT, still queryable; `events_default` is never dropped by the retention step, so a row dated before the retention window is not pruned either.

#### Partition naming convention

```
events_YYYY_MM
```

Example: `events_2026_04` covers `2026-04-01` to `2026-05-01`.

The `relname` lexicographic ordering on `events_YYYY_MM` matches calendar ordering, which is why the drop query uses `WHERE p.relname < 'events_<YYYY_MM of 24 months ago>'`.

### `diagnostic_events` (partitioned table)

Declared by migration `packages/db/drizzle/0017_diagnostic_events.sql`. Partitioned by `ts` (range, daily). Schema (id uuid, ts timestamptz, component, severity, kind, server_id, actor_steam_id64, request_id, message, payload jsonb).

Initial 25 daily partitions (yesterday + today + 23 future) are bootstrapped by the migration. The worker takes over from the next hourly tick and keeps `[-1, 0, +1, +2]` days from `current_date` present, dropping anything older than yesterday.

**UTC invariant.** Partition bounds and names are computed in UTC by the worker (via `Date.toISOString()`), and every bound is sent as an explicit-offset literal (`'2026-07-14T00:00:00Z'`, see `utcDayBound`), so the worker's DDL does not depend on the session `TimeZone`. Keep Postgres on `TimeZone = 'UTC'` anyway so the worker's UTC-derived names align with any partitions created from session-TZ-dependent SQL. Migration `0018_diagnostic_events_utc_invariant.sql` documents this contract; any non-UTC bootstrap partitions written by the original `0017` loop age out within 24h via the worker's drop-stale sweep, after which the system converges.

#### Partition naming convention

```
diagnostic_events_YYYYMMDD
```

Example: `diagnostic_events_20260428` covers `2026-04-28` to `2026-04-29`.

The `relname` lexicographic ordering on `diagnostic_events_YYYYMMDD` matches calendar ordering, which is why the drop query uses `WHERE p.relname < 'diagnostic_events_<yyyymmdd of yesterday>'`.

### `player_sessions` (partitioned table)

Monthly partitions `player_sessions_YYYY_MM` by `connected_at`, bootstrapped by migration `0024`. The worker keeps the current month and three months ahead present (`ensurePlayerSessionPartitions`); nothing is dropped. A DEFAULT partition `player_sessions_default` (migration `0143`) takes rows outside every monthly partition; the worker moves a month's rows out of it when it creates that month.

### `chat_messages`, `bonus_transactions`, `combat_events` (partitioned tables)

Monthly partitions `<name>_YYYY_MM` by `sent_at` / `created_at` / `occurred_at`, bootstrapped by migrations `0025` / `0026` / `0029`, each with a DEFAULT partition `<name>_default` (`combat_events` since `0029`, the other two since `0117_monthly_partition_defaults`, which also created the current month and three months ahead). The worker keeps the current month and three months ahead present (`ensureDefaultBackedMonthlyPartitions`), moving any rows the DEFAULT partition already holds for a new month into it; nothing is dropped. Rows outside every monthly partition (for example a chat line with a wildly wrong clock) land in DEFAULT instead of failing the insert.

## Redis keys

| Key | TTL | Description |
|---|---|---|
| `worker:heartbeat:event-partition` | 30 s | Liveness heartbeat |
