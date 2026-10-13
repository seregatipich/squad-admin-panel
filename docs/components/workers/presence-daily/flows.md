# worker-presence-daily - Flows

## Startup

1. `runWorker` connects Postgres (pool of one), then Redis when `REDIS_URL` is set. Missing `DATABASE_URL` exits 1.
2. Starts the heartbeat, creates the diag emitter, installs signal handlers, emits `presence_daily.started`.
3. `beforeFirstTick`: `runCoplayFullRebuild` when `COPLAY_FULL_REBUILD` is exactly `1`.
4. Runs the tick once, then arms a 60-minute interval.

A startup tick that rejects aborts the worker with exit 1; since every step catches its own database errors, only a failing diag emit can reach that path.

## Hourly tick

`runPresenceDailyTick` runs four independent steps in order; a failing step is logged, emits its own `*.run_failed`, and the next step still runs.

1. Presence: `recentPresenceWindow(now)` (yesterday..today UTC), `recomputeDailyPresence`, then `players.total_time_played_seconds`.
2. Server daily stats over the same window.
3. Co-play: `recentCoplayWindow(now)` into `recomputeCoplayWindow`.
4. Economy accrual: `daysInWindow` ascending (yesterday first); each day is its own `try`, a failure emits `economy_accrual.run_failed` with `day` and the remaining days still run.

Earlier days are never rewritten by the tick; a session crossing midnight is split across both days' rows.

## Co-play full rebuild

`recomputeCoplayForAllSessions` takes the earliest session start and latest end (or `now`) and recomputes `player_coplay` for every day in between in one transaction; 0 when there are no sessions. Emits `coplay.full_rebuild_ok` (`rows`) or logs and emits `coplay.full_rebuild_failed`; the worker then continues to its first tick.

## Overlap

`overlap: 'allow'`: a tick running longer than 60 minutes does not delay the next. The pool holds one connection so the queries serialise, and the per-day accrual advisory lock prevents double accrual.

## Shutdown (SIGTERM/SIGINT)

Clears the interval, emits `presence_daily.stopped`, stops the heartbeat, `sql.end({ timeout: 5 })`, `redis.quit()`. A signal received before startup finishes is remembered: shutdown runs once the first tick returns and the interval is never armed.
