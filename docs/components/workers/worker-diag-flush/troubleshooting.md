# worker-diag-flush — Troubleshooting

## Heartbeat key missing or expired

`GET /api/v1/health/workers` reports `diag-flush` missing, or `redis-cli ttl worker:heartbeat:diag-flush` is `-2`. Causes: container not running, crash loop, Redis unreachable, or a wedged loop (the heartbeat is gated on loop progress).

```sh
docker compose ps worker-diag-flush
docker compose logs worker-diag-flush --since 5m
```

Stopped: `docker compose up -d worker-diag-flush`. Restarting: read the fatal line (commonly `DATABASE_URL is required`; check `.env` and recreate the container).

## Heartbeat status `degraded (journald forwarder down)`

The `journalctl` child exited or failed to spawn; bridge diag events are no longer forwarded while API/worker events still flow. Restart the container. If `journalctl spawn failed` appears, the image lacks `systemd` (built only for `WORKER=diag-flush`). If the forwarder runs but nothing arrives, check `JOURNAL_GID` and the journal mounts ([configuration.md](configuration.md#compose)).

## Pending entries climb

`redis-cli xlen diag:queue` only grows and `xinfo groups diag:queue` shows large `pending`.

```sh
redis-cli xpending diag:queue diag-flush
docker compose logs worker-diag-flush --since 5m | grep -E "flush iteration failed|fatal"
```

- Postgres failing: a row rejected for its own data (bad severity, missing partition, deleted server) is dropped and logged as `diag entry rejected by Postgres` and never holds back its batch; patch the producer if it recurs. `relation "diagnostic_events" does not exist` means the migrator did not run: `docker compose run --rm migrator`.
- Dead consumer: nothing to do, the reclaim sweep takes over entries idle over 60 s. If `pending` stays high, the logs show why their flush keeps failing.

## `flush iteration failed` then recovery

A transient Postgres or Redis error; the 1 s back-off and reclaim handle it. More than about one per minute or sustained errors point at the network between compose services or at the databases.

## Slow INSERTs

Heartbeat TTL drops below 20 s or `pg_stat_activity` shows long `INSERT INTO diagnostic_events`. Check index sizes and `last_autovacuum` (`VACUUM ANALYZE diagnostic_events`), lower `DIAG_FLUSH_BATCH_SIZE`, and confirm `worker-event-partition` is alive (without rotation the table grows unbounded).

## Duplicate ids in Postgres

Should be impossible: the `(id, ts)` primary key and `ON CONFLICT DO NOTHING` prevent it. Two rows with the same `id` and different `ts` mean a producer is reusing ids; find it with `SELECT id, ts, component FROM diagnostic_events WHERE id = '<id>' ORDER BY ts`.

## Useful commands

```sh
redis-cli xinfo groups diag:queue
redis-cli xpending diag:queue diag-flush 10
psql -d admin -c "SELECT ts, component, severity, kind, message FROM diagnostic_events ORDER BY ts DESC LIMIT 20;"
```
