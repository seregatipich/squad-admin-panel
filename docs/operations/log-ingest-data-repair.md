# Log-ingest data repair (ghost matches, open matches, self teamkills, bleed-out weapons, death causes, controller names, non-vehicle pawns)

Operator plan for correcting rows that older `worker-log-ingest` releases wrote wrongly. **No statement of this document has been run by hand against the stand or production** (the `matches_one_open_per_server` migration of step B ran on the stand with its deploy). Steps C, D, E, F, G and H were run in order on a throwaway Postgres 18 restored from a read-only dump of the development stand database (2026-10-26; the counts of D, G and H are under those steps), and every statement was also rehearsed on synthetic rows. Step A was rehearsed on synthetic rows only. Step B was also run on a restored copy of the pre-migration stand dump (2026-10-27): the migration closed the five ghost rounds exactly as the dry run predicts, the combat block counted and detached 2289 events, a second run changed 0 rows, and `negative_duration` stayed 0. Run it on a restored copy of the target database first, compare the counts with the dry run, and only then in a quiet window on the real one. The code fixes that stop new bad rows are already in the release; repairing before that release is deployed would be undone by the next round.

| Issue | Defect | Fixed in code | Repaired here |
|---|---|---|---|
| #191 | each round produced a zero-second "ghost" `matches` row holding the layer and a real row with `layer = NULL` | state-line dedupe in `LogIngestor` | step A |
| #186 | rounds left open forever; combat events attached to them | bounded close of an unknown start; combat lookup no longer falls through to an older open row; one open round per server (index); `log_lost` sweep | step B (rounds: the `matches_one_open_per_server` migration; events: by hand) |
| #195 (a) | self hits flagged as teamkills | store guard (earlier), every reader | step C |
| #184 | kills credited to the victim's pawn class | wound-to-death resolution in `LogIngestor` | step D |
| #195 (b) | deaths with no credited player carried no cause | `payload.cause_kind` on every new death | step H |
| #267 | players created named `BP_PlayerController_C_<n>` from `Wound()`/`Die()` attackers | `nameForNewPlayer` in `combat/store.ts` | step G |
| #288 | deployable, emplacement and unlisted pawns stored as `attacker_vehicle` | `isVehiclePawnClass` in `parsePossess`; the pawn is kept as `attacker_pawn` | step I |
| #271 | `server_daily_stats.teamkills` of old days counted wounds and damage rows as well as deaths | one death-only rule on every surface | step F |

Run them in this order, in one maintenance window, so the aggregates are rebuilt once against fully repaired data: A, B, C, D, G, H and I (they touch no aggregate, so they may also run on their own), then `pnpm db:dossier-reconcile --repair` ([dossier-repair.md](./dossier-repair.md)), then the `match_players` recompute of the affected matches and `pnpm db:server-daily-teamkills` (step F).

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

**Rounds (automatic, nothing to run).** The `matches_one_open_per_server` migration (see [migrations.md](./migrations.md)) closes every open `matches` row that has a successor on the same server, before it builds the partial unique index that allows one open round per server. The end is the first `match.ended` / `server.crashed` / `server.stopped` event between the two starts, else the successor's start, with the matching `end_reason` (`ended`, `server_crashed`, `server_restarted`), no winner and `duration_seconds` from that end. The newest round of a server is never touched by the migration, so a live round survives the deploy; if its log feed is dead, `worker-log-ingest` closes it as `log_lost` at the last log evidence once the log has been silent for `MATCH_LOG_SILENCE_HOURS` (24 h by default), at the first hourly sweep after the deploy (the sweep at start skips every server for the 10-minute grace period). Both are idempotent: a closed round is never selected again. Dry run of the migration's rule on the stand (read-only):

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

