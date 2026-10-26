# Log-ingest data repair (ghost matches, open matches, self teamkills, bleed-out weapons, controller names)

Operator plan for correcting rows that older `worker-log-ingest` releases wrote wrongly. **Nothing in this document has been run against a real database.** Every statement was rehearsed only on synthetic rows in a throwaway Postgres 18 (the rehearsal data is described under each step). Run it on a restored copy of the target database first, compare the counts with the dry run, and only then in a quiet window on the real one. The code fixes that stop new bad rows are already in the release; repairing before that release is deployed would be undone by the next round.

| Issue | Defect | Fixed in code | Repaired here |
|---|---|---|---|
| #191 | each round produced a zero-second "ghost" `matches` row holding the layer and a real row with `layer = NULL` | state-line dedupe in `LogIngestor` | step A |
| #186 | rounds left open forever; combat events attached to them | bounded close of an unknown start; combat lookup no longer falls through to an older open row; one open round per server (index); `log_lost` sweep | step B (rounds: the `matches_one_open_per_server` migration; events: by hand) |
| #195 (a) | self hits flagged as teamkills | store guard (earlier), every reader | step C |
| #184 | kills credited to the victim's pawn class | wound-to-death resolution in `LogIngestor` | step D |
| #267 | players created named `BP_PlayerController_C_<n>` from `Wound()`/`Die()` attackers | `nameForNewPlayer` in `combat/store.ts` | step G |
| #271 | `server_daily_stats.teamkills` of old days counted wounds and damage rows as well as deaths | one death-only rule on every surface | step F |

Run them in this order, in one maintenance window, so the aggregates are rebuilt once against fully repaired data: A, B, C, D, G (it touches no aggregate, so it may also run on its own), then `pnpm db:dossier-reconcile --repair` ([dossier-repair.md](./dossier-repair.md)), then the `match_players` recompute of the affected matches and `pnpm db:server-daily-teamkills` (step F).

## Before you start

1. Dump what the steps change. Name the dump files in the report.
   ```bash
   pg_dump --data-only -t matches -t match_players -t players -t player_name_history "$DATABASE_URL" > matches-before-repair.sql
   psql "$DATABASE_URL" -c "\copy (SELECT id, occurred_at, match_uuid, weapon, is_teamkill FROM combat_events WHERE match_uuid IS NOT NULL OR weapon ~ '^BP_Soldiers?_' OR is_teamkill) TO 'combat-before-repair.csv' CSV"
   ```
2. Take the dossier aggregate dump from [dossier-repair.md](./dossier-repair.md) as well.
3. Every statement below runs inside `BEGIN ... ROLLBACK`; the last line of each block is `ROLLBACK`. Replace it with `COMMIT` only after the printed counts match the dry run on the restored copy.
4. `combat_events` and `events` are partitioned and large. Run the `UPDATE`s on them out of band, not inside a migration, and in batches by month (`AND occurred_at >= ... AND occurred_at < ...`) if a single statement is too slow.

## A. Merge the ghost matches (#191)

A ghost is a row with `duration_seconds = 0`, `end_reason = 'server_restarted'` and a layer, followed within one second by a row of the same server without a layer. The ghost carries the `map`, `game_mode` and `is_seed` that the parser derived from the same layer, so the real row copies them instead of re-deriving. Ghosts with no real row after them (the second `open` had the same millisecond and was dropped by `ON CONFLICT`) are the only record of their round: they are left alone.

```sql
BEGIN;

CREATE TEMP TABLE ghost_pairs ON COMMIT DROP AS
WITH ordered AS (
  SELECT id, layer, duration_seconds, end_reason, started_at,
         lead(id) OVER w AS next_id,
         lead(started_at) OVER w AS next_started_at,
         lead(layer) OVER w AS next_layer
  FROM matches
  WINDOW w AS (PARTITION BY server_id ORDER BY started_at, id)
)
SELECT id AS ghost_id, next_id AS real_id
FROM ordered
WHERE duration_seconds = 0 AND end_reason = 'server_restarted' AND layer IS NOT NULL
  AND next_id IS NOT NULL AND next_layer IS NULL
  AND next_started_at - started_at < interval '1 second';

SELECT count(*) AS ghost_pairs FROM ghost_pairs;          -- dry run on the stand: expect 43

UPDATE matches r
   SET layer = g.layer, map = g.map, game_mode = g.game_mode, is_seed = r.is_seed OR g.is_seed
  FROM ghost_pairs p JOIN matches g ON g.id = p.ghost_id
 WHERE r.id = p.real_id AND r.layer IS NULL;

UPDATE combat_events c SET match_uuid = p.real_id
  FROM ghost_pairs p WHERE c.match_uuid = p.ghost_id;

SELECT count(*) AS ghost_match_players_must_be_0
  FROM match_players WHERE match_id IN (SELECT ghost_id FROM ghost_pairs);

DELETE FROM matches WHERE id IN (SELECT ghost_id FROM ghost_pairs);
```

