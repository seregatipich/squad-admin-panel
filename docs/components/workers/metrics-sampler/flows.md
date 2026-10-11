# worker-metrics-sampler — Flows

## Startup

1. Read `REDIS_URL` from environment; fatal-exit if missing.
2. Connect to Redis.
3. Create `BridgeClient` (socket path from `BRIDGE_SOCKET` or `/run/panel-host-bridge/bridge.sock`).
4. Start heartbeat (`worker:heartbeat:metrics-sampler`, every 5 s).
5. Call `runSampler({ bridge, redis, log })`.

## Sample loop (every 15 s)

`runSampler` fires immediately on start and then on every 15 s interval.

For each tick:

1. `bridge.hostMetrics()` → `HostMetrics` struct.
2. `packHostMetrics(m)` → `number[]` of 8 integers.
3. `redis.xadd('host:metrics', 'MAXLEN', '~', '5760', '*', 'v', JSON.stringify(v))`.
4. `log.debug({ v }, 'metrics sample stored')`.

On bridge failure:

- `log.warn({ err }, 'metrics sample failed: …')`.
- Continue; next tick will retry.

The sampler never stops retrying after errors. Bridge reconnection is handled by `BridgeClient` automatically.

## Container metrics (every 2nd tick, about 30 s)

On every second tick the sampler also records per-container CPU and memory for the servers whose RCON supervisor is connected or connecting (`rcon:status:<id>`):

1. `getRunningServerIds` lists them from Redis.
2. `bridge.containerStatsBatch({ names })` samples all of them with **one** `docker stats --no-stream` fork (at most 64 names per call; larger fleets use several). One fork per server would take about two seconds each and overrun the 30 s cadence from about 15 servers on.
3. For every container found, `XADD container:metrics:<id> MAXLEN ~ 2880` with `{ cpu_percent, mem_bytes, mem_limit_bytes, mem_percent, pids, timestamp, tickrate }` and the stream TTL is renewed.

A failed batch is logged at `debug` and skipped until the next pass. `GET /api/v1/servers/:id` serves its container numbers from the newest entry when it is at most 45 s old, belongs to the container's current run and carries `mem_limit_bytes`; otherwise it asks the bridge for a live sample.

## Graceful shutdown (SIGTERM / SIGINT)

1. `stopSampler()` — clears the interval timer.
2. `stopHeartbeat()`.
3. `redis.quit()`.
4. `bridge.close()`.
5. `process.exit(0)`.
