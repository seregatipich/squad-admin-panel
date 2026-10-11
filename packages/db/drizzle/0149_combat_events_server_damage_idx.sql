-- Combat log `sort=damage` with a server filter (the server page's view):
-- 0144's (damage DESC, id DESC) index orders across every server, so a
-- one-server request walks it filtering out the other servers' rows (1.0 s on
-- a 5M-row benchmark). (server_id, damage DESC, id DESC) lets the server filter
-- and the ordering share one index walk per partition (5.8 ms there).
--
-- Declared and built like 0144: ONLY on the partitioned parent, per partition
-- here, and by ATTACH PARTITION for partitions attached later. The per-partition
-- builds take a SHARE lock on the partition until the migration commits.
--
-- Safe for the previous release: an index only. Like the other combat_events
-- indexes it adds write cost on the ingest path.
CREATE INDEX IF NOT EXISTS combat_events_server_damage_idx
  ON ONLY combat_events (server_id, damage DESC, id DESC) WHERE damage IS NOT NULL;
--> statement-breakpoint
DO $$
DECLARE
  part name;
BEGIN
  FOR part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'combat_events'::regclass
  LOOP
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON %I (server_id, damage DESC, id DESC) WHERE damage IS NOT NULL',
      part || '_server_damage_idx', part);
    EXECUTE format('ALTER INDEX combat_events_server_damage_idx ATTACH PARTITION %I', part || '_server_damage_idx');
  END LOOP;
END $$;
