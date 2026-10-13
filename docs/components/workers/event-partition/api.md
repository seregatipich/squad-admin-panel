# worker-event-partition — API surface

No HTTP surface and no Redis stream output.

## Heartbeat key: `worker:heartbeat:event-partition`

Published every 5 s (default interval), TTL 30 s.

`status` field: `"idle"`.

## Diagnostic events (`diag:queue` Redis Stream)

The worker emits structured `DiagEvent`s via `@squad/diag` (`createDiag({ redis, log })` constructed once at startup). All kinds carry `component: 'worker-event-partition'`. Each emit is `await`ed but never thrown — `Diag.emit` swallows Redis failures and falls back to pino, so telemetry never derails the rotation tick.

| Kind | Severity | Trigger | Payload fields |
|---|---|---|---|
| `event_partition.started` | `info` | Right after `startHeartbeat`, before the first `runPartitionTick` | `pid: number` |
| `event_partition.run_ok` | `info` | A successful hourly tick (every rotation resolved: `events`, `diagnostic_events`, `player_sessions`, `chat_messages`, `bonus_transactions`, `combat_events`). | `{}` |
| `event_partition.run_failed` | `error` | One or more sub-rotations rejected. The tick still continues — failures are isolated per-rotation via `Promise.allSettled`. | `failures: string[]` (the rejected error messages) |
| `event_partition.stopped` | `info` | Inside the SIGTERM/SIGINT handler before `process.exit(0)`. | `sig: 'SIGTERM' \| 'SIGINT'` |

## Exported functions

### `ensureDiagPartitions(sql: postgres.Sql): Promise<void>`

Idempotent rotator for the `diagnostic_events` daily partitions.

- **Input**: a `postgres-js` `Sql` instance (the worker passes its own `postgres(databaseUrl, { max: 1 })` connection).
- **Output**: `Promise<void>`.
- **Side effects on Postgres**:
  - Issues four `CREATE TABLE IF NOT EXISTS diagnostic_events_<YYYYMMDD> PARTITION OF diagnostic_events FOR VALUES FROM ('<from>') TO ('<from + 1 day>');` for offsets `[-1, 0, +1, +2]` from today (UTC days; bounds are explicit `'<yyyy-mm-dd>T00:00:00Z'` timestamps built by `utcDayBound`).
  - Issues `DROP TABLE IF EXISTS diagnostic_events_<YYYYMMDD>;` for every child of `diagnostic_events` whose `relname` sorts strictly before yesterday's `diagnostic_events_<YYYYMMDD>` (24h retention).
- **Side effects on logs**: one `info` line per CREATE (`ensured diag partition`) and one per DROP (`dropped stale diag partition`), each with a `partname` field.
- **Errors**: any DDL error or query error propagates to the caller. The worker's hourly `tick()` logs and continues.

Example call from a unit test under `apps/workers/test/event-partition/`:

```ts
import { ensureDiagPartitions } from '../../src/event-partition/index.js';
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL!);
await ensureDiagPartitions(sql);
```

### `ensureMonthlyPartitions(sql: postgres.Sql): Promise<void>`

Idempotent rotator for the `events` monthly partitions. Mirrors `ensureDiagPartitions` exactly — no pg_partman.

- **Input**: a `postgres-js` `Sql` instance (the worker passes its own `postgres(databaseUrl, { max: 1 })` connection).
- **Output**: `Promise<void>`.
- **Side effects on Postgres**:
  - Runs `ensureDefaultBackedMonthlyPartitions` for `events` (key `occurred_at`): for the current month and `MONTHS_AHEAD` (3) months ahead (UTC, computed via `Date.UTC`) it creates a missing `events_YYYY_MM`, moving the rows `events_default` holds for that month into it, and attaches it.
  - Issues `DROP TABLE IF EXISTS events_YYYY_MM;` for every monthly child of `events` (`relname ~ '^events_[0-9]{4}_[0-9]{2}$'`, so never `events_default`) whose `relname` sorts strictly before `events_<YYYY_MM>` for `date_trunc('month', now()) - interval '24 months'` (24-month retention).
- **Side effects on logs**: one `info` line per CREATE (`ensured events partition`) and one per DROP (`dropped stale events partition`), each with a `partname` field.
- **Errors**: any DDL error or query error propagates to the caller. The worker's hourly `runPartitionTick` logs and continues (see `event_partition.run_failed` above).

Example call from a unit test under `apps/workers/test/event-partition/`:

```ts
import { ensureMonthlyPartitions } from '../../src/event-partition/index.js';
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL!);
await ensureMonthlyPartitions(sql);
```

### `ensureDefaultBackedMonthlyPartitions(sql: postgres.Sql, table: DefaultBackedMonthlyTable): Promise<void>`

Rotator for the monthly tables that have a `<name>_default` DEFAULT partition — the entries of the exported `DEFAULT_BACKED_MONTHLY_TABLES`: `chat_messages` (`sent_at`), `bonus_transactions` (`created_at`) and `combat_events` (`occurred_at`). Added for issue #6. `ensureMonthlyPartitions` (`events`) and `ensurePlayerSessionPartitions` (`player_sessions`) call it with their own entries.

- **Input**: a `postgres-js` `Sql` instance and a `{ name, keyColumn }` entry; both strings are trusted constants interpolated into DDL.
- **Output**: `Promise<void>`.
- **Side effects on Postgres**: for the current and the next `MONTHS_AHEAD` (3) UTC months, one `DO` block (one transaction) that returns immediately if `<name>_YYYY_MM` exists; otherwise it sets `lock_timeout` to 5 s for the block, takes an `ACCESS EXCLUSIVE` lock on `<name>_default`, creates `<name>_YYYY_MM (LIKE <name> INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`, moves the DEFAULT partition's rows for that month into it (`DELETE … RETURNING` → `INSERT`) and `ATTACH`es it. Postgres refuses to add a partition whose range the DEFAULT partition still holds rows for, which is why rows are moved first. Nothing is dropped.
- **Side effects on logs**: one `info` line per month (`ensured <name> partition`) with a `partname` field.
- **Errors**: any DDL error propagates to the caller; `runPartitionTick` logs it and emits `event_partition.run_failed`. The block fails with a lock timeout (SQLSTATE `55P03`) if a long-running query holds `<name>_default`, instead of stalling every reader of the parent; the next hourly tick retries. It fails if `<name>_default` does not exist — migration `0117_monthly_partition_defaults` creates it for `chat_messages` and `bonus_transactions`, `0144_partition_defaults_events_player_sessions` for `events` and `player_sessions`.

No data is returned to callers. The DDL is idempotent (`IF NOT EXISTS` / `IF EXISTS` / an existence check).
