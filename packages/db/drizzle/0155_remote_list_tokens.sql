-- Remote lists served by the panel (issue #196): a Squad server pulls the admin
-- list and the ban list from a panel URL listed in RemoteAdminListHosts.cfg /
-- RemoteBanListHosts.cfg, so the panel never has to write Admins.cfg or
-- Bans.cfg. The URL carries a read token; only its sha-256 is stored here.
--
-- Additive: a new table nothing else reads, so the previous release runs
-- against the migrated database unchanged and a rollback just ignores it.
CREATE TABLE IF NOT EXISTS "remote_list_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_by_player_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_fetched_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "remote_list_tokens_kind_check" CHECK ("remote_list_tokens"."kind" IN ('admins', 'bans'))
);
--> statement-breakpoint
ALTER TABLE "remote_list_tokens" DROP CONSTRAINT IF EXISTS "remote_list_tokens_created_by_player_id_players_id_fk";--> statement-breakpoint
ALTER TABLE "remote_list_tokens" ADD CONSTRAINT "remote_list_tokens_created_by_player_id_players_id_fk" FOREIGN KEY ("created_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "remote_list_tokens_token_hash_key" ON "remote_list_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remote_list_tokens_created_at_idx" ON "remote_list_tokens" USING btree ("created_at");