A downed player who dies is written with the victim's own pawn class (`BP_Soldier_*`) as the cause, so the kill sat on a pawn class instead of a weapon. The command credits such a death to the weapon of the **last `wound` or `damage` by the same attacker on the same victim** in the 300 s before it, unless the victim was revived or died in between, or a new round started or the server exited in between (live ingest forgets every wound at a new world and at a server exit). A `damage` line dealt after the victim was already downed (a `wound` of the victim in the 300 s before it, no revive or death since) is not the hit that downed the victim and is skipped, so a pistol shot at a downed player does not replace the rifle wound. It is the rule live ingest applies, and a test pins that both give the same weapons ([flows.md](../components/workers/log-ingest/flows.md)). A bleed-out is **not** credited to the last wounder as a kill: the death stays the victim's death and nobody's kill (decision on #195 b, see step H); only the weapon column changes.

Run the commands from the repository root. `--dump` goes with `--apply` only (`--dump` alone is refused: a dry run records nothing, and the file would block the next `--apply --dump` of the same name); it takes an absolute path, or a path relative to the directory `pnpm` was started in (`INIT_CWD`); keep the file outside the checkout.

```bash
pnpm db:combat-bleed-out-weapons                                    # dry run: counts per month, writes no row
pnpm db:combat-bleed-out-weapons --from 2026-09 --to 2026-10        # dry run of a month range
pnpm db:combat-bleed-out-weapons --apply --dump "$HOME/weapons-before-1.csv"   # commits, one transaction per month
```

- **What it changes:** `combat_events.weapon` of `death` rows that still carry a pawn class and have an attacker row. A self hit is resolved like any other (live ingest does the same): the column names the cause that downed the victim, while the aggregates and readers keep excluding self rows from kills and teamkills. Nothing else: the teamkill flag, `events` (append-only by convention) and the aggregates stay as they are, so run step E afterwards.
- **Two passes per month, one of them per death.** Every death that has an `events` row is resolved through `events.payload`, which sees every combat line, including those stored without a victim id (roster lag): the victim is keyed by display name, as live ingest keys it (`victim_name` is normalised like the live key: trimmed, whitespace collapsed, lower case), and the attacker by `attacker_player_id`. The `combat_events` death is linked to its `events` row by server, timestamp, attacker, victim id and weapon; the row changes only when every matching event gives the same weapon. Only a death with no `events` row (partition dropped, rows never written) is resolved by player id inside `combat_events`, where a hit stored without a victim id is invisible. A hit is looked up in one source only, never merged from both, so the answer cannot depend on which source happens to hold an older hit.
- **World changes and server exits.** Live ingest forgets every wound at `Bringing World` and at a server exit. The command ends the wound state at the same points, read from what the pipeline stores: the start of a round (`matches.started_at`, `events` kind `match.started`), a server exit (`events` kinds `server.stopped`, `server.crashed`) and the end of a round that a world change cut off (`matches.ended_at` with `end_reason` `server_crashed` or `server_restarted`). A hit before such a point is not credited to a death after it, and damage after it is not treated as dealt to an already downed victim. `Bringing World` itself leaves no row: in the usual flow (round ended, world changes, next round starts) it is represented by the start of the next round, which is later than the world change and so never credits more than live ingest does. The end of a round (`match.ended`, `end_reason = 'ended'`) is no barrier, as in live ingest.
- **Dry run first.** Without `--apply` nothing is written to `combat_events`: the month is planned in temporary tables inside a transaction that is rolled back, and `rowsChanged` is the size of the resolved set, the number an apply changes. The report has per month `candidates`, `resolvedById`, `resolvedByName`, `unresolved`, plus `rowsChanged`. The measurements of #184 on the stand (one server, one week, 12,048 kills on a pawn class) predict about 90 % resolved by id and up to 96 % with the name pass; the rest stay on the pawn class because no qualifying hit exists in the 300 s (the wound was never logged, a revive intervened, the wound itself was a pawn class). Compare the first run on the restored copy with those figures.
- **Rollback record.** `--apply` needs `--dump <file>` (an existing file is never overwritten: **use a new dump file for every attempt, such as `weapons-before-1.csv`, `-2.csv`, and keep all of them** until the rollback window is over; a rerun with a used name stops with `already exists` before any row is read or written; the file is created only after the database has answered, so a failed connection leaves nothing behind and the name stays free). The file gets `id,occurred_at,old_weapon,new_weapon` of every row of a month **before** that month commits and flushes the file to disk first, so no committed row is without its record, not even after a crash of the machine. Restore:

  ```bash
  psql "$DATABASE_URL" <<SQL
  CREATE TEMP TABLE weapons_before (id bigint, occurred_at timestamptz, old_weapon text, new_weapon text);
  \copy weapons_before FROM '$HOME/weapons-before-1.csv' CSV HEADER
  UPDATE combat_events c SET weapon = b.old_weapon
    FROM weapons_before b WHERE c.id = b.id AND c.occurred_at = b.occurred_at AND c.weapon = b.new_weapon;
  SQL
  ```

  Restore every dump file of the attempts, newest first.