`match_players` rows of a deleted match cascade; abort if `ghost_match_players_must_be_0` is not 0 (the roster filter keeps ghosts empty, `filterRosterByPlaySeconds`). `events` rows with `correlation_id` of a ghost are append-only history and stay; filter in readers if they matter. Rehearsal: two ghost/real pairs, one orphan ghost and one open round: 2 pairs found, 2 rows updated, 2 ghosts deleted, the orphan kept.

## B. Close the rounds whose end was lost (#186)

Two parts: the rounds are closed by the release itself, the combat events they captured are detached by hand.

**Rounds (automatic, nothing to run).** The `matches_one_open_per_server` migration (see [migrations.md](./migrations.md)) closes every open `matches` row that has a successor on the same server, before it builds the partial unique index that allows one open round per server. The end is the first `match.ended` / `server.crashed` / `server.stopped` event between the two starts, else the successor's start, with the matching `end_reason` (`ended`, `server_crashed`, `server_restarted`), no winner and `duration_seconds` from that end. The newest round of a server is never touched by the migration, so a live round survives the deploy; if its log feed is dead, `worker-log-ingest` closes it as `log_lost` at the last log evidence once the log has been silent for `MATCH_LOG_SILENCE_HOURS` (24 h by default), within the first sweep after the deploy. Both are idempotent: a closed round is never selected again. Dry run of the migration's rule on the stand (read-only):

```sql
SELECT m.id, m.started_at,
       (SELECT min(x.started_at) FROM matches x
         WHERE x.server_id = m.server_id AND x.started_at > m.started_at) AS next_start
  FROM matches m WHERE m.ended_at IS NULL ORDER BY m.started_at;   -- stand: 6 rows, 5 with a successor
```

**Combat events (by hand, after the migration and step A).** Events that a round captured after its end are detached (`match_uuid = NULL`): they belong to no round, or to the successor, which the next recompute decides. The rule is general and re-runnable: an event may not lie after the end of the round it points at.

```sql
BEGIN;
SELECT count(*) AS attached_after_end
  FROM combat_events c JOIN matches m ON m.id = c.match_uuid
 WHERE m.ended_at IS NOT NULL AND c.occurred_at > m.ended_at;   -- stand: expect 2289

UPDATE combat_events c SET match_uuid = NULL
  FROM matches m
 WHERE c.match_uuid = m.id AND m.ended_at IS NOT NULL AND c.occurred_at > m.ended_at;   -- same count

SELECT count(*) FILTER (WHERE ended_at IS NULL) AS still_open,
       count(*) FILTER (WHERE duration_seconds < 0) AS negative_duration
  FROM matches;
SELECT server_id FROM matches WHERE ended_at IS NULL GROUP BY 1 HAVING count(*) > 1;   -- no rows

ROLLBACK;  -- COMMIT after the counts match the dry run on the restored copy
```

Expected on the stand data of #186: `attached_after_end` 2289, then 0 on a second run; `still_open` at most 1 per server (the last round, until the sweep closes it as `log_lost`); `negative_duration` 0. Rehearsal (synthetic rows): the dry run counted the events past a round's end, the update detached exactly those, a second run changed 0 rows, and events inside the window kept their match.

## C. Self hits flagged as teamkills (#195 a)

```sql
BEGIN;

SELECT event_type, count(*) AS self_teamkill_rows
  FROM combat_events WHERE is_teamkill AND attacker_player_id = victim_player_id GROUP BY 1;  -- stand: death 84, wound 336

UPDATE combat_events SET is_teamkill = false
 WHERE is_teamkill AND attacker_player_id = victim_player_id;                                  -- stand: 420

UPDATE events
   SET payload = jsonb_set(jsonb_set(payload, '{is_teamkill}', 'false'), '{is_suicide}', 'true')
 WHERE kind IN ('combat_death', 'combat_wound')
   AND payload->>'is_teamkill' = 'true'
   AND payload->>'attacker_player_id' = payload->>'victim_player_id';                           -- stand: 420

ROLLBACK;
```

The only trigger on `events` is `AFTER INSERT`, so the update notifies nobody. Rehearsal: a self death and a self wound flagged as teamkills were cleared, a genuine teamkill kept its flag.

