# worker-clan-guard - Configuration

## Environment variables

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | - | PostgreSQL connection string. Missing is fatal (`DATABASE_URL is required`, exit 1). | yes |
| `REDIS_URL` | yes | - | Redis connection string (heartbeat, `diag:queue`, `rcon:commands:<serverId>`). Missing is fatal. | yes |
| `CLAN_GUARD_INTERVAL_MS` | no | `120000` | Tick interval in ms, parsed by `positiveIntEnv` in `src/index.ts`. Blank falls back to the default; a non-positive-integer value throws at module load and the worker fails at startup. | no |
| `LOG_LEVEL` | no | `info` | Pino log level (`createWorkerLog`). Neither compose file passes it to this service. | no |

`infrastructure/docker/compose.yml` and `infrastructure/docker/compose.stand.yml` pass `DATABASE_URL`, `REDIS_URL` and `CLAN_GUARD_INTERVAL_MS`, and build `infrastructure/docker/worker.Dockerfile` with `WORKER: clan-guard`.

## Runtime settings (database)

Singleton table `clan_guard_settings` (row `id = 1`), edited through `PATCH /api/v1/settings/clan-guard`:

- `enabled` (default `true`): kill-switch; when `false` the tick returns immediately and emits `clan_guard.skipped_disabled`.
- `grace_period_seconds` (default `300`): seconds between the first warn of a session and the kick; the API accepts 0-3600.

A missing row behaves as the defaults. Per-clan protection is `clans.is_tag_protected`.

## Constants

RCON stream cap `MAXLEN ~ 500` (`RCON_STREAM_MAXLEN`, `src/deps.ts`); heartbeat 5 s / 30 s (`packages/shared-config/src/heartbeat.ts`); Postgres pool `max: 4`, `prepare: false` (`packages/worker-kit/src/run-worker.ts`).
