# Dossier aggregate repair

Operator procedure for correcting the per-player dossier aggregates (`player_weapon_stats`, `player_vehicle_stats`, `player_vehicle_kills`) from `combat_events`. Nothing runs it automatically, and no worker reports drift on a schedule.

Run it deliberately, in a quiet window, from a checkout of the repository that has `DATABASE_URL` pointing at the panel database (for the host-published port see "Applying migrations manually" in [migrations.md](./migrations.md)). Do not run it against a database you have not dumped first.

## Why it is needed

Rows that older log-ingest releases wrote wrongly (self hits flagged as teamkills, kills credited to a pawn class) are repaired first by [log-ingest-data-repair.md](./log-ingest-data-repair.md), so the rebuild runs once. Before commit `7a87b751` a death whose victim is the attacker (own grenade, own vehicle wreck) was counted as a kill in `player_weapon_stats.kills` and `player_vehicle_stats.kills`, so older rows may be too high. Team damage and self-inflicted damage (`damage` rows whose victim is a teammate or the attacker) were likewise folded into `shots_events`, `damage` and the vehicle damage before #271; the repair removes them. New events add no drift; only old rows need correcting.

## What the repair rewrites

`reconcileDossierAggregates(sql, { repair: true })` (`packages/db/src/dossier/aggregate.ts`):

- measures drift first and changes nothing when there is none;
- otherwise, in one transaction, takes `SHARE ROW EXCLUSIVE` on the three tables, `DELETE`s every row of each and inserts the totals recomputed from `combat_events` (all rows still present in the table, in all partitions);
- **replaces** totals, it does not add to them. A key whose stored count is higher than its retained events (a suicide counted as a kill, but also kills whose events are no longer in `combat_events`) goes **down**, and a key with no retained event at all is **deleted**;
- blocks the log-ingest writers' aggregate upserts, and therefore their transactions, until it commits. Ingest resumes by itself afterwards; the run time grows with the size of `combat_events`.

With `retainedOnly` (`--retained-only`) the same rebuild is limited to the players whose whole history is still in `combat_events`: players first seen (`players.first_seen_at`) no earlier than the oldest retained event, so none of their events can have been dropped with an aged-out partition. Their rows are deleted and rebuilt; every other player's rows are neither counted as drift nor touched.

## Data-loss risk

The aggregates were designed to outlive `combat_events` partitions, so for a player with older events the stored total is the only record of them. A full repair erases that record.

Check whether anything has been dropped before choosing a mode. `worker-event-partition` does not drop `combat_events` partitions (its `DEFAULT_BACKED_MONTHLY_TABLES` note says no retention policy is adopted), but a partition may have been removed by hand or by a later policy:

```bash
docker compose exec -T postgres psql -U admin -d admin -c \
  "SELECT inhrelid::regclass AS partition FROM pg_inherits WHERE inhparent = 'combat_events'::regclass ORDER BY 1"
docker compose exec -T postgres psql -U admin -d admin -c \
  "SELECT min(occurred_at) AS oldest_event, (SELECT min(first_seen_at) FROM players) AS oldest_player FROM combat_events"
```

- The monthly partitions run unbroken from the first month the panel logged combat events, and `oldest_event` is that first month: nothing was dropped, the full repair loses nothing.
- A month is missing, or the oldest partition is newer than the deployment: use `--retained-only`.

## Procedure

1. **Back up the three tables** (restorable on their own; they reference only `players`):

   ```bash
   mkdir -p ~/backups
   docker compose exec -T postgres pg_dump -U admin -d admin -Fc \
     -t player_weapon_stats -t player_vehicle_stats -t player_vehicle_kills \
     > ~/backups/dossier-pre-repair-$(date -u +%Y%m%dT%H%M%SZ).dump
   chmod 600 ~/backups/dossier-pre-repair-*.dump
   ```

2. **Dry run** (no flag means report only; it prints the per-table drift counts and `"repaired": false`):

   ```bash
   pnpm db:dossier-reconcile                  # every stored row
   pnpm db:dossier-reconcile --retained-only  # only what a safe repair would rewrite
   ```

   A large gap between the two totals means many players have history older than the retained events; those rows would not be touched by `--retained-only`.

3. **Estimate the effect** (read-only). Suicides still in the log, an upper bound for the over-count a repair removes:

   ```bash
   docker compose exec -T postgres psql -U admin -d admin -c \
     "SELECT count(*) AS suicides FROM combat_events WHERE event_type = 'death' AND attacker_player_id = victim_player_id"
   ```

4. **Repair**, in a quiet window:

   ```bash
   pnpm db:dossier-reconcile --repair --retained-only   # safe: players whose history is fully retained
   pnpm db:dossier-reconcile --repair                   # full: only after the partition check above shows nothing was dropped
   ```

   The command prints the drift it found and `"repaired": true`. Run one mode; the full repair also covers what `--retained-only` would have done.

5. **Verify**:
   - repeat the matching dry run (`pnpm db:dossier-reconcile --retained-only` after a safe repair, `pnpm db:dossier-reconcile` after a full one): `"total": 0`;
   - spot-check one player: the sum of `kills` over their `player_weapon_stats` rows equals the number of their `death` events that are neither teamkills nor suicides;
   - the next nightly guard run emits no `dossier_reconcile.drift_detected` event.

## Rollback

Restore the dump taken in step 1. The tables are replaced as a whole, so stop log-ingest first (`docker compose stop worker-log-ingest`) and start it again afterwards; events it folds in between the dump and the restore are lost from the aggregates and are recovered by a dry run followed by a `--retained-only` repair:

```bash
docker compose exec -T postgres pg_restore -U admin -d admin --clean --if-exists --single-transaction \
  < ~/backups/dossier-pre-repair-<UTC time>.dump
```

### After rolling the release back

The rebuilt aggregates follow the rules of the release that ran the repair. If the release is rolled back to one before #271, new `damage` events fold team damage and self-inflicted damage into `shots_events`, `damage` and the vehicle damage again, and the full drift check (`pnpm db:dossier-reconcile`, run by the previous release's code or by this one) reports those players as drift. That is expected, not a failure of the repair: repeat the dry run, and repair again once the release is forward again. Kills and teamkills are not affected, they never counted `damage` rows.

## Related

- [Data model](../components/db/data-model.md): the three aggregate tables.
