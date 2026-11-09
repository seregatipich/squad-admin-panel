# worker-clan-priority-expirer - Configuration

## Environment variables

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | - | PostgreSQL connection string. Missing is fatal (`DATABASE_URL is required`, exit 1). | yes |
| `REDIS_URL` | yes | - | Redis connection string (heartbeat and `diag:queue`). Missing is fatal. | yes |
| `CLAN_PRIORITY_EXPIRER_INTERVAL_MS` | no | `60000` | Tick interval in ms, parsed by `positiveIntEnv` in `src/index.ts`. Blank falls back to the default; a non-positive-integer value throws at module load, so the worker fails at startup instead of ticking every millisecond. | no |
| `LOG_LEVEL` | no | `info` | Pino log level (`createWorkerLog`). Neither compose file passes it to this service. | no |

`infrastructure/docker/compose.yml` and `infrastructure/docker/compose.stand.yml` pass `DATABASE_URL_FILE`, `REDIS_URL_FILE` ([Docker secrets](../../../operations/environment-variables.md#docker-secrets)) and `CLAN_PRIORITY_EXPIRER_INTERVAL_MS`, and run the workers image (`infrastructure/docker/worker.Dockerfile`) with `WORKER: clan-priority-expirer`.

## Constants

Heartbeat 5 s / TTL 30 s (`packages/shared-config/src/heartbeat.ts`); Postgres pool `max: 4`, `prepare: false`, close timeout 5 s on shutdown, Redis retry delay `min(2000, 200 * 2^min(attempt, 6))` ms (all in `packages/worker-kit/src/run-worker.ts`).
