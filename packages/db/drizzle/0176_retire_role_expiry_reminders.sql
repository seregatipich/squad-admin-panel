-- Retire role-expiry reminders from the Drizzle schema (T02.4): the
-- role_expiry_settings and expiry_notifications tables, left behind by the
-- removed role-expiry reminder feature.
--
-- No DDL on purpose. The previous release still reads and writes both tables,
-- so dropping them here would break a rollback to it. They stay in the database
-- until the next migration drops them (T05), as the two-release removal in
-- docs/operations/migrations.md requires.
SELECT 1;
