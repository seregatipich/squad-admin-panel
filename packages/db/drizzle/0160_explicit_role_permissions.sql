-- Refs #205: a role can hold exactly the panel permissions chosen for it.
--
-- `roles.explicit_permissions` switches a role from "every ungated catalogue key" (derived from
-- `panel_access`) to "exactly its `role_permissions` rows that pass the flag gates". The column
-- defaults to false, so every existing role keeps its behaviour.
--
-- The seeded `Intern` ("Стажёр модерации без kick/ban.", 0015) becomes the read-only trainee its
-- description promises: explicit mode with server:view, player:view and events:view (plus the
-- `combat_view` flag it already has), and `panel_access` on so a trainee can open the player card.
-- The re-seed only touches an Intern still in its 0015 state (no panel access, no explicit rows, no
-- explicit mode), so a role an Owner has customised is left alone.
--
-- Safe for the previous release: it never reads the new column and keeps deriving from flags, so
-- the migrated schema runs under it. A rollback to that release would give an Intern holder the
-- derived key set again (server start/stop, whitelist edits, ...): keep Intern unassigned, or turn
-- its `panel_access` off, before rolling back.
ALTER TABLE "roles" ADD COLUMN IF NOT EXISTS "explicit_permissions" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
WITH seed_intern AS (
  SELECT id FROM roles
  WHERE name = 'Intern'
    AND NOT is_system_role
    AND NOT panel_access
    AND NOT explicit_permissions
    AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = roles.id)
), grant_keys AS (
  INSERT INTO role_permissions (role_id, permission_key)
  SELECT seed_intern.id, key
  FROM seed_intern
  CROSS JOIN (VALUES ('server:view'), ('player:view'), ('events:view')) AS keys(key)
  ON CONFLICT DO NOTHING
)
UPDATE roles
SET explicit_permissions = true, panel_access = true
WHERE id IN (SELECT id FROM seed_intern);