- **Idempotent.** A changed row no longer carries a pawn class, so a second run reports `rowsChanged: 0`. A run that stops half-way (a month failed, a dump could not be written) has committed only whole months; run it again.
- **Retention.** The months to visit run from the month of the oldest candidate to the month of the newest one, so a dropped partition at either end is simply not visited (one in the middle is planned and reports zeros). A hit that lived in a dropped `combat_events` partition (`COMBAT_EVENTS_RETENTION_MONTHS`) or `events` partition (`EVENTS_RETENTION_MONTHS`, 24 months by default) cannot be found, and the death stays on the raw cause. The report names `oldestCombatEvent` and `oldestEvent`, and `unresolvedAtRetentionEdge` counts the unresolved deaths within 300 s after the oldest retained `combat_events` row, which are the ones whose hit may have been dropped. The name pass cannot see older than `oldestEvent`; the id pass has no such limit. Aggregates for months whose events are gone cannot be rebuilt either way: use `--retained-only` in step E when partitions were dropped ([dossier-repair.md](./dossier-repair.md)).
- **Month by month.** `--from` and `--to` (`YYYY-MM`) bound the run, so a large database can be repaired in slices; a hit from the end of the previous month is still found.
- **Same-millisecond ties.** The name pass orders by `occurred_at` alone (events carry no insertion order); the id pass by `(occurred_at, id)`. A wound logged after the death in the same millisecond is still credited, and a round start or a server exit in the same millisecond as a hit does not separate them. Two deaths of different victims in one millisecond whose events disagree are left alone rather than guessed; when only one of those victims has a qualifying hit, both deaths (same attacker, victim id missing on both) get that weapon, a case that needs a double bleed-out of one attacker in the same millisecond with roster lag. The name pass reads `events` from 600 s before the first day of the month, the window plus the window of the downing check.
- **Where the command still differs from live ingest.** The command credits a death that live ingest left on the pawn class when (1) a `Bringing World` that no round start follows before the death separates wound and death (it leaves no stored row; a test pins this case), or (2) live ingest had dropped the hit: it remembers at most 8 attackers per victim and 2048 victims at once and forgets everything when the ingestor restarts, while the command has none of these limits. The command leaves a death on the pawn class that live ingest credited when (3) the hit came from an attacker the roster did not know (`attacker_player_id` NULL, which the command cannot pair with the killer, where live ingest uses the EOS or Steam id), or (4) the hit was logged between `Bringing World` and the start of that round, because the round start is the barrier. Each is bounded by the 300 s window and one victim; the randomised test of `bleed-out-backfill-equivalence.test.ts` avoids all four and the same-millisecond ties.
- **Deaths by a non-player.** A death whose attacker has no `players` row (an AI bot, `attacker_player_id` NULL) is resolved by live ingest but is not a candidate here, because the stored row has no attacker to pair a hit with; it keeps the pawn class.

