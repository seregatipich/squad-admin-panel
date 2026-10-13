# worker-event-partition - Troubleshooting

```bash
psql $DATABASE_URL -c "\d+ events"                  # list partitions
redis-cli GET worker:heartbeat:event-partition
docker compose logs worker-event-partition --since 2m
```

- **`events` insert fails with "no partition of relation 'events' found for row":** only possible without migration `0144_partition_defaults_events_player_sessions` (no `events_default`) after the worker was down past its three-month horizon, or when Postgres rejected the DDL (look for `partition rotation tick rejected` / `event_partition.run_failed`). With the migration applied such rows park in `events_default` and are moved by the next tick. Otherwise create the partition by hand:

  ```sql
  CREATE TABLE IF NOT EXISTS events_YYYY_MM PARTITION OF events
    FOR VALUES FROM ('YYYY-MM-01 00:00:00+00') TO ('YYYY-MM+1-01 00:00:00+00');
  ```

- **Heartbeat missing from `/api/v1/health/workers`:** `REDIS_URL` is not set; add it to the worker's compose environment.
- **Fatal exit on startup:** `DATABASE_URL` is not set or Postgres is unreachable.
- **`run_failed` with SQLSTATE `55P03`:** a long-running query holds a `<name>_default` partition; the next tick retries. If it persists, find and end the blocking query.
- **`run_failed` because `<name>_default` is missing:** apply migration `0117_monthly_partition_defaults` / `0144_partition_defaults_events_player_sessions`.
