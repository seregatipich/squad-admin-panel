-- Retire clan tag protection from the Drizzle schema (T01.4): clans.is_tag_protected
-- and the clan_guard_settings table, left behind by the removed clan-guard feature.
--
-- No DDL on purpose. The previous release still selects clans.is_tag_protected
-- and reads clan_guard_settings, so dropping them here would break a rollback to
-- it. They stay in the database until the next migration drops them (T05), as the
-- two-release removal in docs/operations/migrations.md requires.
SELECT 1;
