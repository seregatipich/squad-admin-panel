# worker-automation - Configuration

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `REDIS_URL` | **yes** | - | Redis connection string; the process exits 1 without it | yes |
| `DATABASE_URL` | **yes** | - | Postgres connection string (`automation_rules`, `automation_runs`, `audit_log`); the process exits 1 without it | yes |
| `LOG_LEVEL` | no | `info` | Pino log level | no |

Service `worker-automation` in `infrastructure/docker/compose.yml` and `infrastructure/docker/compose.stand.yml` (`infrastructure/docker/worker.Dockerfile`, `WORKER: automation`), depends on `postgres`, `redis`, `migrator`.

## Constants (not env-configurable)

| Constant | Value | Where / purpose |
|---|---:|---|
| `DEFAULT_BLOCK_MS` | 1,000 | `runStreamConsumer` in `@squad/worker-kit`: `XREADGROUP` block time |
| `DEFAULT_BATCH_SIZE` | 50 | `runStreamConsumer`: entries per stream per read |
| `DISPATCH_CONSUMER_GROUP` | `automation-dispatch:v1` | `src/dispatch.ts`: shared by all processes |
| `RULES_CACHE_TTL_MS` | 15,000 | enabled-rules snapshot reuse |
| `DEFAULT_TIME_OF_DAY_COOLDOWN_SECONDS` | 3,600 | per-rule `time_of_day` cooldown |
| `PLAYER_COUNT_LATCH_TTL_SECONDS` | 600 | `player_count` latch; refreshed by each matching poll |
| `RETRY_BACKOFF_SECONDS` | 60 | how long a `time_of_day` cooldown or `player_count` latch lasts after a retryable `failed` run |
