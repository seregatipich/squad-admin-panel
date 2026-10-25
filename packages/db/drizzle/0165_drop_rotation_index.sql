-- Drop `scheduled_tasks.rotation_index`, the last broadcast-only column (issue #254, follow-up of
-- 0164). 0164 took it out of the Drizzle schema but kept it because the release before 0164 still
-- selected it; the release before this migration no longer names it, so dropping it is rollback-safe.
ALTER TABLE scheduled_tasks DROP COLUMN IF EXISTS rotation_index;
