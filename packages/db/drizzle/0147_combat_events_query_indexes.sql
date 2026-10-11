-- Combat-log list queries (apps/api/src/routes/combat-events.ts) that scanned
-- every partition of combat_events:
--
--  * `sort=damage` (damage IS NOT NULL ORDER BY damage, id): no index, a full
--    scan plus top-N sort on every page (1.6 s on 2M rows).
--  * the unfiltered log (ORDER BY occurred_at DESC, id DESC LIMIT n): only the
--    per-server/per-player indexes and a BRIN existed, so a view without a
--    server filter scanned everything too (0.87 s on 2M rows).
--  * the weapon filter (`weapon ILIKE '%x%'`): no trigram index (1.3 s).
--
-- After: both orderings are one index walk per partition merged by a Merge
-- Append (1-6 ms on the same data); the weapon filter reads a pg_trgm GIN
-- index. pg_trgm comes from migration 0126.
--
-- combat_events is partitioned and large, so (docs/operations/migrations.md,
-- "Large tables") each index is declared on the parent with ONLY (metadata
-- only, invalid until every partition's index is attached) and built per
-- partition. A partition that is attached later (worker-event-partition, 0117)
-- gets its index from ATTACH PARTITION itself. The per-partition builds take a
-- SHARE lock on that partition until the migration commits; the migrator's
-- lock_timeout still bounds the wait for the lock, not the build.
--
-- Safe for the previous release: indexes only, never named by its queries. The
-- cost is write amplification on the combat ingest path (three more indexes;
-- the GIN one is the dearest): measured +58% on a 300k-row bulk insert on a
-- loaded dev machine, so keep the set small.
CREATE INDEX IF NOT EXISTS combat_events_occurred_at_id_idx
  ON ONLY combat_events (occurred_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS combat_events_damage_idx
  ON ONLY combat_events (damage DESC, id DESC) WHERE damage IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS combat_events_weapon_trgm_idx
  ON ONLY combat_events USING gin (weapon gin_trgm_ops);
--> statement-breakpoint
DO $$
DECLARE
  part name;
  definition record;
BEGIN
  FOR part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'combat_events'::regclass
  LOOP
    FOR definition IN
      SELECT * FROM (VALUES
        ('combat_events_occurred_at_id_idx', '_occurred_at_id_idx', '(occurred_at DESC, id DESC)'),
        ('combat_events_damage_idx', '_damage_idx', '(damage DESC, id DESC) WHERE damage IS NOT NULL'),
        ('combat_events_weapon_trgm_idx', '_weapon_trgm_idx', 'USING gin (weapon gin_trgm_ops)')
      ) AS v(parent_index, suffix, spec)
    LOOP
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I %s', part || definition.suffix, part, definition.spec);
      EXECUTE format('ALTER INDEX %I ATTACH PARTITION %I', definition.parent_index, part || definition.suffix);
    END LOOP;
  END LOOP;
END $$;
