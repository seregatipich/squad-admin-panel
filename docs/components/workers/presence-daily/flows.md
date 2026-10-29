# worker-presence-daily - Flows

## Startup

1. `runWorker` connects Postgres (pool of one), then Redis when `REDIS_URL` is set. Missing `DATABASE_URL` exits 1.
2. Starts the heartbeat, creates the diag emitter, installs signal handlers, emits `presence_daily.started`.
3. `beforeFirstTick`: `runCoplayFullRebuild` when `COPLAY_FULL_REBUILD` is exactly `1`.
4. Runs the tick once, then arms a 60-minute interval.

A startup tick that fails is logged and the worker keeps running (`firstRunFailure: 'log'`), so a slow co-play pass cannot restart it.

## Hourly tick

`runPresenceDailyTick` runs three independent steps in order, then prunes co-play buckets older than the read window; a failing step is logged, emits its own `*.run_failed`, and the next step still runs.

1. Presence: `recentPresenceWindow(now)` (yesterday..today UTC), `recomputeDailyPresence`, then `players.total_time_played_seconds`.
2. Server daily stats over the same window.
3. Co-play: `recentCoplayWindow(now)` into `recomputeCoplayWindow`, which runs with merge joins disabled (the stale-statistics Merge Anti Join of D-026 ran for hours) and a 540 s `statement_timeout`, so a slow plan fails fast instead of running on.

Earlier days are never rewritten by the tick; a session crossing midnight is split across both days' rows.

## Co-play full rebuild

`recomputeCoplayForAllSessions` takes the earliest session start and latest end (or `now`) and recomputes `player_coplay` for every day in between in one transaction without the 540 s statement cap of the tick (merge joins stay off); 0 when there are no sessions. Emits `coplay.full_rebuild_ok` (`rows`) or logs and emits `coplay.full_rebuild_failed`; the worker then continues to its first tick.

## Overlap

`overlap: 'skip'`: a tick still running when the next one is due makes that one skip, so passes never pile up behind the single pool connection.

## Shutdown (SIGTERM/SIGINT)

Clears the interval, emits `presence_daily.stopped`, stops the heartbeat, `sql.end({ timeout: 5 })`, `redis.quit()`. A signal received before startup finishes is remembered: shutdown runs once the first tick returns and the interval is never armed.
