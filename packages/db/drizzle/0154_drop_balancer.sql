-- Removes the team-balancer review surface: the balancer is a SquadJS feature
-- and the panel no longer hosts its webhook, review UI or settings. The
-- previous release (chore(balancer): remove the team-balancer review surface)
-- already stopped reading and writing these tables and dropped the
-- balancer:view / balancer:edit permission keys, so dropping them here cannot
-- break a rollback to it.
--
-- Leftover grants of the removed keys are deleted too: the API ignores
-- unknown keys, so this only keeps role_permissions and token scopes honest.
DROP TABLE IF EXISTS "balancer_decisions" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "balancer_proposals" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "balancer_settings" CASCADE;--> statement-breakpoint
DELETE FROM "role_permissions" WHERE "permission_key" IN ('balancer:view', 'balancer:edit');--> statement-breakpoint
UPDATE "player_api_tokens"
SET "scopes" = array_remove(array_remove("scopes", 'balancer:view'), 'balancer:edit')
WHERE "scopes" && ARRAY['balancer:view', 'balancer:edit']::text[];