`server_daily_stats.teamkills` for the retained window must be recomputed afterwards (step F), and `match_players` for the matches that held the self deaths (step F). The teamkill definition is settled: only `death` rows count, on every surface (#271, [flows.md](../components/workers/log-ingest/flows.md)); wounds are never counted, whether or not the victim died.

## D. Weapon of bleed-out deaths (#184)

The last wound of the same attacker on the same victim within 300 s, with a real weapon and no revive of the victim in between. Deaths whose victim id is NULL (the victim was not resolved from the roster) are not touched by this id-based statement; the name-based variant through `events.payload->>'victim_name'` resolves about 6 % more and needs its own rehearsal on a restored copy.

```sql
BEGIN;

CREATE TEMP TABLE weapon_backfill ON COMMIT DROP AS
SELECT d.id, d.occurred_at, d.weapon AS old_weapon, w.weapon AS new_weapon
FROM combat_events d
JOIN LATERAL (
  SELECT w.weapon
    FROM combat_events w
   WHERE w.event_type = 'wound'
     AND w.victim_player_id = d.victim_player_id
     AND w.attacker_player_id = d.attacker_player_id
     AND w.occurred_at <= d.occurred_at
     AND w.occurred_at >= d.occurred_at - interval '300 seconds'
     AND w.weapon IS NOT NULL AND w.weapon !~ '^BP_Soldiers?_'
     AND NOT EXISTS (
       SELECT 1 FROM combat_events r
        WHERE r.event_type = 'revive' AND r.victim_player_id = d.victim_player_id
          AND r.occurred_at > w.occurred_at AND r.occurred_at <= d.occurred_at)
   ORDER BY w.occurred_at DESC, w.id DESC
   LIMIT 1
) w ON true
WHERE d.event_type = 'death' AND d.weapon ~ '^BP_Soldiers?_'
  AND d.attacker_player_id IS NOT NULL AND d.victim_player_id IS NOT NULL
  AND d.attacker_player_id <> d.victim_player_id;

SELECT old_weapon, new_weapon, count(*) FROM weapon_backfill GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20;
SELECT count(*) AS rows_to_update FROM weapon_backfill;    -- stand, id-based: about 10,800 of 12,048 pawn kills

UPDATE combat_events c SET weapon = b.new_weapon
  FROM weapon_backfill b WHERE c.id = b.id AND c.occurred_at = b.occurred_at;

ROLLBACK;
```

`events.payload.weapon` of historic deaths keeps the raw pawn class (nothing reads it for weapons). The raw value is also in the CSV dump, which is the rollback: `UPDATE combat_events SET weapon = <csv weapon> WHERE id = <csv id> AND occurred_at = <csv occurred_at>`. Rehearsal: of five pawn-cause deaths only the one with a same-attacker wound inside 300 s and no revive was changed; a different attacker, a revive in between and a wound older than 300 s were left alone.

## E. Rebuild the aggregates

After A to D are committed, follow [dossier-repair.md](./dossier-repair.md): dry run, dump, `pnpm db:dossier-reconcile --repair`. The reconcile reads `combat_events.weapon`, so it carries the new weapons and the cleared teamkill flags into `player_weapon_stats` in one pass. Before that run, `reconcileDossierAggregates` reports drift for every key whose weapon changed; do not run the windowed nightly check in between.

## F. `match_players` and daily statistics

`match_players.kills/deaths/teamkills/wounds` of the matches touched by C (and by A, whose combat events were re-pointed) are computed from `events.payload` at match close (`applyMatchCombatStats`). Recompute them for the affected match ids by re-running the close path (`handleMatchClose`) for those matches, or accept the stored drift. Dry run first:

```sql
SELECT m.id, m.started_at
FROM matches m
WHERE EXISTS (SELECT 1 FROM events e
               WHERE e.server_id = m.server_id AND e.kind = 'combat_death'
                 AND e.occurred_at BETWEEN m.started_at AND m.ended_at
                 AND e.payload->>'is_suicide' = 'true');
```

Then correct `server_daily_stats.teamkills` for every stored day. The worker rebuilds only yesterday and today, and since #271 the figure counts `death` rows only (before, a wound and a death of one teamkill counted twice, and a damage row once more), so every older day of a database that already holds combat events is too high until this runs. Run it once after the release is deployed and after steps C and D, before or after the dossier rebuild (they do not depend on each other). It rewrites that one column, touches no other `server_daily_stats` column, and a second run changes nothing:

```bash
pnpm db:server-daily-teamkills                                  # every stored day
pnpm db:server-daily-teamkills --from 2026-09-01 --to 2026-10-25   # or a window
```

It rewrites a day only while that server still has combat rows on it. A stored day whose `combat_events` are gone (`COMBAT_EVENTS_RETENTION_MONTHS`, a dropped partition) keeps its figure: the aggregate outlives the partitions, and the figure of such a day cannot be rebuilt. It prints `{ fromDay, toDay, rowsChanged }`. Run both queries before and after:

```sql
SELECT sum(teamkills) AS total FROM server_daily_stats;
SELECT coalesce(sum(s.teamkills), 0) AS without_events
FROM server_daily_stats s
WHERE NOT EXISTS (SELECT 1 FROM combat_events e
                  WHERE e.server_id = s.server_id
                    AND e.occurred_at >= s.day::timestamp AT TIME ZONE 'UTC'
                    AND e.occurred_at < (s.day + 1)::timestamp AT TIME ZONE 'UTC');
```

`total` falls or stays equal, and `without_events` is identical before and after: a lower `without_events` means the run wrote zeros over days it could not recount, so restore the dump and stop. A second run reports `rowsChanged: 0`. Rollback: take `pg_dump --data-only -t server_daily_stats > server_daily_stats.before.sql` before the first run and restore that table from it; the previous release has no such command and its worker recomputes only yesterday and today, so it cannot put the old figures back. Pass the flags directly (`pnpm db:server-daily-teamkills --from 2026-09-01`); a literal `--` before them is accepted too.

## G. Players named after a controller (#267)

Before the fix, a player first seen as the attacker of a `Wound()` or `Die()` line was created with the PlayerController token (`BP_PlayerController_C_2130401015`) as `canonical_name` and as the first `player_name_history` row. Players the RCON sync has seen since were renamed, but their history keeps the controller row. The statement below gives the still-controller-named players their EOS id as a provisional name (the same value the fixed code uses; the RCON sync replaces it on its next sight of the player, `rcon/persist.ts`), and removes the controller names from the history. `audit_log` is append-only and keeps the original `player.created` context.

```sql
BEGIN;

CREATE TEMP TABLE controller_named ON COMMIT DROP AS
SELECT id, eos_id,
       lower(coalesce(nullif(regexp_replace(eos_id, '^[^[:alpha:]]+', ''), ''), eos_id)) AS eos_normalized
  FROM players
 WHERE canonical_name ~ '^BP_.*PlayerController.*_C_[0-9]+$' AND eos_id IS NOT NULL;

SELECT count(*) AS still_controller_named FROM controller_named;                    -- stand: expect 49
SELECT count(*) AS controller_named_without_eos
  FROM players WHERE canonical_name ~ '^BP_.*PlayerController.*_C_[0-9]+$' AND eos_id IS NULL;  -- must be 0

DELETE FROM player_name_history
 WHERE name ~ '^BP_.*PlayerController.*_C_[0-9]+$'
   AND player_id NOT IN (SELECT id FROM controller_named);                          -- stand: expect 189

UPDATE player_name_history h SET name = c.eos_id, name_normalized = c.eos_normalized
  FROM controller_named c
 WHERE h.player_id = c.id AND h.name ~ '^BP_.*PlayerController.*_C_[0-9]+$';       -- stand: expect 49

UPDATE players p SET canonical_name = c.eos_id, canonical_name_normalized = c.eos_normalized,
                     updated_at = now()
  FROM controller_named c WHERE p.id = c.id;                                          -- stand: expect 49

SELECT (SELECT count(*) FROM players WHERE canonical_name ~ '^BP_.*PlayerController.*_C_[0-9]+$') AS players_left,
       (SELECT count(*) FROM player_name_history WHERE name ~ '^BP_.*PlayerController.*_C_[0-9]+$') AS history_left;  -- both must be 0

ROLLBACK;
```

`eos_normalized` repeats `normalizePlayerName` for a hex id (leading digits are stripped, so `0002aaaa…` normalizes to `aaaa…`). Rollback: the `players` and `player_name_history` rows from the dump taken above. Rehearsal: on synthetic rows in a throwaway Postgres 18, a renamed player with a stale controller history row, a player with only the controller row and a normal player: the stale row was deleted, the second player got its EOS id as name in `players` and in the history, the normal player was untouched, both final counts were 0, and `ROLLBACK` restored the original rows. The counts 49, 189 and 49 are the figures the issue read from the stand database; the statement was not run there.

## Verify and roll back

After steps A and B on the stand data of #191 / #186 the check below must print `zero_second` 7 (the orphan ghosts), `still_open` at most one per server, `negative_duration` 0 and `layer_null` only for rounds that never had a `Bringing World` line:

```sql
SELECT count(*) FILTER (WHERE duration_seconds = 0) AS zero_second,
       count(*) FILTER (WHERE ended_at IS NULL) AS still_open,
       count(*) FILTER (WHERE duration_seconds < 0) AS negative_duration,
       count(*) FILTER (WHERE layer IS NULL) AS layer_null
  FROM matches;
```

After the commit, run the read-only queries of #186 (open rows, servers with more than one open round, events attached after the successor started) and #191 (zero-second rows, rows without a layer): the counts must match the figures in this document. Roll back from the dumps taken above: `players` and `player_name_history` for step G, `matches` from `matches-before-repair.sql` (truncate the affected rows first), `combat_events` columns from the CSV.
