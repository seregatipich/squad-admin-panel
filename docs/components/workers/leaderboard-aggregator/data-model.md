# worker-leaderboard-aggregator - Data model

## Tables written

- `player_stat_periods`: upsert and delete per period. Identity is the constraint `player_stat_periods_identity` on `(player_id, server_id, period_type, period_start)` with `NULLS NOT DISTINCT`; `server_id = NULL` is the per-player rollup across servers. There is deliberately no primary key (it would force `server_id` NOT NULL and rewrite the table; see [migrations](../../../operations/migrations.md#typescript-schema-versus-the-database)).

Each leaderboard metric has an index `player_stat_periods_<metric>_idx` on `(period_type, period_start, server_id, <metric> DESC, player_id)`. The API pages with `ORDER BY server_id, <metric> DESC, player_id LIMIT n` (mirrored for `asc`), which walks the index without a sort; keep `player_id` last and spell `NULLS LAST` / `NULLS FIRST` as the index was built, or Postgres sorts the whole board. `packages/db/test/player-stat-periods-rank-indexes.migration.test.ts` guards the plan.

Read: `player_daily_presence`, `match_players`, `matches`, `seasons`.

Since #252 the economy is gone: the recompute no longer writes `player_stat_periods.bonus_points` (new rows take its `DEFAULT 0`; the column, `player_stat_periods_bonus_idx` and `player_stat_periods_economy_chk` stay in the database until #254 drops them) and `player_bonus_accruals` is no longer rebuilt.

## `player_stat_periods` recompute

One transaction per period (`recomputeLeaderboardPeriod`):

- Presence columns from `player_daily_presence`, summed per player and server over the period's day range: `online_seconds`, `boost_seconds`, `seed_seconds` (stored as `seeding_seconds`).
- Combat columns from `match_players` joined to `matches`, filtered by `matches.started_at` in the period's UTC window and by `NOT matches.is_seed`: `matches_played` (distinct), `kills`, `deaths`, `teamkills`, `revives`. Seed rounds count in none of them, the same rule as the player dossier `skill` (#272), so the board and the dossier show the same K/D; the presence columns above still count the time spent seeding.
- `kd_ratio` is `kills` when `deaths = 0`, else `kills / deaths`.
- Per-server rows plus one rollup row (`server_id = NULL`). Unchanged rows are not rewritten (`ON CONFLICT ... DO UPDATE ... WHERE ... IS DISTINCT FROM`); rows of that period no longer in the computed set are deleted. `alltime` has no day filter.

### Periods per tick

`periodsToRecompute(now)`, de-duplicated by `period_type:period_start`: `day` today (UTC) and yesterday; `week` the week containing today and the one containing the day seven days ago (ISO week start, `periodStartFor`); `month` current and previous; `alltime` at `1970-01-01`. That is seven descriptors, plus one `season` when active. `alltime` is dropped when rebuilt less than an hour ago in the same process; the first tick after start always includes it.

### Season period

`loadActiveSeasonTarget` selects the single `seasons` row with `status = 'active' AND finalized = false` (at most one `active`, enforced by the `seasons_one_active` index). `period_type = 'season'`, `period_start` is the UTC day of `starts_at`, and the explicit range is `[starts_at day, day of (ends_at - 1 ms)]` inclusive (it cannot be derived from `period_start`). Closed or finalized seasons are never returned, so their rows stop changing.

## Readers of the combat columns

`player_stat_periods` feeds more than the leaderboard, and all of them now exclude seed rounds from kills, deaths, revives, `kd_ratio` and `matches_played` (#272), like the player dossier: the clan statistics (`GET /api/v1/clans/:id/stats`, `lib/clan-stats.ts`, summing `day` rows), the public clan pages (`routes/public-clans.ts`) and the in-game `!stats` chat command (`chat/commands.ts`, the `alltime` row). The `online_seconds` they show still counts the time spent seeding. Clan statistics are tested in `apps/api/test/integration/clans-stats.test.ts` ("leaves seed rounds out of the clan combat figures").

## Backfill

`backfillMonths(sql, months)` recomputes the `month` period for each of the last `months` calendar months counting back from the current UTC month (inclusive); writes only `player_stat_periods`.

Rows computed before #272 still carry seed rounds in the combat columns. After the release, rebuild them: set `LEADERBOARD_BACKFILL_MONTHS` to the number of months to correct and restart the worker (see [troubleshooting](./troubleshooting.md)); the hourly tick rebuilds `alltime` and the recent day, week and month periods by itself. `day`, `week` and finished `season` rows older than the tick window are not rebuilt and keep the old figures (the board serves them only on request, and the clan statistics sum `day` rows). The rows are derived, so the rebuild loses no data; rolling the release back and rebuilding the same way restores the previous figures.
