-- Per-table autovacuum thresholds for the tables the workers rewrite
-- continuously. The default scale factors (vacuum 0.2, analyze 0.1) wait for a
-- fifth of the table to change before cleaning up, which on these tables means
-- hundreds of thousands of dead tuples before the first vacuum and planner
-- statistics that lag the data (the leaderboard and name-search plans depend on
-- fresh estimates):
--
--  * players, player_name_history: touched on every connect and name change.
--  * player_daily_presence, player_coplay: yesterday+today deleted and
--    re-inserted every hour by worker-presence-daily.
--  * player_stat_periods: every period row rewritten each aggregator tick
--    (15 minutes).
--
-- Reloptions only change autovacuum scheduling, not data or schema, so a
-- rollback to the previous release is unaffected. bonus_transactions is left
-- out: it is partitioned, storage parameters cannot be set on a partitioned
-- table, and partitions created later by the rotation worker would not inherit
-- a setting made on the existing ones.
ALTER TABLE players SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);
--> statement-breakpoint
ALTER TABLE player_name_history SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);
--> statement-breakpoint
ALTER TABLE player_daily_presence SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);
--> statement-breakpoint
ALTER TABLE player_coplay SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);
--> statement-breakpoint
ALTER TABLE player_stat_periods SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);
