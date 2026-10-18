-- Video timecodes (issue #206): an offset into a stored video plus a short
-- note, so a reviewer can jump to the moment that matters. Only videos carry
-- them; the api enforces that, the table only refuses a negative offset and an
-- empty or overlong note.
--
-- Additive: a new table nothing in the previous release reads, so it runs
-- against the migrated database unchanged and a rollback just ignores it.
CREATE TABLE IF NOT EXISTS "media_timecodes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"media_file_id" uuid NOT NULL,
	"offset_seconds" numeric(8, 1) NOT NULL,
	"note" text NOT NULL,
	"created_by_player_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_timecodes_offset_check" CHECK ("media_timecodes"."offset_seconds" >= 0),
	CONSTRAINT "media_timecodes_note_check" CHECK (char_length("media_timecodes"."note") BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE "media_timecodes" DROP CONSTRAINT IF EXISTS "media_timecodes_media_file_id_media_files_id_fk";--> statement-breakpoint
ALTER TABLE "media_timecodes" ADD CONSTRAINT "media_timecodes_media_file_id_media_files_id_fk" FOREIGN KEY ("media_file_id") REFERENCES "public"."media_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_timecodes" DROP CONSTRAINT IF EXISTS "media_timecodes_created_by_player_id_players_id_fk";--> statement-breakpoint
ALTER TABLE "media_timecodes" ADD CONSTRAINT "media_timecodes_created_by_player_id_players_id_fk" FOREIGN KEY ("created_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_timecodes_media_offset_idx" ON "media_timecodes" USING btree ("media_file_id","offset_seconds");
