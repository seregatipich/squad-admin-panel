# worker-leaderboard-aggregator - Configuration

## Environment variables

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | none | PostgreSQL connection string; missing is fatal (`DATABASE_URL is required`, exit 1). | yes |
| `REDIS_URL` | no in code, set in compose | none | Redis connection. Without it: no heartbeat, a no-op diagnostic emitter and no cache invalidation. | yes |
| `LEADERBOARD_AGGREGATOR_INTERVAL_MS` | no | `900000` | Tick interval in ms (`intervalMsFromEnv` from `@squad/shared-config`); non-numeric, zero, negative or above 2147483647 (largest timer delay) fall back to 900000. | no |
| `LEADERBOARD_BACKFILL_MONTHS` | no | `0` | Calendar months of `month` periods to recompute once at startup, current month included (`resolveBackfillMonths`); fractions are floored, non-numeric or non-positive disable it. | no |
| `LOG_LEVEL` | no | `info` | Pino log level. Compose does not pass it. | no |

Both worker-specific variables are in `.env.example` and [environment variables](../../../operations/environment-variables.md).

## Constants

| Constant | Value | Source |
|---|---|---|
| `alltime` rebuild throttle | 3 600 000 ms | `ALLTIME_RECOMPUTE_INTERVAL_MS`, `src/index.ts` |
| Cache `SCAN` batch size | 200 | `invalidateLeaderboardCache` |
| Postgres pool size | 1 | `runWorker` options |
| Bonus accrual window | 30 days | `recomputeBonusAccruals` |
| Heartbeat | 5 s / 30 s | `@squad/shared-config` |
| Postgres shutdown wait | 5 s | `@squad/worker-kit` |
