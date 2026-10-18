# worker-leaderboard-aggregator - Data model

## Tables written

- `player_stat_periods`: upsert and delete per period. Identity is the constraint `player_stat_periods_identity` on `(player_id, server_id, period_type, period_start)` with `NULLS NOT DISTINCT`; `server_id = NULL` is the per-player rollup across servers. There is deliberately no primary key (it would force `server_id` NOT NULL and rewrite the table; see [migrations](../../../operations/migrations.md#typescript-schema-versus-the-database)).
- `player_bonus_accruals`: `DELETE` everything then `INSERT ... SELECT` in one transaction; one row per player with `accrued_30d` and `computed_at`.

Each leaderboard metric has an index `player_stat_periods_<metric>_idx` on `(period_type, period_start, server_id, <metric> DESC, player_id)`. The API pages with `ORDER BY server_id, <metric> DESC, player_id LIMIT n` (mirrored for `asc`), which walks the index without a sort; keep `player_id` last and spell `NULLS LAST` / `NULLS FIRST` as the index was built, or Postgres sorts the whole board. `packages/db/test/player-stat-periods-rank-indexes.migration.test.ts` guards the plan.

Read: `player_daily_presence`, `match_players`, `matches`, `economy_settings`, `seasons`, `bonus_transactions`.

## `player_stat_periods` recompute

One transaction per period (`recomputeLeaderboardPeriod`):

- Presence columns from `player_daily_presence`, summed per player and server over the period's day range: `online_seconds`, `boost_seconds`, `seed_seconds` (stored as `seeding_seconds`).
- Combat columns from `match_players` joined to `matches`, filtered by `matches.started_at` in the period's UTC window: `matches_played` (distinct), `kills`, `deaths`, `teamkills`, `revives`.
- `kd_ratio` is `kills` when `deaths = 0`, else `kills / deaths`.
- `bonus_points` = `round((k_online * (online_seconds + seed_seconds) + k_boost * boost_seconds) / 3600)` from `economy_settings` (defaults 1 and 2 when the row is missing): seeding time earns like online time, there is no seed bonus. It mirrors the ledger units and is not read from `bonus_transactions`.
- Per-server rows plus one rollup row (`server_id = NULL`). Unchanged rows are not rewritten (`ON CONFLICT ... DO UPDATE ... WHERE ... IS DISTINCT FROM`); rows of that period no longer in the computed set are deleted. `alltime` has no day filter.

### Periods per tick

`periodsToRecompute(now)`, de-duplicated by `period_type:period_start`: `day` today (UTC) and yesterday; `week` the week containing today and the one containing the day seven days ago (ISO week start, `periodStartFor`); `month` current and previous; `alltime` at `1970-01-01`. That is seven descriptors, plus one `season` when active. `alltime` is dropped when rebuilt less than an hour ago in the same process; the first tick after start always includes it.

### Season period

`loadActiveSeasonTarget` selects the single `seasons` row with `status = 'active' AND finalized = false` (at most one `active`, enforced by the `seasons_one_active` index). `period_type = 'season'`, `period_start` is the UTC day of `starts_at`, and the explicit range is `[starts_at day, day of (ends_at - 1 ms)]` inclusive (it cannot be derived from `period_start`). Closed or finalized seasons are never returned, so their rows stop changing.

## `player_bonus_accruals` recompute

`accrued_30d` = sum of `bonus_transactions.amount` of types `earn_online`, `earn_boost` and the retired `earn_seed` (still on ledgers from before #206) with `created_at` in `[now - 30 days, now]`, per player. `adjust` and spend rows are not counted; players with no accrual have no row.

## Backfill

`backfillMonths(sql, months)` recomputes the `month` period for each of the last `months` calendar months counting back from the current UTC month (inclusive); writes only `player_stat_periods`.
