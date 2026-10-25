-- Role-expiry reminder settings move out of the retired economy (issue #252, release 1 of 2).
--
-- `role_expiry_settings` takes over `economy_settings.vip_expiry_windows_days` and
-- `vip_expiry_warn_in_game`, copied below; the economy keeps its tables until #254 drops them.
--
-- `players.bonus_balance`, `roles.can_manage_economy` and `player_stat_periods.bonus_points`
-- (with their index and checks) leave the Drizzle schema without DDL here: the previous release
-- still names them in its SELECTs and inserts, so dropping them would break a rollback to it. New
-- inserts omit them and get their `DEFAULT 0` / `DEFAULT false`. #254 drops them together with
-- the economy tables, as the two-release removal in docs/operations/migrations.md requires.
CREATE TABLE IF NOT EXISTS "role_expiry_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"windows_days" jsonb DEFAULT '[7,3,1]'::jsonb NOT NULL,
	"warn_in_game" boolean DEFAULT true NOT NULL,
	"updated_by_player_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_expiry_settings_singleton" CHECK ("role_expiry_settings"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "role_expiry_settings" DROP CONSTRAINT IF EXISTS "role_expiry_settings_updated_by_player_id_players_id_fk";--> statement-breakpoint
ALTER TABLE "role_expiry_settings" ADD CONSTRAINT "role_expiry_settings_updated_by_player_id_players_id_fk" FOREIGN KEY ("updated_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
INSERT INTO "role_expiry_settings" ("id", "windows_days", "warn_in_game", "updated_by_player_id", "updated_at")
SELECT 1, "vip_expiry_windows_days", "vip_expiry_warn_in_game", "updated_by_player_id", "updated_at"
FROM "economy_settings"
WHERE "id" = 1
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_expiry_settings" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING;
