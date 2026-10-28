-- servers.deleting_at (T06.1): the claim a server delete takes before it calls the bridge.
-- softDeleteServer sets it with a conditional UPDATE and clears it when the delete finishes or
-- fails, so the teardown no longer holds a database transaction open across bridge calls. A
-- claim older than 10 minutes belongs to a crashed run and can be taken over.
--
-- Additive: a nullable column with no default, so the previous release keeps working against it
-- and rolling back needs no step.
ALTER TABLE "servers" ADD COLUMN IF NOT EXISTS "deleting_at" timestamp with time zone;
