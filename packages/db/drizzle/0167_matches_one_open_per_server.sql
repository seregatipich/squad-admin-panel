-- At most one open round per server, and the `log_lost` end reason (issue #186).
--
-- A round whose end line was lost stayed open forever: nothing forbade several open `matches`
-- rows per server, so ghosts piled up beside their successors and the stand held six of them. The
-- partial unique index makes that impossible; the application now closes a round on `match.ended`
-- even after a re-attach, inserts a replayed older round already closed, and a periodic sweep closes
-- a round whose log feed went silent as `log_lost` ("the end is not known").
--
-- Order matters: the open rows that have a successor are closed first, from the log's own evidence
-- (the first `match.ended` / `server.crashed` / `server.stopped` event between the round's start and
-- its successor's start, else the successor's start as `server_restarted`), then the index is built.
-- The newest round of a server has no successor and is never touched here, so a live round survives
-- the deploy and at most one open row per server is left for the index. The combat events a ghost
-- captured stay as they are: `combat_events` is large and partitioned, so detaching them is the
-- out-of-band step B of docs/operations/log-ingest-data-repair.md.
--
-- Safe for the previous release: it still runs `closeStaleMatches` before `openMatch`, so its normal
-- path never opens a second row; the one edge that would (a replayed older `open` next to the live
-- round) raises 23505, which the worker logs as `match assembly failed` without crashing. It never
-- writes `log_lost` and reads `end_reason` as free text. No column changes. Every statement can run
-- again: the closing step only selects rows that are still open and have a successor.

ALTER TABLE "matches" DROP CONSTRAINT IF EXISTS "matches_end_reason_enum";--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_end_reason_enum" CHECK (end_reason IN ('ended','server_crashed','server_restarted','log_lost'));--> statement-breakpoint
WITH open_rows AS (
  SELECT m.id, m.server_id, m.started_at,
         (SELECT min(x.started_at) FROM matches x
           WHERE x.server_id = m.server_id AND x.started_at > m.started_at) AS next_start
    FROM matches m
   WHERE m.ended_at IS NULL
), plan AS (
  SELECT o.id, o.started_at,
         -- LEAST ignores NULL: without evidence the successor's start is the end.
         least(ev.occurred_at, o.next_start) AS new_ended_at,
         CASE ev.kind WHEN 'match.ended' THEN 'ended'
                      WHEN 'server.crashed' THEN 'server_crashed'
                      ELSE 'server_restarted' END AS new_end_reason
    FROM open_rows o
    LEFT JOIN LATERAL (
      SELECT e.kind, e.occurred_at FROM events e
       WHERE e.server_id = o.server_id
         AND e.kind IN ('match.ended', 'server.crashed', 'server.stopped')
         AND e.occurred_at > o.started_at AND e.occurred_at < o.next_start
       ORDER BY e.occurred_at LIMIT 1) ev ON true
   WHERE o.next_start IS NOT NULL
)
UPDATE "matches" m
   SET ended_at = p.new_ended_at,
       end_reason = p.new_end_reason,
       winner = NULL,
       duration_seconds = floor(extract(epoch FROM p.new_ended_at - m.started_at))::int
  FROM plan p
 WHERE m.id = p.id AND m.ended_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "matches_one_open_per_server_key" ON "matches" USING btree ("server_id") WHERE ended_at IS NULL;
