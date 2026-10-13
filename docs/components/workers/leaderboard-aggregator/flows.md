# worker-leaderboard-aggregator - Flows

## Startup

1. `runWorker` connects Postgres (pool of one), then Redis when `REDIS_URL` is set; a missing `DATABASE_URL` exits 1.
2. Start the heartbeat and diag emitter, install SIGINT/SIGTERM handlers, emit `leaderboard_aggregator.started`.
3. `beforeFirstTick`: `runStartupBackfill` with `LEADERBOARD_BACKFILL_MONTHS` (no-op at 0).
4. Run the tick once, then arm the interval.

A startup tick that rejects exits 1 (default `firstRunFailure: 'fatal'`); the tick catches its own database errors, so in practice only a failing diagnostic emit reaches that path.

## Tick (`runLeaderboardAggregatorTick`)

1. `periodsToRecompute(now)`; drop `alltime` unless due (never rebuilt in this process, or rebuilt at least one hour ago).
2. `loadActiveSeasonTarget`; if active, append it with its explicit range. On failure log `active season lookup failed`, emit `season_window_failed`, continue without it.
3. `recomputeLeaderboardPeriods`: periods one after another, each in its own transaction. On success, if `alltime` was included, set the throttle timestamp.
4. `recomputeBonusAccruals(sql, now)`. A failure is logged, emitted as `bonus_accruals_failed`, and the tick continues with `bonusAccrualRows = 0`.
5. `invalidateLeaderboardCache` when Redis is configured (else `invalidated` is 0).
6. Log `leaderboard recompute ok`, emit `run_ok`.

If step 3 throws: log `leaderboard recompute failed`, emit `run_failed`, skip steps 4-6 (no accrual rebuild, no invalidation, no throttle update). Already committed periods stay; the next interval retries.

## Overlap

`overlap: { warn: ... }`: if the interval fires while a tick runs, the call is skipped with `previous leaderboard tick still running, skipping this interval` at `warn` (one pooled connection, recomputes must not queue).

## Startup backfill

`runStartupBackfill(deps, months)` returns 0 when `months <= 0`; else calls `backfillMonths`, emits `backfill_ok` (`months`, `rows`). On error it logs, emits `backfill_failed`, returns 0 and the worker proceeds to the first tick. It runs on every start while the variable is above 0, so reset it after the one-off run.

## Graceful shutdown

Clear the interval, emit `stopped`, stop the heartbeat, `sql.end({ timeout: 5 })`, `redis.quit()`, exit via the shared shutdown controller. A signal received before startup finishes is remembered: shutdown runs after the first tick and the interval is never armed.
