-- rcon_command_journal (#185): a durable, queryable record of the RCON commands the panel sends.
-- Before this, nothing stored the command, its sender, its reply or its duration: the Redis result
-- key lives 120 s, diagnostic_events keeps 24-48 h of connection events only and audit_log is bound
-- to HTTP routes. One command leaves a write-ahead `sent` row and one terminal row; a command the
-- queue declines before the wire leaves one `refused` row.
--
-- Daily range partitions on `ts` like diagnostic_events (0017); worker-event-partition creates them
-- ahead and drops them after RCON_COMMAND_JOURNAL_RETENTION_DAYS (default 90). UPDATE and DELETE
-- are refused by a trigger (append-only without audit_log's hash chain and global lock); a partition
-- drop does not fire row triggers, which is how retention works.
--
-- Compatible with the previous release: a new table nothing else reads or writes. Re-runnable: every
-- statement is IF NOT EXISTS / OR REPLACE.
CREATE TABLE IF NOT EXISTS "rcon_command_journal" (
	"id" uuid NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"server_id" uuid NOT NULL,
	"request_id" text,
	"source" text NOT NULL,
	"actor_player_id" uuid,
	"phase" text NOT NULL,
	"verb" text NOT NULL,
	"args_redacted" text,
	"reason" text,
	"reply_redacted" text,
	"reply_bytes" integer,
	"reply_verdict" text,
	"duration_ms" integer,
	CONSTRAINT "rcon_command_journal_id_ts_pk" PRIMARY KEY("id","ts"),
	CONSTRAINT "rcon_command_journal_phase_chk" CHECK (phase IN ('sent','replied','timeout','socket_closed','client_closed','refused'))
) PARTITION BY RANGE ("ts");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rcon_command_journal_server_ts_idx" ON "rcon_command_journal" USING btree ("server_id","ts" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rcon_command_journal_request_idx" ON "rcon_command_journal" USING btree ("request_id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION rcon_command_journal_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'rcon_command_journal is append-only';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS rcon_command_journal_no_update_delete ON "rcon_command_journal";--> statement-breakpoint
CREATE TRIGGER rcon_command_journal_no_update_delete
  BEFORE UPDATE OR DELETE ON "rcon_command_journal"
  FOR EACH ROW EXECUTE FUNCTION rcon_command_journal_append_only();--> statement-breakpoint
DO $$
DECLARE
  d date;
  partname text;
BEGIN
  FOR i IN -1..23 LOOP
    d := (current_date + i)::date;
    partname := 'rcon_command_journal_' || to_char(d, 'YYYYMMDD');
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I PARTITION OF rcon_command_journal FOR VALUES FROM (%L) TO (%L);',
      partname, d, (d + INTERVAL '1 day')::date
    );
  END LOOP;
END$$;
