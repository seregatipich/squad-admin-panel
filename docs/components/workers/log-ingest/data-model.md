# worker-log-ingest — Data model

## Postgres reads

`servers` (`id`, `status`; only `running`/`starting` get a tail, polled every 15 s) joined with `server_settings` (`beacon_port`, which identifies `server.ready`: Squad binds many ports, only the beacon port signals readiness).

## Postgres reads and writes (container log cursor)

`container_log_cursors` (`server_id` primary key, `ON DELETE CASCADE`; `last_line_at` text, Docker's RFC 3339 timestamp of the last line handed over, padded to 9 fraction digits; `container_id` text, the container's Docker id when it was stored (`''` when the bridge reported none); `updated_at`). Read before a container tail dials (the bridge gets `since` = `last_line_at` − 10 min, the parser's context window, unless the container was recreated, i.e. both ids are non-empty and differ, or the value does not parse or lies more than a minute ahead of the clock, in which case the row is deleted) and upserted at most every 5 s while lines flow and once when the tail stops; the upsert only moves `last_line_at` forward for one `container_id`. Flow: [flows.md](./flows.md#log-tail-per-server).

## Postgres writes (combat store)

`src/combat/store.ts` persists combat log lines. Player resolution may `INSERT` into `players`, `player_name_history` and `audit_log` (a new EOS/Steam identity), committed before the event transaction. Each combat/vehicle line then writes in one transaction:

| Table | Write |
|---|---|
| `events` | generic envelope (`combat_death`/`combat_damage`/`combat_wound`/`combat_revive`/`vehicle_destroyed`/`vehicle_damage`), `onConflictDoNothing` on `(event_id, occurred_at)` |
| `combat_events` | typed raw feed row; `match_id` is left `NULL` (column is `bigint`, log-ingest resolves a `uuid`) |
| `player_weapon_stats`, `player_vehicle_stats`, `player_vehicle_kills` | incremental dossier aggregate fold (`applyCombatEventToDossier`); vehicle ids are stored as the catalog id when the class is in the blueprint table, `combat_events` keeps the class as logged ([game-assets](../../web/game-assets.md#vehicle-ids-and-vehicle_catalog)) |

**What `weapon` means.** On a `wound` or `damage` row it is the `caused by` token without its instance suffix (`BP_AK74M`); a `wound` caused by a pawn class stores `NULL`. On a `death` row it is **the weapon that downed the victim**, not the token of the `Die()` line: Squad writes the victim's own soldier pawn class (`BP_Soldier_*`) there when a downed player dies, so the ingestor replaces it with the weapon of the last `Wound()` (or `ActualDamage` dealt before the victim was downed) of the same attacker within 300 s ([flows.md](./flows.md#weapon-of-a-death-184-195)). A death with no such hit keeps the raw token, a death caused by a real weapon, deployable or projectile is never replaced. The same value is in `events.payload.weapon`, the dossier fold (`player_weapon_stats.weapon`), the live frame and the teamkill and match-timeline readers; the raw token is kept in `events.payload.cause` whenever it differs. `events.payload.cause_kind` (`player`, `bleedout`, `world`, `ai`, `unknown`) names the cause of every new death. Rows written before the fix are rewritten by `pnpm db:combat-bleed-out-weapons` ([repair steps D and H](../../../operations/log-ingest-data-repair.md)).

The `combat_events` insert and the aggregate fold run only when the `events` insert actually inserted, so an offset replay never double-counts; an error rolls back all three. The Redis live-bus publish stays outside the transaction. Aggregate table shapes: [db/data-model.md](../../db/data-model.md); batching: [flows.md](./flows.md#combat--vehicle-events).

## Postgres writes (ban observations)

`ban.observed` and `ban.join_refused` are stored in `events` like every parsed event (no new table). `src/ban-observation/store.ts` additionally merges two keys into `moderation_actions.context` of the panel's own `ban` row that a `ban.observed` explains: `game_observed_event_id` (the `events.event_id`) and `game_observed_at` (the log time). It never inserts into `moderation_actions`. Rules: [flows.md](./flows.md#ban-observations-196).

## Redis keys written

| Key | TTL | Description |
|---|---|---|
| `events:server:{serverId}` | stream, MAXLEN ~10 000 | Per-server event stream |
| `dedup:log-ingest:v1:{event_id}` | 86 400 s | Best-effort publish dedup |
| `worker:heartbeat:log-ingest` | 30 s | Liveness |
| `live-bus` | pub/sub | Combat/vehicle live frames, published after the DB commit |

## Diagnostic events (`diag:queue`)

| Kind | Severity | Payload |
|---|---|---|
| `log.retention.sweep` | `info` when `error_count = 0`, else `warn` | `{ retention_days, cutoff, servers_scanned, log_dirs_scanned, files_scanned, deleted_count, deleted_bytes, archived_count, archived_bytes, error_count, errors }` |
| `log.retention.sweep_failed` | `error` | `{ error }` |

Tail and parser kinds are listed in [api.md](./api.md#diagnostic-events-diagqueue).

## Log line format

```
[YYYY.MM.DD-HH.MM.SS:mmm][<tick>]<Category>: [<Verbosity>: ]<message>
[2026.04.23-11.30.20:485][  0]LogGameMode: Display: Match State Changed from WaitingToStart to InProgress
```

`parseLine()` (`parser/patterns.ts`) extracts `ts` (UTC), `tick`, `category`, `verbosity` (nullable), `message`.

Benign noise dropped before parsing (matched on parsed category/verbosity/message start, never the raw line, so player text cannot suppress its own line): `LogStreaming: … CreateExport: … EngineFailedStartAudio|PropellerMistEffectsAudio|SQCenterOfMassWaterFX`, `LogSquad: Error: Failed to spawn EquipableItem`, `LogRedpointEOS: Verbose: …`, `LogStreaming: Warning: Skipped failed export`.

## Per-server ingestor state

`LogIngestor` keeps a queue of at most 64 pending `PostLogin` entries (`{ chainId, ts, ip, eosId, steamId64 }`), each consumed by the `Join succeeded` line of the same chain id within 2500 ms ([flows.md](./flows.md#player-connect-correlation)).
