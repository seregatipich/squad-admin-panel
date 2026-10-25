-- Drop the retired bonus economy and the broadcast-only scheduled-task schema (issue #254, release 2
-- of 2 after #252 and #253).
--
-- The previous release: 0163 (#252) took `players.bonus_balance`, `roles.can_manage_economy` and
-- `player_stat_periods.bonus_points` out of the Drizzle schema, and that release neither reads nor
-- writes the economy tables or `broadcast` task rows (#253 stopped accepting, listing and running
-- them). It still names `scheduled_tasks.rotation_index` in its SELECTs, so a rollback to it must
-- re-add that column first (docs/operations/migrations.md, 0164). Nothing dropped here is
-- restorable by a rollback; restore the `pg_dump` taken before the deploy to get it back.
--
-- No `migration-lint: allow` marker: the file builds no index, rewrites no row of a large table and
-- adds no constraint to one, so the lint has nothing to waive and keeps checking the file.

-- 1. Rows the narrowed scheduled_tasks_task_type_check below would reject. Their
--    scheduled_task_runs rows go with them (ON DELETE CASCADE).
DELETE FROM scheduled_tasks WHERE task_type <> 'restart';
--> statement-breakpoint

-- 2. Retired economy tables. Dropping the partitioned `bonus_transactions` parent drops every
--    monthly partition and `bonus_transactions_default` with it; CASCADE also drops the foreign
--    keys between these tables (vip_subscriptions -> vip_tiers). No other table references them.
DROP TABLE IF EXISTS vip_subscriptions CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS vip_tiers CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS player_bonus_accruals CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS economy_settings CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS bonus_transactions CASCADE;
--> statement-breakpoint

-- 3. Columns retired from the schema by 0163 and 0164, with the indexes and checks on them.
--    `player_stat_periods_economy_chk` also guarded `boost_seconds >= 0`, which stays: that half is
--    re-added as `player_stat_periods_boost_seconds_chk` (every row already satisfies it, so the
--    validating scan cannot fail).
DROP INDEX IF EXISTS players_bonus_balance_desc_idx;
--> statement-breakpoint
ALTER TABLE players
  DROP CONSTRAINT IF EXISTS players_bonus_balance_nonneg_chk,
  DROP COLUMN IF EXISTS bonus_balance;
--> statement-breakpoint
ALTER TABLE roles DROP COLUMN IF EXISTS can_manage_economy;
--> statement-breakpoint
DROP INDEX IF EXISTS player_stat_periods_bonus_idx;
--> statement-breakpoint
ALTER TABLE player_stat_periods
  DROP CONSTRAINT IF EXISTS player_stat_periods_economy_chk,
  DROP CONSTRAINT IF EXISTS player_stat_periods_boost_seconds_chk,
  DROP COLUMN IF EXISTS bonus_points;
--> statement-breakpoint
ALTER TABLE player_stat_periods
  ADD CONSTRAINT player_stat_periods_boost_seconds_chk CHECK (boost_seconds >= 0);
--> statement-breakpoint
ALTER TABLE scheduled_tasks DROP COLUMN IF EXISTS rotation_index;
--> statement-breakpoint

-- 4. scheduled_tasks_task_type_check narrowed to the one type that remains.
ALTER TABLE scheduled_tasks DROP CONSTRAINT IF EXISTS scheduled_tasks_task_type_check;
--> statement-breakpoint
ALTER TABLE scheduled_tasks ADD CONSTRAINT scheduled_tasks_task_type_check
  CHECK (task_type IN ('restart'));
