-- Partition horizon: `events` (0000) and `player_sessions` (0024) only ever had
-- the monthly partitions their migrations created plus whatever
-- worker-event-partition added (the current and next month, now three months
-- ahead). Neither had a DEFAULT partition, so with the worker down for longer
-- than its horizon every insert dated past the last partition failed with
-- `no partition of relation "events" found for row`, taking the event stream and
-- the RCON presence projection (and with it the match rosters and the dossier)
-- down. From the migrations alone the horizons are events -> 2027-04-01 and
-- player_sessions -> 2027-02-01. `chat_messages`, `bonus_transactions` and
-- `combat_events` already have a DEFAULT partition (0117).
--
-- A row outside every monthly partition is now stored in `<table>_default`
-- instead of rejected. Postgres refuses to add a partition whose range the
-- DEFAULT partition still holds rows for, so the worker builds a missing month
-- as a plain table, moves that range's rows out of the DEFAULT partition and
-- attaches it (`ensureDefaultBackedMonthlyPartitions`), exactly as for the 0117
-- tables.
--
-- The DEFAULT partition is built as a plain table and attached, not created with
-- `PARTITION OF ... DEFAULT`: ATTACH PARTITION takes SHARE UPDATE EXCLUSIVE on
-- the parent, `PARTITION OF` takes ACCESS EXCLUSIVE on it (measured on Postgres
-- 18), and `events` takes every domain event. The new table is empty, so the
-- attach has nothing to validate. `diagnostic_events` is deliberately left
-- without one: its day partitions are dropped after 24 hours, so a stray row
-- parked in a DEFAULT partition would never be pruned and would block the
-- creation of the day it belongs to.
--
-- Rollback-safe: the previous release neither creates nor drops these
-- partitions, a DEFAULT partition is invisible to its queries, and its
-- `CREATE TABLE IF NOT EXISTS ... PARTITION OF` only fails if the DEFAULT
-- partition holds rows of that month, which needs the worker to have been down
-- past its horizon first. Idempotent.
DO $$
DECLARE
  parent text;
BEGIN
  FOREACH parent IN ARRAY ARRAY['events', 'player_sessions'] LOOP
    CONTINUE WHEN to_regclass(parent || '_default') IS NOT NULL;
    EXECUTE format('CREATE TABLE %I (LIKE %I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', parent || '_default', parent);
    EXECUTE format('ALTER TABLE %I ATTACH PARTITION %I DEFAULT', parent, parent || '_default');
  END LOOP;
END$$;
