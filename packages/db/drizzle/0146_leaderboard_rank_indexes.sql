-- Leaderboard page query: make the ten per-metric board indexes serve
-- `ORDER BY server_id, <metric> DESC, player_id LIMIT n` without a sort.
--
-- Until now the page was ranked with `row_number() OVER (ORDER BY metric, player_id)`
-- over the whole board, which no index could serve (measured 561 ms on a
-- 100k-player alltime board: three seq scans and an external-merge sort). The
-- new query walks the board in index order and stops at the page, so the
-- indexes gain the tie-break column `player_id` as their last key.
--
-- Safe for the previous release: it never names these indexes and its queries
-- are valid with or without them. `player_stat_periods` is not a large table
-- (the aggregator rewrites it every 15 minutes), so the SHARE lock of each
-- build is short; the drop and the re-create keep the same index names.
DROP INDEX IF EXISTS "player_stat_periods_online_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_seeding_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_kills_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_deaths_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_teamkills_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_revives_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_kd_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_matches_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_boost_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "player_stat_periods_bonus_idx";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_online_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","online_seconds" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_seeding_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","seeding_seconds" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_kills_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","kills" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_deaths_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","deaths" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_teamkills_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","teamkills" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_revives_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","revives" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_kd_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","kd_ratio" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_matches_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","matches_played" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_boost_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","boost_seconds" DESC NULLS LAST,"player_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_stat_periods_bonus_idx" ON "player_stat_periods" USING btree ("period_type","period_start","server_id","bonus_points" DESC NULLS LAST,"player_id");