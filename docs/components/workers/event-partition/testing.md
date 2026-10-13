# worker-event-partition — Testing

## Running tests

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers exec vitest run --project event-partition
```

`test/event-partition/partition.test.ts` additionally needs `DATABASE_URL` pointed at an isolated, migrated database (it is skipped otherwise):

```bash
eval "$(bash scripts/new-test-db.sh <slug>)"
pnpm --filter @squad/workers exec vitest run test/event-partition/partition.test.ts
```

## Test files

All tests live under `apps/workers/test/event-partition/`.

### `utc-bounds.test.ts`

Unit tests with a recording `Sql` stand-in and a pinned clock (23:30 UTC on a month end). They assert that every rotator (`ensureDiagPartitions`, `ensureMonthlyPartitions`, `ensurePlayerSessionPartitions`, `ensureDefaultBackedMonthlyPartitions`) sends its partition bounds as explicit `...T00:00:00Z` timestamps, so a non-UTC session `TimeZone` cannot shift them. No database needed.

### `partition.test.ts`

Integration tests for `ensureMonthlyPartitions(sql)` against a real, migrated database (`DATABASE_URL` gated via `describe.skip` when unset — see `scripts/new-test-db.sh`).

| Test | What it verifies |
|---|---|
| Creates the next-month events partition with correct UTC month bounds | Drops the next-month partition first, runs `ensureMonthlyPartitions`, asserts it exists again in `pg_inherits` with the correct `FOR VALUES FROM/TO` bounds (via `pg_get_expr`) |
| Creates the current-month events partition if missing | Same, for the current month |
| Drops a pre-seeded partition older than the 24-month retention window | Seeds a ~40-month-old partition, runs the function, asserts it is gone |
| Keeps a pre-seeded partition that is within the 24-month retention window | Seeds a ~12-month-old partition, runs the function, asserts it survives |

### `partition-horizon.test.ts`

Integration tests for the DEFAULT partitions of `events` and `player_sessions` (migration `0143`) and the three-month horizon, through the real `runPartitionTick` against the isolated, migrated database.

| Test | What it verifies |
|---|---|
| Creates the current month and 3 months ahead (×2) | Drops the four partitions, runs the tick, asserts each exists with exact `pg_get_expr` bounds |
| Accepts a row past every partition and moves it when its month is created (×2) | Inserts a row in 2099 and one in the (dropped) horizon month: both land in `<table>_default`; after the tick the horizon-month row is in its new partition, the 2099 row stays in DEFAULT |
| Never drops `events_default` as a stale partition | Two ticks keep it |
| Gives up on a held DEFAULT partition lock instead of stalling | A transaction holds `events_default`; the rotation fails with a lock timeout in under 20 s and succeeds once the lock is released |

### `default-backed-partition.test.ts`

Integration tests for `ensureDefaultBackedMonthlyPartitions` through the real `runPartitionTick`, against the project's isolated, migrated database (issue #6).

| Test | What it verifies |
|---|---|
| Creates the current and next month `<table>` partitions with UTC month bounds (×3) | Drops both partitions of `chat_messages` / `bonus_transactions` / `combat_events`, runs the tick, asserts both exist with exact `pg_get_expr` bounds |
| Accepts a `<table>` insert for next month once the tick has run (×3) | Drops next month's partition, runs the tick, inserts a row dated next month and asserts it lands in `<table>_YYYY_MM` (before the fix: `no partition of relation … found for row`, or the DEFAULT partition for `combat_events`) |
| Moves rows parked in `combat_events_default` into the month partition it creates | A row that landed in DEFAULT is moved into the new partition; DEFAULT keeps nothing for that month |
| Never drops a partition of these tables | A seeded 5-year-old `bonus_transactions` partition survives the tick |

### `diag-partition.test.ts`

Unit tests for `ensureDiagPartitions(sql)` — covers the `diagnostic_events` rotator.

| Test | What it verifies |
|---|---|
| Creates -1..+2 day partitions and drops partitions older than 24h | Mocked `sql` records 4 `CREATE TABLE IF NOT EXISTS` and 2 `DROP TABLE IF EXISTS` calls (driven by a stub `pg_inherits` result with two stale partitions) |
| `CREATE TABLE` statements use `diagnostic_events_<YYYYMMDD>` partition naming | Each emitted statement matches `/CREATE TABLE IF NOT EXISTS diagnostic_events_\d{8} PARTITION OF diagnostic_events FOR VALUES FROM \('\d{4}-\d{2}-\d{2}'\) TO \('\d{4}-\d{2}-\d{2}'\);/` |

Imports `ensureDiagPartitions` directly from `../src/index.js` and uses an inline `Object.assign(taggedTemplateFn, { unsafe: vi.fn() })` shape that mirrors what `postgres-js` exposes. The worker is started by `runWorker` from `@squad/worker-kit`, which only starts it when the file is the entry script (it compares `realpathSync(process.argv[1])` to the resolved `import.meta.url`), so importing the file in a unit test does not start the worker.

### `contract.test.ts`

Subprocess contract tests (Redis DB 14, spawns `dist/event-partition/index.js`).

| Test | What it verifies |
|---|---|
| Publishes heartbeat within 30s of start | `worker:heartbeat:event-partition` key has TTL ≤ 30s |
| Exits 0 on SIGTERM within 5s | Graceful shutdown path |

## Coverage gaps

- `CREATE TABLE IF NOT EXISTS` idempotency when the partition already exists is exercised implicitly (every test run hits an existing current-month partition from the bootstrap migration) but has no dedicated assertion.
- End-of-month/year boundary partition naming (e.g. December → January rollover) is covered by construction (`Date.UTC` handles it) but not by a dedicated boundary test.
- Graceful recovery when Postgres is temporarily unavailable is covered at the `runPartitionTick` level (`diag-lifecycle.test.ts`, mocked `sql`) but not against a real dropped connection.
