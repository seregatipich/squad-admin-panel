# worker-leaderboard-aggregator - Testing

```bash
pnpm --filter @squad/worker-leaderboard-aggregator build     # contract.test.ts spawns dist/index.js
pnpm --filter @squad/worker-leaderboard-aggregator exec vitest run
pnpm --filter @squad/worker-leaderboard-aggregator exec vitest run test/tick.test.ts
```

Uses the shared worker config (`apps/workers/_test-shared/vitest.base.ts`: 40 s timeout, `load-env.ts` fills `DATABASE_URL`/`REDIS_URL` from the repo `.env`). See [testing.md](../../../development/testing.md), [local-test-setup.md](../../../development/local-test-setup.md).

- `test/tick.test.ts` needs neither Postgres nor Redis (`@squad/db`, `ioredis`, `postgres`, `pino`, `@squad/diag`, `@squad/shared-config` are mocked). It covers the hourly `alltime` throttle, `run_ok` / `run_failed` / `bonus_accruals_failed` / `season_window_failed` semantics, season appending, interval and backfill env parsing, and cache invalidation batching.
- `test/contract.test.ts` (shared `workerContract`) needs Redis (DB 14 by default, `TEST_REDIS_DB`; URL from `TEST_REDIS_URL` or `REDIS_URL`) and a `DATABASE_URL` for the child: heartbeat TTL <= 30 s, exit 0 on repeated SIGTERM within 8 s.

Coverage gaps: the SQL in `recomputeLeaderboardPeriod`, `recomputeBonusAccruals` and `loadActiveSeasonTarget` is not exercised here (`@squad/db` is mocked); `invalidateLeaderboardCache` is tested against a stub, not real Redis.
