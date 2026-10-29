-- Drop the schema the removed features left behind (T05.1, push 2 of the two-release removal):
-- the tables and columns 0175, 0176 and 0177 took out of the Drizzle schema, the player_report
-- Discord rows, and player_report in the Discord event-type CHECKs.
--
-- Safe for the previous release: it no longer reads any of these objects (0181 emptied
-- expiry_notifications and stopped the prune that filtered on it). Not restorable by a rollback:
-- going back past this migration needs the stand dump taken before the merge.
DELETE FROM discord_webhooks WHERE event_type = 'player_report';--> statement-breakpoint
DELETE FROM discord_message_templates WHERE event_type = 'player_report';--> statement-breakpoint
ALTER TABLE "discord_message_templates" DROP CONSTRAINT IF EXISTS "discord_message_templates_event_type_chk";--> statement-breakpoint
ALTER TABLE "discord_webhooks" DROP CONSTRAINT IF EXISTS "discord_webhooks_event_type_chk";--> statement-breakpoint
ALTER TABLE "discord_message_templates" ADD CONSTRAINT "discord_message_templates_event_type_chk" CHECK ("discord_message_templates"."event_type" IN ('server_crashed','ban_issued','unban','kick','warn','admin_login','match_ended','map_changed','marked_player_joined','drift_detected','server_monitoring'));--> statement-breakpoint
ALTER TABLE "discord_webhooks" ADD CONSTRAINT "discord_webhooks_event_type_chk" CHECK ("discord_webhooks"."event_type" IN ('server_crashed','ban_issued','unban','kick','warn','admin_login','match_ended','map_changed','marked_player_joined','drift_detected','server_monitoring'));--> statement-breakpoint
DROP TABLE IF EXISTS report_evidence;--> statement-breakpoint
DROP INDEX IF EXISTS moderation_actions_report_idx;--> statement-breakpoint
ALTER TABLE moderation_actions DROP COLUMN IF EXISTS report_id;--> statement-breakpoint
DROP TABLE IF EXISTS player_reports;--> statement-breakpoint
DROP TABLE IF EXISTS reporter_stats;--> statement-breakpoint
DROP TABLE IF EXISTS chat_command_invocations;--> statement-breakpoint
DROP TABLE IF EXISTS expiry_notifications;--> statement-breakpoint
DROP TABLE IF EXISTS role_expiry_settings;--> statement-breakpoint
DROP TABLE IF EXISTS clan_guard_settings;--> statement-breakpoint
ALTER TABLE clans DROP COLUMN IF EXISTS is_tag_protected;--> statement-breakpoint
ALTER TABLE server_settings DROP COLUMN IF EXISTS chat_commands_enabled;--> statement-breakpoint
ALTER TABLE server_settings DROP COLUMN IF EXISTS rules_text;--> statement-breakpoint
ALTER TABLE roles DROP COLUMN IF EXISTS can_handle_reports;
