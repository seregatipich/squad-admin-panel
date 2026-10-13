# worker-leaderboard-aggregator

## Purpose

Rebuilds the materialised leaderboard aggregates every 15 minutes by default: `player_stat_periods` for the current and previous day, week and month, the throttled `alltime` period and the running named season, plus the rolling 30-day `player_bonus_accruals`. After each pass it deletes the API's `leaderboard:*` response cache.

## Responsibilities

- One tick at startup, then every `LEADERBOARD_AGGREGATOR_INTERVAL_MS` (default 900000 ms); `alltime` at most once per hour per process (it scans the whole history).
- Recompute the periods from `periodsToRecompute(now)`, the active season (`loadActiveSeasonTarget`), and `player_bonus_accruals` (`recomputeBonusAccruals`).
- Optional one-shot backfill of the last `LEADERBOARD_BACKFILL_MONTHS` month periods before the first tick.
- Publish `worker:heartbeat:leaderboard-aggregator` (status `idle`) and `leaderboard_aggregator.*` diagnostics.

## What it does not do

- Does not serve leaderboards (`GET /api/v1/leaderboards`, `/leaderboards/bonuses` read its tables) and does not manage seasons (it only reads `seasons`).
- Does not write `player_daily_presence` (`worker-presence-daily` does; a stale table gives stale online, boost and seeding columns). No bridge.

## Code location

Worker: [`src/index.ts`](../../../../apps/workers/src/leaderboard-aggregator/index.ts) (tick, backfill, cache invalidation, `runWorker` wiring). The SQL lives in `packages/db`: [`leaderboard/aggregate.ts`](../../../../packages/db/src/leaderboard/aggregate.ts), [`leaderboard/season.ts`](../../../../packages/db/src/leaderboard/season.ts), [`economy/accruals-aggregate.ts`](../../../../packages/db/src/economy/accruals-aggregate.ts).

Depends on `@squad/db`, `@squad/worker-kit` (lifecycle, heartbeat, diag, shutdown), `postgres` (pool of one), `ioredis` (optional: `redis: { optional: true }`, but compose always sets `REDIS_URL`).

## Runtime shape

Compose service `worker-leaderboard-aggregator` (`docker/worker.Dockerfile`, `WORKER=leaderboard-aggregator`): shared `hardening` and `worker-limits` blocks (read-only root, 512 MB, 1 CPU), no `user:` override, no port, no bridge socket; starts after `postgres` is healthy and `migrator` completed. API leaderboard routes read `player_stat_periods` and `player_bonus_accruals`; cached responses live under `leaderboard:*` (60 s TTL) and are cleared by this worker.

## Related docs

- [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md)
- [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
