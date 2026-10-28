-- rcon_command_journal (#185, slice 2): attribute a command to the socket it went out on and keep
-- the panel's own polls as one `rollup` row per verb and minute instead of dropping them.
-- connection_id ties a row to the `connection_id` of the `rcon.disconnected` diagnostic of that
-- socket; poll_count / poll_errors / duration_max_ms are set on `rollup` rows only (duration_ms is
-- their p95).
--
-- Compatible with the previous release: the columns are nullable and the previous flusher never
-- writes them; the widened phase check still admits every phase it writes. Re-runnable: every
-- statement is IF NOT EXISTS / IF EXISTS.
ALTER TABLE "rcon_command_journal" DROP CONSTRAINT IF EXISTS "rcon_command_journal_phase_chk";--> statement-breakpoint
ALTER TABLE "rcon_command_journal" ADD COLUMN IF NOT EXISTS "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "rcon_command_journal" ADD COLUMN IF NOT EXISTS "poll_count" integer;--> statement-breakpoint
ALTER TABLE "rcon_command_journal" ADD COLUMN IF NOT EXISTS "poll_errors" integer;--> statement-breakpoint
ALTER TABLE "rcon_command_journal" ADD COLUMN IF NOT EXISTS "duration_max_ms" integer;--> statement-breakpoint
ALTER TABLE "rcon_command_journal" ADD CONSTRAINT "rcon_command_journal_phase_chk" CHECK (phase IN ('sent','replied','timeout','socket_closed','client_closed','refused','rollup'));
