# worker-audit-archiver - Configuration

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `REDIS_URL` | no | - | ioredis connection string. If unset the heartbeat is not published. | yes |
| `LOG_LEVEL` | no | `info` | Pino log level | no |

No `DATABASE_URL` is consumed by the stub. Heartbeat: 5 s interval, 30 s TTL (defaults of `@squad/worker-kit`).
