# worker-metrics-sampler

Polls the host bridge every 15 s and appends a packed 8-integer host sample to the `host:metrics` Redis Stream; every second tick it also samples per-container CPU and memory. The API reads these streams for the 24-hour host metrics history and for server container numbers. The worker writes nothing to Postgres and does not decode or aggregate metrics.

## Responsibilities

- `bridge.hostMetrics()` every 15 s, packed with `packHostMetrics`, then `XADD host:metrics MAXLEN ~ 5760 * v <json>`.
- Container metrics every 2nd tick (see [flows.md](./flows.md)).
- Redis memory watch every 4th tick, wired by the entry point (`redis.memory.high` diag event, see [api.md](./api.md)).
- Heartbeat `worker:heartbeat:metrics-sampler` every 5 s. Samples log at `debug`, bridge failures at `warn`.

## Code

`apps/workers/src/metrics-sampler/`: `index.ts` (`runWorker` spec: the 15 s sampling tick, the bridge, the shutdown watchdog), `sampler.ts` (`createSampler`, the pass the runner repeats), `redis-memory.ts`. The started/stopped diag events come from the runner. Tests in `test/metrics-sampler/`.

Uses `@squad/bridge-client`, `@squad/shared-config` (`HOST_METRICS_STREAM`, `HOST_METRICS_MAXLEN`, `packHostMetrics`) and `ioredis`.

## Bridge socket requirement

Runs as `user: "0:${PANEL_GID:-987}"` in `compose.yml`. `group_add: panel` does not work: the bridge's `SO_PEERCRED` check sees only the peer's primary GID.

## Consumers

API `GET /api/v1/host/metrics/history` (`XRANGE host:metrics`) and `GET /api/v1/servers/:id`.

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
