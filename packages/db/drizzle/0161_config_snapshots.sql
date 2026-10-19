-- Config snapshots of external servers (issue #212): a game host that the
-- panel cannot reach pushes masked copies of its config files to
-- PUT /api/v1/public/config-snapshots with a per-server bearer token. The
-- copies land in config_versions; config_snapshot_tokens holds the token
-- hashes and config_snapshot_state the time and file set of the latest push.
--
-- Additive: two new tables nothing else reads, so the previous release runs
-- against the migrated database unchanged and a rollback just ignores them.
CREATE TABLE IF NOT EXISTS "config_snapshot_state" (
	"server_id" uuid PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"files" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "config_snapshot_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"server_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_by_player_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "config_snapshot_state" DROP CONSTRAINT IF EXISTS "config_snapshot_state_server_id_servers_id_fk";--> statement-breakpoint
ALTER TABLE "config_snapshot_state" ADD CONSTRAINT "config_snapshot_state_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "config_snapshot_tokens" DROP CONSTRAINT IF EXISTS "config_snapshot_tokens_server_id_servers_id_fk";--> statement-breakpoint
ALTER TABLE "config_snapshot_tokens" ADD CONSTRAINT "config_snapshot_tokens_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "config_snapshot_tokens" DROP CONSTRAINT IF EXISTS "config_snapshot_tokens_created_by_player_id_players_id_fk";--> statement-breakpoint
ALTER TABLE "config_snapshot_tokens" ADD CONSTRAINT "config_snapshot_tokens_created_by_player_id_players_id_fk" FOREIGN KEY ("created_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "config_snapshot_tokens_token_hash_key" ON "config_snapshot_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "config_snapshot_tokens_server_id_idx" ON "config_snapshot_tokens" USING btree ("server_id");
