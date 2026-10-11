-- Substring searches that scanned a whole table (pg_trgm GIN, from migration 0126):
--
--  * GET /api/v1/external-bans?q= filters `nickname`, `reason`, `steam_id64` and
--    `eos_id` with ILIKE '%q%' (1.5 s on 300k bans).
--  * GET /api/v1/matches?layer= filters `layer` with ILIKE '%q%' (150-210 ms
--    on 200k matches).
--
-- Rollback-safe: indexes only; the previous release's queries are unchanged and
-- may use them. Neither table is on the large-table list: external_bans is
-- written by the ban-sync worker in batches and matches once per round.
CREATE INDEX IF NOT EXISTS external_bans_nickname_trgm_idx
  ON external_bans USING gin (nickname gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS external_bans_reason_trgm_idx
  ON external_bans USING gin (reason gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS external_bans_steam_id64_trgm_idx
  ON external_bans USING gin (steam_id64 gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS external_bans_eos_id_trgm_idx
  ON external_bans USING gin (eos_id gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS matches_layer_trgm_idx
  ON matches USING gin (layer gin_trgm_ops);
