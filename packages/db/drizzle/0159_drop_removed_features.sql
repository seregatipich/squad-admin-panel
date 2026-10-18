-- Drop what is left of the features removed in issue #206 (and in 644cbae28 before it): the
-- in-game vote journal, map auto-selection, ban appeals, panel-managed rotation, the media
-- publisher, the built-in issue tracker and seeding notifications and rewards.
--
-- Safe for the previous release: 0158 already took the retired columns out of the Drizzle
-- schema, and that release neither reads nor writes any table, column or value removed here
-- (it stopped the ban_appeals IP sweep, no longer schedules layer tasks, no longer links media
-- to issues, no longer writes earn_seed or seed_needed). Nothing here is restorable by a
-- rollback; the tables held no rows on the stand when this was written.

-- 1. Rows that the narrowed CHECK constraints below would reject, and rows of removed features.
DELETE FROM role_permissions WHERE permission_key = 'issue:view';
--> statement-breakpoint
UPDATE player_api_tokens SET scopes = array_remove(scopes, 'issue:view')
WHERE 'issue:view' = ANY (scopes);
--> statement-breakpoint
DELETE FROM media_links WHERE entity_type = 'issue';
--> statement-breakpoint
-- A spent token can still be referenced by media_files.upload_token_id, so the target is
-- cleared instead of deleting the token.
UPDATE media_upload_tokens SET target_entity_type = NULL, target_entity_id = NULL
WHERE target_entity_type = 'issue';
--> statement-breakpoint
DELETE FROM scheduled_task_runs WHERE task_id IN (
  SELECT id FROM scheduled_tasks WHERE task_type IN ('set_next_layer', 'change_layer'));
--> statement-breakpoint
DELETE FROM scheduled_tasks WHERE task_type IN ('set_next_layer', 'change_layer');
--> statement-breakpoint
-- The seed-call alert rules seeded by 0077 and their events. An event an expiry notification
-- still points at is kept (that foreign key is NO ACTION); seed calls never create one.
DELETE FROM alert_events e
WHERE (e.rule_id IN ('00000000-0000-7000-8000-000000000077', '00000000-0000-7000-8000-000000000078')
    OR e.payload ->> 'event_kind' IN ('seed.call_sent', 'server.seeding_started'))
  AND NOT EXISTS (SELECT 1 FROM expiry_notifications n WHERE n.alert_event_id = e.id);
--> statement-breakpoint
DELETE FROM alert_rules r
WHERE r.id IN ('00000000-0000-7000-8000-000000000077', '00000000-0000-7000-8000-000000000078')
  AND NOT EXISTS (SELECT 1 FROM alert_events e WHERE e.rule_id = r.id);
--> statement-breakpoint
DELETE FROM discord_webhooks WHERE event_type = 'seed_needed';
--> statement-breakpoint
DELETE FROM discord_message_templates WHERE event_type = 'seed_needed';
--> statement-breakpoint
-- Seeding earns like online time since #206. Fold old earn_seed rows into earn_online: add the
-- amount to an earn_online row with the same idempotency key where one exists, retype the rest.
-- Balances do not change.
WITH merged AS (
  UPDATE bonus_transactions o
  SET amount = o.amount + s.amount
  FROM bonus_transactions s
  WHERE s.type = 'earn_seed' AND o.type = 'earn_online'
    AND o.player_id = s.player_id
    AND o.reference_type IS NOT DISTINCT FROM s.reference_type
    AND o.reference_id IS NOT DISTINCT FROM s.reference_id
    AND o.created_at = s.created_at
  RETURNING s.id AS seed_id, s.created_at AS seed_created_at
)
DELETE FROM bonus_transactions t USING merged m
WHERE t.id = m.seed_id AND t.created_at = m.seed_created_at;
--> statement-breakpoint
UPDATE bonus_transactions SET type = 'earn_online' WHERE type = 'earn_seed';
--> statement-breakpoint

-- 2. Retired tables.
DROP TABLE IF EXISTS ban_appeals CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS game_vote_ballots CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS game_votes CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS issue_comments CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS issue_label_links CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS issue_labels CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS issue_links CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS issues CASCADE;
--> statement-breakpoint
DROP SEQUENCE IF EXISTS issues_number_seq;
--> statement-breakpoint
DROP TABLE IF EXISTS map_vote_candidates CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS map_vote_picks CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS media_publications CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS media_publish_settings CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS rotation_profiles CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS rotation_schedule CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS seed_schedule CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS seed_subscriptions CASCADE;
--> statement-breakpoint