Rehearsal: the db tests (`packages/db/test/bleed-out-weapon-backfill.test.ts`) seed rows directly into a private Postgres 18 and cover each rule above, including the month boundary, the dump written before the commit, the rollback when the dump cannot be written, the dry run and the second run; `apps/workers/test/log-ingest/bleed-out-backfill-equivalence.test.ts` runs raw-log scenarios (a plain bleed-out, damage before and after the downing, the window edges, a revive, a self hit, a victim the panel does not know, ...) through live ingest and through the old release plus this command and compares the weapons. On a restored copy of the development stand database (dump of 2026-10-26 23:25 UTC, 17,930 deaths, 14,239 on a pawn class; 12,173 of the 15,611 kill-eligible deaths, 78.0 %) the dry run of the final code planned 12,172 changes (12,091 in September and 81 in October, all by name through `events`, none by player id because every death has an `events` row) in 6 s and left every row version, `xmin` and `ctid` of the death rows untouched; the apply changed the same 12,172 rows and left 475 of the 15,611 kill-eligible deaths (3.0 %) on a pawn class, and a second run changed 0. Restoring the dump file with the statement above put all 14,239 back, and a new apply with a new dump file changed 12,172 again. Every `old_weapon` in the dump was a pawn class and no `new_weapon` was. `pnpm db:dossier-reconcile --repair` then reported `total` 0 on the next dry run. The command has not been run against the stand itself or production.

## E. Rebuild the aggregates

After A to D and H are committed, follow [dossier-repair.md](./dossier-repair.md): dry run, dump, `pnpm db:dossier-reconcile --repair`. The reconcile reads `combat_events.weapon`, so it carries the new weapons and the cleared teamkill flags into `player_weapon_stats` in one pass. Before that run, `reconcileDossierAggregates` reports drift for every key whose weapon changed; do not run the windowed nightly check in between.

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

`eos_normalized` repeats `normalizePlayerName` for a hex id (leading digits are stripped, so `0002aaaa…` normalizes to `aaaa…`). Rollback: the `players` and `player_name_history` rows from the dump taken above. Rehearsal: on synthetic rows in a throwaway Postgres 18, a renamed player with a stale controller history row, a player with only the controller row and a normal player: the stale row was deleted, the second player got its EOS id as name in `players` and in the history, the normal player was untouched, both final counts were 0, and `ROLLBACK` restored the original rows. The counts 49, 189 and 49 are the figures the issue read from the stand database; on a restored copy of that database the statement printed the same counts and ended with 0 and 0 (it was not run on the stand itself).

## H. Cause of deaths without a credited player (#195 b)

Deaths written before `payload.cause_kind` existed have none. The statement gives them the value live ingest would have written (`classifyDeathCause`, `apps/workers/src/log-ingest/parser/combat.ts`), from what the payload holds: an attacker resolved to a player is `player`; no attacker and the victim's pawn as cause is `bleedout`; no attacker and any other cause is `world`; an unresolved attacker named `...AIController_C_<n>` is `ai`; any other unresolved attacker is `unknown`. Only `events` changes, and nothing reads the key for totals, so it needs no aggregate rebuild. Run it per month; the `NOT payload ? 'cause_kind'` guard makes a second run a no-op. A test (`apps/workers/test/log-ingest/cause-kind-repair.test.ts`) runs the `UPDATE` below, as written in this document, over events written by live ingest and requires the value live ingest wrote.

