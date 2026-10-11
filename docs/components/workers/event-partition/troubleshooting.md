# worker-event-partition — Troubleshooting

## `events` inserts fail with "no partition of relation 'events' found for row"

**Cause:** Only possible on a database that has not applied migration `0143_partition_defaults_events_player_sessions` (which gave `events` a DEFAULT partition) and whose worker has been down past its three-month horizon, or whose DDL Postgres rejected (check logs for `partition rotation tick rejected` / `event_partition.run_failed`). With the migration applied such rows are stored in `events_default` and moved into the month's partition by the next tick.

**Fix:** Bootstrap partitions are created by `packages/db/drizzle/0000_init.sql`; `ensureMonthlyPartitions` (in `apps/workers/event-partition/src/index.ts`) keeps the current month and three months ahead rolling forward on every hourly tick. If the worker has been down long enough that the gap exceeds the bootstrap window, manually create the missing partition:

```sql
CREATE TABLE IF NOT EXISTS events_YYYY_MM
  PARTITION OF events
  FOR VALUES FROM ('YYYY-MM-01 00:00:00+00') TO ('YYYY-MM+1-01 00:00:00+00');
```

## Heartbeat missing from `/api/v1/health/workers`

**Cause:** `REDIS_URL` is not set.

**Fix:** Add `REDIS_URL` to the compose environment for this worker.

## Worker fatal-exits on startup

**Cause:** `DATABASE_URL` is not set or Postgres is unreachable.

```bash
docker compose logs worker-event-partition --since 2m
```

## Useful commands

```bash
# List existing partitions
psql $DATABASE_URL -c "\d+ events"

# Check worker heartbeat
redis-cli GET worker:heartbeat:event-partition
```
