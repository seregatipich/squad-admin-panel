-- Issue #144 (follow-up to #137/0139): the schema now forbids a live status on a
-- soft-deleted server.
--
-- 0139 backfilled the rows deleted by earlier releases and the API sets
-- `status = 'stopped'` in the delete transaction, but nothing in the schema
-- stopped another writer from leaving a deleted row `running`. The constraint
-- was held back because the release before 0139 deleted without touching
-- `status` and would have failed its delete after a rollback; every release the
-- stand runs now carries the #137 delete, so the window has passed.
--
-- The backfill is repeated first so the constraint validates on any database
-- that missed a row. The constraint is added NOT VALID and then validated, but
-- both statements run inside migrate()'s single transaction, so ACCESS EXCLUSIVE
-- on `servers` is held until the whole run commits: NOT VALID alone does not
-- avoid that lock (docs/operations/migrations.md, "NOT VALID does not avoid the
-- lock"). That is acceptable here because `servers` has one row per game server.
-- Idempotent: the DROP makes a re-run recreate it.
UPDATE servers
   SET status = 'stopped'
 WHERE deleted_at IS NOT NULL
   AND status IN ('starting', 'running', 'stopping', 'installing');
--> statement-breakpoint
ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_deleted_not_live_chk;
--> statement-breakpoint
ALTER TABLE servers ADD CONSTRAINT servers_deleted_not_live_chk
  CHECK (deleted_at IS NULL OR status NOT IN ('starting', 'running', 'stopping', 'installing')) NOT VALID;
--> statement-breakpoint
ALTER TABLE servers VALIDATE CONSTRAINT servers_deleted_not_live_chk;
