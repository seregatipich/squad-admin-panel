-- audit_log carries two indexes no query reads: (action_type, created_at) and
-- (target_type, target_id). The list route pages by primary key
-- (routes/audit.ts), the export reads created_at (lib/log-export.ts) and the
-- chain verifier walks by id; nothing filters on action or target. Every audit
-- insert maintained both inside the global audit advisory-lock section, which
-- serialises all audited writes, so each index is pure cost there.
--
-- audit_log_actor_player_idx stays: it supports the actor_player_id foreign
-- key, whose check on a player delete would otherwise scan the whole log.
--
-- Rollback-safe: dropping an index cannot break a release that never named it,
-- and the previous release's queries (re-verified by grep) do not filter on
-- these columns. DROP INDEX takes a brief ACCESS EXCLUSIVE lock on audit_log.
DROP INDEX IF EXISTS audit_log_action_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS audit_log_target_idx;
