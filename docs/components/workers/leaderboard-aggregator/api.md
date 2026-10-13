# worker-leaderboard-aggregator - API surface

No HTTP surface, no bridge RPC, no port, no stream consumption.

## Exported functions

From [`src/index.ts`](../../../../apps/workers/src/leaderboard-aggregator/index.ts); the worker only starts when the module is the entry script, so tests can import them.

- `LEADERBOARD_CACHE_PREFIX` = `'leaderboard:'`.
- `resolveTickIntervalMs(env?)`: reads `LEADERBOARD_AGGREGATOR_INTERVAL_MS`; 900000 when unset, non-numeric or not positive.
- `resolveBackfillMonths(env?)`: reads `LEADERBOARD_BACKFILL_MONTHS`; floors positive values, 0 otherwise.
- `invalidateLeaderboardCache(redis)`: `SCAN MATCH leaderboard:* COUNT 200`, `UNLINK` each batch, returns keys removed.
- `runLeaderboardAggregatorTick(deps)`: one recompute pass (`sql`, `diag`, optional `invalidateCache`, `now`, `alltimeState`).
- `runStartupBackfill(deps, months)`: returns rows written; 0 when `months <= 0` or on failure.
- `AlltimeRecomputeState`: `{ lastRecomputedAtMs: number | null }`, the hourly `alltime` throttle.

## Redis

| Key | Access | Description |
|---|---|---|
| `worker:heartbeat:leaderboard-aggregator` | write | Every 5 s, TTL 30 s, status `idle` |
| `leaderboard:*` | `SCAN` + `UNLINK` | API response cache, written by the API (`CACHE_PREFIX` in `apps/api/src/routes/leaderboards.ts`, TTL 60 s); the worker only deletes after a successful period recompute |
| `diag:queue` | stream append | Diagnostic events |

## Diagnostic events

`component: 'worker-leaderboard-aggregator'`.

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `leaderboard_aggregator.started` | `info` | After startup, before backfill and first tick | `pid` |
| `leaderboard_aggregator.stopped` | `info` | SIGTERM/SIGINT handler | `sig` |
| `leaderboard_aggregator.run_ok` | `info` | Period recompute completed (even if the accrual rebuild failed) | `periods`, `rows`, `bonusAccrualRows`, `invalidated`, `season` (name or `null`) |
| `leaderboard_aggregator.run_failed` | `error` | `recomputeLeaderboardPeriods` threw; accrual rebuild and invalidation skipped | `periods` |
| `leaderboard_aggregator.bonus_accruals_failed` | `error` | `recomputeBonusAccruals` threw; tick continues and still emits `run_ok` | none |
| `leaderboard_aggregator.season_window_failed` | `error` | `loadActiveSeasonTarget` threw; tick continues without the season | none |
| `leaderboard_aggregator.backfill_ok` | `info` | Startup backfill finished | `months`, `rows` |
| `leaderboard_aggregator.backfill_failed` | `error` | Startup backfill threw; worker keeps running | `months` |

`periods` counts the descriptors handed to the recompute (including the season), not the periods that changed.

Log messages (`service: "worker-leaderboard-aggregator"`): `leaderboard recompute ok|failed`, `bonus accrual window recompute failed`, `active season lookup failed`, `leaderboard backfill ok|failed`, `previous leaderboard tick still running, skipping this interval`.
