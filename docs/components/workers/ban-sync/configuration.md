# worker-ban-sync - Configuration

## Environment variables

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | - | PostgreSQL connection string (pool `max: 4`, `prepare: false`). Missing is fatal (exit 1). | yes |
| `REDIS_URL` | yes | - | Redis connection string; one connection plus a duplicate for the blocking manual-queue read. Missing is fatal. | yes |
| `APP_ENCRYPTION_KEY` | yes | - | Base64 key decoding to exactly 32 bytes (AES-256-GCM); decrypts `external_ban_sources.auth_header_encrypted`. Missing or wrong length (`APP_ENCRYPTION_KEY must decode to 32 bytes, got <n>`) is fatal. | yes |
| `BAN_SYNC_INTERVAL_MS` | no | `60000` | Scheduled tick interval, parsed by `positiveIntEnv` in `src/index.ts`. | no |
| `BAN_SYNC_FETCH_TIMEOUT_MS` | no | `30000` | Hard timeout for one download, headers and body together (`src/fetch-source.ts`). | no |
| `BAN_SYNC_MAX_BYTES` | no | `20971520` (20 MiB) | Hard cap on the response body (`src/fetch-source.ts`). | no |
| `LOG_LEVEL` | no | `info` | Pino log level (logger tagged `service: "worker-ban-sync"`). | no |

`positiveIntEnv` returns the default for an unset or blank variable and throws `<NAME> must be a positive integer, got "<value>"` otherwise; the `BAN_SYNC_*` values are read at module load, so an invalid value stops the worker at startup.

`infrastructure/docker/compose.yml` and `infrastructure/docker/compose.stand.yml` pass `DATABASE_URL_FILE`, `REDIS_URL_FILE`, `APP_ENCRYPTION_KEY_FILE` ([Docker secrets](../../../operations/environment-variables.md#docker-secrets)) and `BAN_SYNC_INTERVAL_MS`; the fetch timeout, byte cap and `LOG_LEVEL` keep their defaults unless added to `environment`. Both run the workers image (`infrastructure/docker/worker.Dockerfile`) with `WORKER: ban-sync`.

## Per-source settings (`external_ban_sources`, set through the API, read every tick)

| Column | Effect |
|---|---|
| `enabled` | Only enabled sources are in the scheduled tick; a manual job syncs a disabled source too. |
| `poll_interval_minutes` | Due when `last_sync_at + poll_interval_minutes * 60 s <= now`. Default 60, constraint `>= 15`. |
| `url`, `auth_header_encrypted` | What to fetch and the optional decrypted `Authorization` header. |
| `format`, `parser_config` | Adapter and its field mapping ([flows.md](./flows.md#adapters)). |
| `consecutive_failures` | Input to the backoff and the third-failure alert. |

## Hard-coded constants

| Constant | Value | Source |
|---|---|---|
| Manual-queue block time | 5 000 ms | `MANUAL_BLOCK_MS` in `src/index.ts` |
| Pause after a failed read or group creation | 1 000 ms | `runStreamConsumer` in `@squad/worker-kit` |
| Backoff base / cap | 60 s / 60 min | `BASE_BACKOFF_MS`, `MAX_BACKOFF_MS` in `src/tick.ts` |
| Failure-alert threshold | 3 consecutive failures | `src/sync-source.ts` |
| Redirect hops | 5 | `MAX_REDIRECTS` |
| Insert / revoke batch; update batch | 1 000; 500 | `MERGE_BATCH_SIZE`, `UPDATE_BATCH_ROWS` in `src/merge.ts` |
| `events:global` cap; dedup TTL | `MAXLEN ~ 10000`; 86 400 s | `src/events.ts`, `DEDUP_TTL_SECONDS` |
| Heartbeat interval / TTL | 5 000 ms / 30 s | `packages/shared-config/src/heartbeat.ts` |
| Postgres close timeout on shutdown | 5 s | `src/index.ts` |
| Redis retry delay | `min(2000, 200 * 2^min(attempt, 6))` ms | `src/index.ts` |

## Compose service

`worker-ban-sync`: `restart: unless-stopped`, the shared hardening block (`cap_drop: [ALL]`, `no-new-privileges`, `pids_limit: 256`, `init`, read-only root with `/tmp` tmpfs), `mem_limit: 512m`, `cpus: 1.0`. No bridge socket, so no `user:` override or volumes; it makes outbound HTTP(S) requests to source URLs. In `infrastructure/docker/compose.yml` it waits for healthy `postgres`/`redis` and a completed `migrator`; the stand file waits for `postgres` and `redis` only.