-- 3. Columns retired from the schema by 0158.
ALTER TABLE economy_settings
  DROP CONSTRAINT IF EXISTS economy_settings_k_seed_nonneg,
  DROP CONSTRAINT IF EXISTS economy_settings_seed_threshold_range,
  DROP CONSTRAINT IF EXISTS economy_settings_seed_reward_threshold_range,
  DROP CONSTRAINT IF EXISTS economy_settings_seed_reward_role_id_roles_id_fk,
  DROP COLUMN IF EXISTS k_seed,
  DROP COLUMN IF EXISTS seed_threshold,
  DROP COLUMN IF EXISTS seed_reward_threshold_hours_per_month,
  DROP COLUMN IF EXISTS seed_reward_role_id;
--> statement-breakpoint
ALTER TABLE roles DROP COLUMN IF EXISTS can_manage_issues;
--> statement-breakpoint
ALTER TABLE server_settings
  DROP CONSTRAINT IF EXISTS server_settings_map_vote_selection_check,
  DROP COLUMN IF EXISTS map_vote_enabled,
  DROP COLUMN IF EXISTS map_vote_selection,
  DROP COLUMN IF EXISTS map_vote_layer_cooldown,
  DROP COLUMN IF EXISTS map_vote_map_cooldown,
  DROP COLUMN IF EXISTS map_vote_broadcast_template;
--> statement-breakpoint

-- 4. CHECK constraints narrowed to the values that remain.
ALTER TABLE bonus_transactions DROP CONSTRAINT IF EXISTS bonus_transactions_type_chk;
--> statement-breakpoint
-- migration-lint: allow bonus_transactions is small in this deployment (0 rows on the stand when
-- this was written); the narrowed CHECK is validated in place. NOT VALID + VALIDATE keeps the
-- partition scan explicit; the stand applied an earlier text of this file that added the same
-- CHECK validated in one step, so both end states are identical (docs/operations/migrations.md).
ALTER TABLE bonus_transactions ADD CONSTRAINT bonus_transactions_type_chk
  CHECK (type IN ('earn_online','earn_boost','spend','adjust')) NOT VALID;
--> statement-breakpoint
ALTER TABLE bonus_transactions VALIDATE CONSTRAINT bonus_transactions_type_chk;
--> statement-breakpoint
ALTER TABLE discord_message_templates DROP CONSTRAINT IF EXISTS discord_message_templates_event_type_chk;
--> statement-breakpoint
ALTER TABLE discord_message_templates ADD CONSTRAINT discord_message_templates_event_type_chk
  CHECK ("discord_message_templates"."event_type" IN ('server_crashed','ban_issued','unban','kick','warn','admin_login','player_report','match_ended','map_changed','marked_player_joined','drift_detected','server_monitoring'));
--> statement-breakpoint
ALTER TABLE discord_webhooks DROP CONSTRAINT IF EXISTS discord_webhooks_event_type_chk;
--> statement-breakpoint
ALTER TABLE discord_webhooks ADD CONSTRAINT discord_webhooks_event_type_chk
  CHECK ("discord_webhooks"."event_type" IN ('server_crashed','ban_issued','unban','kick','warn','admin_login','player_report','match_ended','map_changed','marked_player_joined','drift_detected','server_monitoring'));
--> statement-breakpoint
ALTER TABLE media_links DROP CONSTRAINT IF EXISTS media_links_entity_type_check;
--> statement-breakpoint
ALTER TABLE media_links ADD CONSTRAINT media_links_entity_type_check
  CHECK ("media_links"."entity_type" IN ('player','moderation_action','match'));
--> statement-breakpoint
ALTER TABLE media_upload_tokens DROP CONSTRAINT IF EXISTS media_upload_tokens_target_type_check;
--> statement-breakpoint
ALTER TABLE media_upload_tokens ADD CONSTRAINT media_upload_tokens_target_type_check
  CHECK ("media_upload_tokens"."target_entity_type" IS NULL
       OR "media_upload_tokens"."target_entity_type" IN ('player','moderation_action','match'));
--> statement-breakpoint
ALTER TABLE scheduled_tasks DROP CONSTRAINT IF EXISTS scheduled_tasks_task_type_check;
--> statement-breakpoint
ALTER TABLE scheduled_tasks ADD CONSTRAINT scheduled_tasks_task_type_check
  CHECK (task_type IN ('restart','broadcast'));
