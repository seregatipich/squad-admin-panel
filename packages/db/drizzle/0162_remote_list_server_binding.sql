-- Refs #196 (phases 1-2): bind a remote-list token to the one server that pulls it, and give each
-- server two opt-in switches for the panel to stop writing game files.
--
--   remote_list_tokens.server_id          nullable; null is the original unbound token (publishes every
--                                         ban of every server). A bound `bans` token publishes only that
--                                         server's bans; `last_fetched_at` of a bound token is the
--                                         evidence that the server really pulls the list.
--   servers.admins_via_remote_list        default false: config-sync keeps writing the Admins.cfg segment.
--   servers.bans_via_remote_list          default false: a panel ban keeps using AdminBan (Bans.cfg).
--
-- Both switches default to false on purpose: a Training measurement (#196, S6) showed that a match
-- start whose list fetch fails lifts every ban that lives only in the list, so the panel must not
-- stop writing the files unless an operator opts a server in.
--
-- Safe for the previous release: it never reads the new columns, so it runs against the migrated
-- schema unchanged (new columns have defaults, the token FK is nullable). A rollback leaves a bound
-- token publishing like an unbound one and the switches ignored, i.e. the pre-existing behaviour.
ALTER TABLE "remote_list_tokens" ADD COLUMN IF NOT EXISTS "server_id" uuid;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN IF NOT EXISTS "admins_via_remote_list" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN IF NOT EXISTS "bans_via_remote_list" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "remote_list_tokens" DROP CONSTRAINT IF EXISTS "remote_list_tokens_server_id_servers_id_fk";--> statement-breakpoint
ALTER TABLE "remote_list_tokens" ADD CONSTRAINT "remote_list_tokens_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remote_list_tokens_server_id_idx" ON "remote_list_tokens" USING btree ("server_id");
