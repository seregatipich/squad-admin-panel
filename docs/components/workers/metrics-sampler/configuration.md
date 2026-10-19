# worker-metrics-sampler - Configuration

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `REDIS_URL` | yes | - | ioredis connection string | yes |
| `BRIDGE_SOCKET` | no | `/run/panel-host-bridge/bridge.sock` with `NODE_ENV=production` (the image default), otherwise `/dev/null/panel-host-bridge-disabled.sock`, which never connects (#209) | Host bridge Unix socket | no |
| `LOG_LEVEL` | no | `info` | Pino log level | no |

Hard-coded: sample interval 15 000 ms (`SAMPLER_INTERVAL_MS` in `src/index.ts`), `host:metrics` MAXLEN 5760 (`HOST_METRICS_MAXLEN`), heartbeat 5 s / TTL 30 s, Redis memory check every 4th tick (`REDIS_MEMORY_CHECK_EVERY_TICKS`).

Compose requires `user: "0:${PANEL_GID:-987}"` (primary GID `panel`, see [README](./README.md)). Redis retry delay is `min(2000, 200 * 2^min(attempt, 6))` ms.
