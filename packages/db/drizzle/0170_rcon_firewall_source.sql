-- Records the ufw source a server's RCON rule was opened for (issue #282).
--
-- Delete and an RCON port change used to recompute the source and removed nothing when it had
-- changed since the rule was opened. The api now stores it here after the restricted rule is added
-- and removes the rule under it. Nullable with no default and no backfill: the previous release
-- never reads the column, and a row without a source keeps the computed behaviour.
ALTER TABLE "server_settings" ADD COLUMN IF NOT EXISTS "rcon_firewall_source" text;
