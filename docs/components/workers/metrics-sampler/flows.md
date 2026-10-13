# worker-metrics-sampler - Flows

## Startup

Requires `REDIS_URL` (fatal if missing); connects Redis, creates `BridgeClient`, starts the heartbeat, then `runSampler({ bridge, redis, log })`.

## Sample loop (every 15 s, first run immediately)

1. `bridge.hostMetrics()`, `packHostMetrics`, `XADD host:metrics MAXLEN ~ 5760 * v <json>`.
2. On bridge failure: `log.warn('metrics sample failed: ...')` and retry on the next tick forever. `BridgeClient` reconnects by itself.

## Container metrics (every 2nd tick, about 30 s)

For servers whose RCON supervisor is connected or connecting (`rcon:status:<id>`):

1. `getRunningServerIds` lists them from Redis.
2. `bridge.containerStatsBatch({ names })` samples all of them with one `docker stats --no-stream` fork (at most 64 names per call). One fork per server would overrun the 30 s cadence from about 15 servers on.
3. Per found container, `XADD container:metrics:<id> MAXLEN ~ 2880` with `{ cpu_percent, mem_bytes, mem_limit_bytes, mem_percent, pids, timestamp, tickrate }` and renew the stream TTL.

A failed batch is logged at `debug` and skipped. `GET /api/v1/servers/:id` serves container numbers from the newest entry when it is at most 45 s old, belongs to the container's current run and carries `mem_limit_bytes`; otherwise it asks the bridge for a live sample.

## Shutdown (SIGTERM/SIGINT)

`stopSampler()`, `stopHeartbeat()`, `redis.quit()`, `bridge.close()`, `process.exit(0)`.
