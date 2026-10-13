# worker-diag-flush

Drains the `diag:queue` Redis Stream into the partitioned Postgres table `diagnostic_events` in batches. It is the durable consumer half of [`@squad/diag`](../../diag/README.md): producers (API, workers, the bridge via journald) `XADD` events, this worker reads them with `XREADGROUP` and inserts them so the diagnostic bundle can serve historical queries. Code: `apps/workers/diag-flush/` (directory name; package `@squad/worker-diag-flush`).

## Responsibilities

- Create or re-attach to consumer group `diag-flush` on `diag:queue` (`MKSTREAM`).
- Blocking `XREADGROUP` of up to `DIAG_FLUSH_BATCH_SIZE` entries (1 s `BLOCK`), parse each flat field list, one multi-row `INSERT ... ON CONFLICT (id, ts) DO NOTHING` per batch, then `XACK` and `XDEL` every entry id (valid and malformed), so a poison row never blocks the pipeline.
- Reclaim idle pending entries (`XAUTOCLAIM`) at startup and every 30 s.
- Run `journalctl -u panel-host-bridge -o json -f` and forward Go-side `DIAG_EVENT: "1"` lines into `diag:queue`, so one consumer loop drains both API/worker and bridge emits.
- Publish `worker:heartbeat:diag-flush` every 5 s (TTL 30 s).
- Drain on `SIGTERM`: stop the loop, stop journald, finish the in-flight batch, end the pg pool, quit Redis, exit 0.

Not in scope: producing events (`@squad/diag.emit`), decoding payloads or alerting, rotating partitions (`worker-event-partition`), back-pressuring producers (the producer trims `diag:queue` at `MAXLEN ~ 100000`), retrying malformed entries (logged at `warn`, acked once, no dead-letter queue).

## Dependencies

- `@squad/shared-config` (`DIAG_STREAM_KEY`, `startHeartbeat`); `@squad/diag` only as the wire-format contract (the worker re-derives the row shape and does not import it).
- `ioredis`; `postgres` (`sql.unsafe(text, args)` for variable-row INSERTs); `pino`.
- Postgres `diagnostic_events` (schema `packages/db/src/schema/diagnostic-events.ts`); the API's `/api/v1/health/workers` reads the heartbeat key.

## Basic usage

```sh
docker compose up -d worker-diag-flush
redis-cli ttl worker:heartbeat:diag-flush   # 0 < ttl <= 30
redis-cli xinfo groups diag:queue           # name=diag-flush consumers=1 pending=0
```

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md).
