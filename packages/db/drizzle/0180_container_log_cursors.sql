-- container_log_cursors (T07.3, finding A-WRK-3): the Docker timestamp of the last line
-- worker-log-ingest processed from a panel-hosted server's container log, so a restarted worker
-- or a redialled tail resumes with the bridge's `since` instead of replaying only the last 100
-- lines. last_line_at is text so Docker's nanosecond RFC 3339 value round-trips exactly (stored
-- padded to 9 fraction digits so text order is time order); container_started_at is the container's
-- State.StartedAt when the cursor was written, so a cursor of an earlier run is ignored.
--
-- Additive: a new table only the new worker reads, so the previous release runs against the
-- migrated database unchanged and a rollback just ignores it.
CREATE TABLE IF NOT EXISTS "container_log_cursors" (
	"server_id" uuid PRIMARY KEY NOT NULL,
	"last_line_at" text NOT NULL,
	"container_started_at" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "container_log_cursors" DROP CONSTRAINT IF EXISTS "container_log_cursors_server_id_servers_id_fk";--> statement-breakpoint
ALTER TABLE "container_log_cursors" ADD CONSTRAINT "container_log_cursors_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
