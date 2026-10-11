-- Issue #157: optional per-server cap on the squad-server container's
-- processes and threads (`docker run --pids-limit`), set from the settings page.
-- NULL (every existing row) = unlimited, i.e. the behaviour before this column.
--
-- Safe for the previous release: the column is nullable with no default and
-- additive, and the release before it neither reads nor writes it.
-- Idempotent: IF NOT EXISTS makes a re-run a no-op.
ALTER TABLE "server_settings" ADD COLUMN IF NOT EXISTS "pids_limit" integer;