**Decision (#195 b): a bleed-out is not credited to the last wounder.** A death with no attacker, or whose attacker is a bot, stays the victim's death and nobody's kill. Crediting the last wounder would raise kills by at most 3.4 % of the stand's 12,669, would turn 246 of 430 candidate cases into teamkill credits, and has no reference behaviour (SquadJS drops these deaths). The issue recommends keeping them as deaths with an explicit cause and calls crediting a separate product option; `cause_kind: bleedout` and the wound state of #184 are what such a rule would use later.

```sql
BEGIN;

UPDATE events
   SET payload = payload || jsonb_build_object('cause_kind',
         CASE WHEN payload->>'attacker_player_id' IS NOT NULL THEN 'player'
              WHEN payload->>'attacker_name' IS NULL
                   THEN CASE WHEN payload->>'weapon' ~ '^BP_Soldiers?_'
                             THEN 'bleedout' ELSE 'world' END
              WHEN payload->>'attacker_name' ~ 'AIController_C_[0-9]+$' THEN 'ai'
              ELSE 'unknown' END)
 WHERE kind = 'combat_death' AND NOT payload ? 'cause_kind'
   AND occurred_at >= '2026-09-01' AND occurred_at < '2026-10-01';   -- one month per run

SELECT payload->>'cause_kind' AS cause_kind, count(*) FROM events
 WHERE kind = 'combat_death' AND occurred_at >= '2026-09-01' AND occurred_at < '2026-10-01'
 GROUP BY 1 ORDER BY 2 DESC;   -- stand week of #195: no attacker 1,332 (bleedout or world), ai 120

ROLLBACK;  -- COMMIT after the counts match the figures of the restored copy
```

Rehearsal: the test above, and on the restored copy of the development stand database: September 14,783 deaths became `player` 13,331, `bleedout` 1,327, `ai` 120 and `world` 5 (the 1,332 attacker-less deaths and the 120 bot deaths of the issue), October 3,147 deaths `player` 3,096, `bleedout` 50, `world` 1 (the statement updated 3,127: 20 deaths written by the fixed release already carried the key). A second run updated 0. Rollback: `UPDATE events SET payload = payload - 'cause_kind' WHERE kind = 'combat_death' AND occurred_at >= ... AND occurred_at < ...` removes the key from rows of the month, including rows written by the fixed release, which is harmless.

## I. Deployables and other non-vehicle pawns as vehicles (#288)

Before the fix, every pawn that is not a soldier was stored as the vehicle the player sat in: mortar base plates, tripod machine guns and other deployables (`SQDeployableChildActor_*`), emplacements (`BP_EmplacedDshk_Tripod`) and pawns the client export does not list as a vehicle. Live ingest now keeps `attacker_vehicle` only for a hull of the blueprint table or a turret pawn of `UNPAIRED_TURRET_CLASSES` (`isVehiclePawnClass`, [rule](../components/web/game-assets.md#turret-pawns)) and writes any other pawn raw as `attacker_pawn` in the event payload. The command repairs the old rows:

```bash
pnpm db:combat-non-vehicle-pawns                                   # dry run: counts per month, writes nothing
pnpm db:combat-non-vehicle-pawns --apply --dump non-vehicle-pawns.csv   # one transaction per month
```

`--from` and `--to` (`YYYY-MM`) bound the months. For every `attacker_vehicle` value of `combat_events` and every `events` payload (`combat_damage`, `combat_wound`, `combat_death`, `vehicle_destroyed`, `vehicle_damage`) that is not a vehicle pawn it sets the column or key to NULL and moves the value to `events.payload.attacker_pawn`. The dump (`table,id,occurred_at,old_attacker_vehicle`) is written and flushed before each month commits; the run is idempotent (a second run plans and changes 0 rows). Afterwards run step E (`pnpm db:dossier-reconcile --repair`) so `player_vehicle_stats` and `player_vehicle_kills` drop the deployable ids. Rollback: restore the old values from the dump by `id`; the payload key stays and is harmless. The test `packages/db/test/non-vehicle-pawn-repair.test.ts` runs the command on synthetic rows. Rehearsal on a restore of the development stand database cut at 2026-10-26 (2,915 `attacker_vehicle` rows): the dry run planned 275 `combat_events` and 275 `events` rows (237 deployables, 14 `BP_EmplacedDshk_Tripod*`, 24 of `BP_ZU23Vehicle_Base*` and `BP_BTR_Passenger`), `--apply --dump` changed the same 275 and wrote 550 dump lines, a second run planned 0, restoring the dump by `id` brought back all 237 deployable values, and step E left no `SQDeployableChildActor_*` id in `player_vehicle_stats` (20 rows before). On the uncut copy the dry run also plans the mortar base plates of 2026-10-27 (1,386 rows).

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
