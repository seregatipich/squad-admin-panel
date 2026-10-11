-- Chat archive `flaggedOnly=true` (GET /api/v1/chat/messages): flagged rows are
-- a small share of chat_messages, so walking the newest-first index and
-- discarding the unflagged ones reads many rows per flagged hit (56 ms for a
-- 2% flag rate on 1.5M rows, proportionally more for a rarer flag). A partial
-- index holds only the flagged rows in the same (sent_at DESC, id DESC) order.
--
-- chat_messages is partitioned and large, so the index is declared on the
-- parent with ONLY and built per partition, as in 0144; ATTACH PARTITION builds
-- it for partitions attached later (worker-event-partition, 0117). The
-- per-partition builds take a SHARE lock on the partition until the migration
-- commits; a partial index over few rows builds quickly.
--
-- Safe for the previous release: an index only. Write cost applies to flagged
-- rows alone.
CREATE INDEX IF NOT EXISTS chat_messages_flagged_sent_idx
  ON ONLY chat_messages (sent_at DESC, id DESC) WHERE is_flagged;
--> statement-breakpoint
DO $$
DECLARE
  part name;
BEGIN
  FOR part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'chat_messages'::regclass
  LOOP
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON %I (sent_at DESC, id DESC) WHERE is_flagged',
      part || '_flagged_sent_idx', part);
    EXECUTE format('ALTER INDEX chat_messages_flagged_sent_idx ATTACH PARTITION %I', part || '_flagged_sent_idx');
  END LOOP;
END $$;
