# worker-event-partition - Data model

## Partitioned tables managed

Partition names sort lexicographically in calendar order, which is why the drop queries compare `relname < '<cutoff name>'`.

### `events`

Declared in `packages/db/src/schema/events.ts`; range-partitioned monthly by `occurred_at` as `events_YYYY_MM` (e.g. `events_2026_04` covers 2026-04-01 to 2026-05-01). `0000_init.sql` bootstraps 12 months (6 back, current, 5 ahead). The worker keeps the current month plus three ahead and drops monthly partitions older than 24 months.

`events_default` (migration `0144`) means a worker outage longer than the horizon no longer fails inserts with `no partition of relation "events" found for row`: rows park in DEFAULT and are moved into the month's partition when the worker creates it. Rows older than the current month or past the horizon stay in DEFAULT, still queryable; DEFAULT is never dropped, so such rows are not pruned.

### `diagnostic_events`

Migration `packages/db/drizzle/0017_diagnostic_events.sql`; range-partitioned daily by `ts` as `diagnostic_events_YYYYMMDD`. 25 daily partitions are bootstrapped by the migration; the worker then keeps `[-1, 0, +1, +2]` days and drops older ones. Why that window: `-1` absorbs late `worker-diag-flush` entries XADDed before midnight; `0` is the live insert path; `+1` makes the midnight UTC rollover seamless; `+2` is a safety buffer if the worker misses ticks.

There is deliberately no DEFAULT partition: day partitions are dropped after 24 h, so a parked row would never be pruned and would block creating its day.

**UTC invariant.** Names and bounds are computed in UTC and sent as explicit-offset literals (`'2026-07-14T00:00:00Z'`, `utcDayBound`), so the DDL does not depend on session `TimeZone`. Keep Postgres on `TimeZone = 'UTC'` anyway (migration `0018_diagnostic_events_utc_invariant.sql`).

### `player_sessions`

Monthly `player_sessions_YYYY_MM` by `connected_at` (migration `0024`) plus `player_sessions_default` (migration `0143`). Current + 3 months ahead kept. Nothing is dropped unless `PLAYER_SESSIONS_RETENTION_MONTHS` is set (then monthly partitions older than the window are dropped whole, and expired DEFAULT rows are deleted in batches).

### `chat_messages`, `combat_events`

`chat_messages` and `combat_events` are pruned like `player_sessions` when `CHAT_MESSAGES_RETENTION_MONTHS` / `COMBAT_EVENTS_RETENTION_MONTHS` is set. `bonus_transactions` is no longer rotated (#252): nothing writes it, and a rollback's inserts land in `bonus_transactions_default`.

Monthly `<name>_YYYY_MM` by `sent_at` / `created_at` / `occurred_at` (migrations `0025` / `0026` / `0029`), each with `<name>_default` (`combat_events` since `0029`, the others since `0117_monthly_partition_defaults`). Current + 3 months kept, DEFAULT rows for a new month moved in; nothing dropped by default (see above). A row outside every monthly partition (e.g. a wildly wrong clock) lands in DEFAULT instead of failing the insert.

## Redis keys

| Key | TTL | Description |
|---|---|---|
| `worker:heartbeat:event-partition` | 30 s | Liveness heartbeat |
