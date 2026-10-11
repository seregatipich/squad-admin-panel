-- Schema audit: columns whose value set is closed in code had no CHECK, so a
-- writer outside the typed paths (a script, a manual fix, a future code path)
-- could store a value every reader treats as impossible. Each constraint below
-- restates a set that is already validated on every write path:
--   admins_cfg_sync_outbox.reload_outcome  APPLIED_OUTCOMES + FAILURE_CODES in
--       admins-cfg-outbox.ts (markApplied / markFailed throw on anything else),
--       plus 'server_removed' written by server delete.
--   chat_command_invocations.response_source  CHAT_COMMAND_RESPONSE_SOURCES; the
--       only writer is log-ingest's chat command handler.
--   discord_webhooks.event_type  DISCORD_EVENT_TYPES, the set discord_message_templates
--       already enforces (0037); the webhook routes validate with the same list.
--   message_templates.category / locale  the zod enums of the template routes and
--       the values of the 0119 seed.
--   server_settings.*_port  the zod ranges are 1024..65535 for a container server
--       and 1..65535 for an external one, so 1..65535 is the widest closed range.
--
-- Every constraint is added NOT VALID and none is validated here. A NOT VALID
-- constraint is enforced for every row inserted or updated from now on, which is
-- the protection wanted, and it cannot fail the deploy on a row an older release
-- wrote. All the tables are small (one row per server, per webhook, per template;
-- the outbox and the chat command history are pruned), so the brief lock of
-- ADD CONSTRAINT held until the migration transaction commits is acceptable;
-- validate in a separate transaction after the deploy, see
-- docs/operations/migrations.md, "Constraints waiting for VALIDATE".
--
-- Not added, with the reason: external_bans.steam_id64 (the json_generic,
-- battlemetrics and csv adapters store whatever string the feed holds, so a
-- CHECK would fail the whole sync transaction on one malformed id),
-- moderation_actions.action_type (written by many routes and workers with no
-- shared enum), bonus_transactions.reference_type (large partitioned table), and
-- a players identity CHECK (existing tests and tools insert players with neither
-- steam_id64 nor eos_id).
--
-- The snapshot of this migration also declares `events.server_id`'s foreign key
-- (`events_server_id_fkey`, ON DELETE CASCADE) in the TypeScript schema. The
-- database has had it since 0000_init.sql, so no DDL is needed for it: the
-- statement drizzle-kit would emit for it is left out on purpose.
--
-- Rollback-safe: the previous release writes the same values. Idempotent: the
-- DROP makes a re-run recreate each constraint.
ALTER TABLE admins_cfg_sync_outbox DROP CONSTRAINT IF EXISTS admins_cfg_sync_outbox_reload_outcome_chk;
--> statement-breakpoint
ALTER TABLE admins_cfg_sync_outbox ADD CONSTRAINT admins_cfg_sync_outbox_reload_outcome_chk
  CHECK (reload_outcome IS NULL OR reload_outcome IN ('confirmed','file_ready_for_restart','server_removed','unavailable','rejected','timeout','invalid_result')) NOT VALID;
--> statement-breakpoint
ALTER TABLE chat_command_invocations DROP CONSTRAINT IF EXISTS chat_command_invocations_response_source_chk;
--> statement-breakpoint
ALTER TABLE chat_command_invocations ADD CONSTRAINT chat_command_invocations_response_source_chk
  CHECK (response_source IS NULL OR response_source IN ('rcon_warn','none')) NOT VALID;
--> statement-breakpoint
ALTER TABLE discord_webhooks DROP CONSTRAINT IF EXISTS discord_webhooks_event_type_chk;
--> statement-breakpoint
ALTER TABLE discord_webhooks ADD CONSTRAINT discord_webhooks_event_type_chk
  CHECK (event_type IN ('server_crashed','ban_issued','unban','kick','warn','admin_login','player_report','match_ended','map_changed','marked_player_joined','drift_detected','server_monitoring','seed_needed')) NOT VALID;
--> statement-breakpoint
ALTER TABLE message_templates DROP CONSTRAINT IF EXISTS message_templates_category_chk;
--> statement-breakpoint
ALTER TABLE message_templates ADD CONSTRAINT message_templates_category_chk
  CHECK (category IN ('warn','info','vip','other')) NOT VALID;
--> statement-breakpoint
ALTER TABLE message_templates DROP CONSTRAINT IF EXISTS message_templates_locale_chk;
--> statement-breakpoint
ALTER TABLE message_templates ADD CONSTRAINT message_templates_locale_chk
  CHECK (locale IN ('en','ru')) NOT VALID;
--> statement-breakpoint
ALTER TABLE server_settings DROP CONSTRAINT IF EXISTS server_settings_game_port_chk;
--> statement-breakpoint
ALTER TABLE server_settings ADD CONSTRAINT server_settings_game_port_chk
  CHECK (game_port BETWEEN 1 AND 65535) NOT VALID;
--> statement-breakpoint
ALTER TABLE server_settings DROP CONSTRAINT IF EXISTS server_settings_query_port_chk;
--> statement-breakpoint
ALTER TABLE server_settings ADD CONSTRAINT server_settings_query_port_chk
  CHECK (query_port BETWEEN 1 AND 65535) NOT VALID;
--> statement-breakpoint
ALTER TABLE server_settings DROP CONSTRAINT IF EXISTS server_settings_beacon_port_chk;
--> statement-breakpoint
ALTER TABLE server_settings ADD CONSTRAINT server_settings_beacon_port_chk
  CHECK (beacon_port BETWEEN 1 AND 65535) NOT VALID;
--> statement-breakpoint
ALTER TABLE server_settings DROP CONSTRAINT IF EXISTS server_settings_rcon_port_chk;
--> statement-breakpoint
ALTER TABLE server_settings ADD CONSTRAINT server_settings_rcon_port_chk
  CHECK (rcon_port BETWEEN 1 AND 65535) NOT VALID;
