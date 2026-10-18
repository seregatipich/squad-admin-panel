# worker-presence-daily

Every hour rebuilds the daily rollups derived from `player_sessions` for the two most recent UTC days (yesterday and today): `player_daily_presence`, `server_daily_stats` and `player_coplay`, then accrues economy bonuses for the same days. A startup flag rebuilds the whole co-play graph once.

## Responsibilities

- One tick at startup, then every 60 minutes (fixed, not configurable).
- `recomputeDailyPresence`: rewrites `player_daily_presence` and refreshes `players.total_time_played_seconds`.
- `recomputeServerDailyStats`: rewrites `server_daily_stats` (this worker is its only writer).
- `recomputeCoplayWindow`: reconciles `player_coplay` daily buckets (unchanged buckets are left alone), then `pruneCoplayOutsideWindow` deletes buckets older than the 90-day read window (`COPLAY_WINDOW_DAYS`).
- `runEconomyAccrual`: per day, when the economy is enabled, `accrueDailyBonuses` rewrites that day's `earn_online`/`earn_boost` rows in `bonus_transactions` (seeding time earns as online time) and adjusts `players.bonus_balance`.
- `COPLAY_FULL_REBUILD=1`: `recomputeCoplayForAllSessions` once before the first tick.

## Does not

- Record sessions (`worker-rcon` writes `player_sessions`).
- Rebuild `player_stat_periods` / `player_bonus_accruals` (`worker-leaderboard-aggregator` does).
- Rebuild days older than yesterday (use `recomputeDailyPresence` from `@squad/db` over an explicit range).
- Talk to the host bridge.

## Code

Worker: [`src/index.ts`](../../../../apps/workers/src/presence-daily/index.ts) (uses `runWorker` from `@squad/worker-kit`, Postgres pool `max: 1`, Redis optional). SQL lives in `packages/db`: [`presence/daily.ts`](../../../../packages/db/src/presence/daily.ts), [`statistics/daily.ts`](../../../../packages/db/src/statistics/daily.ts), [`coplay/aggregate.ts`](../../../../packages/db/src/coplay/aggregate.ts), [`economy/accrual.ts`](../../../../packages/db/src/economy/accrual.ts).

## Runtime

Compose service `worker-presence-daily` from `docker/worker.Dockerfile` (`WORKER=presence-daily`), shared `hardening` and `worker-limits` blocks (512 MB, 1 CPU), no `user:` override, no port, no bridge socket. Starts after `postgres` is healthy and `migrator` completed.

## Consumers

`worker-leaderboard-aggregator` (`player_daily_presence`, `bonus_transactions`), the player card's seed-time counter (`GET /api/v1/players/:playerId/seed-contribution`, `player_daily_presence.seed_seconds`), the API statistics endpoint (`server_daily_stats`) and co-play views (`player_coplay`).

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
