-- Issue #137 (companion to #136): a soft-deleted server never keeps a live status.
--
-- Deleting a server set `deleted_at` but left `status` as it was, and the
-- status reconciler skips deleted rows, so a deleted server could stay
-- `running`/`starting` forever and any consumer that read `status` without also
-- checking `deleted_at` (worker-rcon, worker-log-ingest) kept polling a server
-- whose container no longer exists. The API now sets `status = 'stopped'` in
-- the delete transaction; this backfills the rows deleted by earlier releases.
--
-- Data only and idempotent: it writes the existing `status` column of rows that
-- are already deleted, so the previous release (which only filters live rows on
-- `deleted_at IS NULL`) is unaffected and a re-run changes nothing. A CHECK
-- forbidding live statuses on deleted rows is deliberately not added here: the
-- previous release still deletes without touching `status`, so the constraint
-- would make its delete fail after a rollback. It can follow in a later release.
UPDATE servers
   SET status = 'stopped'
 WHERE deleted_at IS NOT NULL
   AND status IN ('starting', 'running', 'stopping', 'installing');
