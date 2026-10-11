# worker-log-ingest — Flows

## Startup

1. Read `DATABASE_URL`, `REDIS_URL` from environment; fatal-exit if missing.
2. Create `BridgeClient` (socket path from `BRIDGE_SOCKET` or `/run/panel-host-bridge/bridge.sock`).
3. Start raw log retention sweep: run once immediately, then every 1 hour via `bridge.squadLogRetentionSweep({ archive_server_ids })` (the archive-enabled server set is re-read from the DB each tick).
4. Call `reconcile()` immediately.
5. Start `setInterval(reconcile, 15_000)`.
6. Start heartbeat (`worker:heartbeat:log-ingest`, every 5 s, gated on the reconcile pass and both stream consumers completing iterations).

## Reconcile loop (every 15 s)

1. Query `servers JOIN server_settings` for all rows.
2. Build `wanted` array: rows with `status IN ('running', 'starting')`, mapped to `{ serverId, beaconPort }`.
3. Call `TailManager.reconcile(wanted)`:
   - For each `serverId` in `wanted` not yet in the aborters map → invoke the factory (constructs `LogIngestor`, calls `tailContainerLogs`) and store the abort closure.
   - For each `serverId` in the aborters map not in `wanted` → call the abort closure, drop from the map.
   - If the call produced a non-empty `added` or `removed` list, fire-and-forget `diag.emit({ kind: 'tails.changed', payload: { added, removed, total } })`. Unchanged ticks emit nothing.
4. A tick that finds the previous reconcile still running is skipped (`singleFlight`), so a slow database or bridge cannot stack overlapping runs.

## Log tail (per server)

`tailContainerLogs()` calls `bridge.containerLogsFollow({ name: 'squad-{uuid}', tail: 100 })`:

1. Synchronously, before awaiting the bridge call, fire `onStarted()` — the worker translates this into a `tail.started` diag emit (severity `info`, payload `{ container }`).
2. Only `stream === 'stdout'` frames are processed; stderr is discarded.
3. Bytes are appended to a line buffer; newline-split lines are dispatched to `onLine`.
4. Byte and line rate are logged as `debug` every 60 s.
5. On bridge stream end or error: log `warn 'tail dropped → restart'`, then call `onStopped({ reason })` with `'stream-end'` or `'stream-error'` (with `error: errorMessage`). The worker's `onStopped` handler calls the `TailManager` factory's `onDead` callback for any reason other than `'aborted'`, which forgets the tail so the reconcile loop reattaches on its next tick.
6. On explicit abort (`return () => { aborted = true; ... }`): the trailing `onStopped({ reason: 'aborted' })` fires from the IIFE's terminating branch.

The worker translates each `onStopped` into a `tail.stopped` diag emit carrying `{ container, reason, error? }`.

## Raw log retention sweep (startup + hourly)

`retention.ts` calls `bridge.squadLogRetentionSweep({ archive_server_ids })`, where `archive_server_ids` is the set of servers whose `server_settings.archive_logs_to_backup` flag is on (LOG-3, #51). The worker never receives a direct filesystem mount and never passes a path to the bridge — it only names which servers are archive-enabled; the bridge owns every filesystem path.

The bridge-side policy is fixed:

1. Scan only `/var/lib/squad-panel/saved/{uuid}/Logs/`.
2. Delete only regular files matching `SquadGame*.log`.
3. Never delete exact `SquadGame.log`.
4. Delete only when `mtime + 10d < now`.
5. For an archive-enabled server, copy the expiring file into the restic backup staging tree (`$PANEL_BACKUP_DUMP_ROOT/log-archive/{uuid}/`, i.e. `${DATA_DIR}/backup-dump/...` — the tree the `backup` sidecar snapshots via `RESTIC_BACKUP_SOURCES=/data`) **before** deleting it. A copy failure records an error and leaves the file in place — the file is never deleted unarchived. The next restic snapshot retains it under the existing `--keep-daily 7 --keep-weekly 4 --keep-monthly 6` policy. Non-flagged servers keep the delete-only behavior (backwards compatible; default off).
6. Continue after per-file/per-server errors and return counters.

On success the worker logs `deleted_count`, `deleted_bytes`, `archived_count`, `archived_bytes`, `error_count`, `servers_scanned`, `log_dirs_scanned`, `files_scanned`, `retention_days`, and `cutoff`, then emits:

```ts
{
  component: 'worker-log-ingest',
  kind: 'log.retention.sweep',
  severity: 'info' | 'warn',
  message: 'log retention sweep completed: deleted=<n>, archived=<n>, bytes=<n>, errors=<n>',
  payload: { retention_days, cutoff, servers_scanned, log_dirs_scanned, files_scanned, deleted_count, deleted_bytes, archived_count, archived_bytes, error_count, errors }
}
```

`severity` is `warn` when `error_count > 0`. If the bridge call itself fails, the worker logs the failure and emits `log.retention.sweep_failed` with severity `error`; it does not exit. The scheduler uses an in-flight guard, so a slow sweep is not overlapped by the next hourly tick.

## Event parsing and publishing

For each line:

1. `parseLine(line)`, then `isBenignNoise(parsed)` → drop if true (no diag emit). Noise rules match the parsed `category`, `verbosity` and the start of `message`, never the raw line, so a nickname or chat text containing a noise marker cannot suppress its own line (#930).
2. `detectSquadFatal(line)` → if it matches `LogExit:`, `Fatal error:`, or `Assertion failed: … [File:… Line:…]`, fire-and-forget `diag.emit({ kind: 'squad.log.fatal', severity: 'fatal' })` with `{ ts, file, line, raw }`. Detection runs **before** the prefix parser so Assertion lines (which lack the timestamp prefix) still surface. No de-dupe — every matching line emits one diag event.
3. If `parseLine` returned null AND the line started with `[` AND `detectSquadFatal` did not match, fire-and-forget `diag.emit({ kind: 'parser_error', severity: 'warn' })` with `{ lineSample, regex: 'PREFIX', errorMessage }`. Otherwise drop silently.
4. `LogIngestor.handleMessage(category, message, ts)` → returns zero or more `EventEnvelope` objects. Wrapped in try/catch — any throw becomes a `parser_error` diag emit with `regex` set to the failing category name.
5. For each envelope: `persistIsNewEvent` stores it in `events` (the primary key makes a replayed line a no-op) and `publish(redis, envelope)` appends it to the stream: it checks the `dedup:log-ingest:v1:<event_id>` key, runs the `XADD`, and only then sets the key, so a failed `XADD` leaves nothing that would suppress the replay (a failed key write can publish an envelope twice, which the consumers' own dedup absorbs).
6. For a `player.connected` or `player.name_changed`, the moderation handlers (alt-ban, banned name, banned IP, external ban, VIP expiry warning) run only when the `events` insert reported a **new** row. A restart (`tail: 100`) or an SSH reconnect (`tail -n 200`) replays old lines; replayed joins would otherwise re-kick and re-write `moderation_actions` rows once their cooldowns have lapsed. A failed insert counts as new, so a join never escapes enforcement because the `events` table hiccuped.
7. The identity handler (`handlePlayerConnected`) is replay-safe on its own, independent of the `events` insert. It orders the line (`ts`, capped at now) against the player's stored `last_seen_at`: a line that is newer applies as before (`last_seen_at` takes the line time and never moves backwards, name change and history, steam link or conflict, IP observation); a line that is not newer is a replay and only back-fills an `eos_id` / `steam_id64` the row still lacks. It does not roll `canonical_name` or a stored steam id back, flag a conflict or write name history, and its IP observation (stamped with the line time) is ignored by `recordIpObservation` when the pair was already seen at or after that time, so `observation_count` does not grow and `last_known_ip` stays on the latest IP. worker-rcon's poll also stamps `last_seen_at` with its own clock; a connect that lands before such a poll but is processed after it counts as a replay and defers its name and conflict update to the next connect or poll.
7. Alert rules (`handleAlertEvent`) set their per-event dedup key after the alerts were stored, and release a rule cooldown whose alert could not be stored, so a transient failure is retried by the stream reader instead of losing the alert.

## Combat & vehicle events (DOSSIER-2)

Combat (`combat_death`/`combat_damage`/`combat_wound`/`combat_revive`) and vehicle
(`vehicle_destroyed`/`vehicle_damage`) commands are recorded by `src/combat/store.ts`
(`recordCombatBatch`; `handleCombat` / `handleVehicle` are its one-line forms).
A busy server logs 5-15 damage lines a second, so each server's lines are
collected by a `CombatBatcher` (`src/combat/batcher.ts`) and written together:
when 100 lines are waiting or 200 ms after the first of them, one batch at a time,
oldest first. While a batch is being written, new lines collect for the next one.
Once 500 lines wait for a write, further lines are dropped and counted; the drops
are logged as one `combat backlog full, dropped events` warning per 10 s window
(`dropped` count included), not one warning per line.

For each batch (`flushCombatLines`; if the batch fails, every line is retried on
its own, so one bad line costs only itself):

1. For each line, in order: resolve (or create) the attacker/victim `players` rows,
   detect teamkill from the RCON roster cache, and resolve the open `matches` row —
   all before the transaction, through the caches of `CombatLookups`
   (`src/combat/lookups.ts`): the server's `rcon:roster:{id}` snapshot is read and
   parsed once per 1.5 s, a player id (by EOS id or SteamID) once per minute
   (the `PlayerIdCache` chat shares), and the open match (or the absence of one) for
   5 s, dropped as soon as a match event for the server is seen. A join or squad
   change therefore reaches the teamkill flag up to 1.5 s later than the roster
   itself.
   The log names a victim without ids, so its ids come from the `rcon:roster:{id}`
   snapshot when exactly one roster member carries that name; several roster
   members with the name, two players currently holding it, or (with no current
   holder) two players with it in their name history leave the victim `NULL`
   instead of guessing (#62). When an EOS id and a SteamID resolve to two
   different `players` rows the EOS row is used and no identity backfill is
   attempted; a backfill that loses a race on the unique index is skipped, so
   the event is still recorded.
2. In one `db.transaction`:
   - One multi-row insert of the generic `events` envelopes (`onConflictDoNothing` on
     `(event_id, occurred_at)`; a line repeated inside the batch counts as a replay).
   - **Only for the lines that insert actually inserted:** one multi-row insert of the
     typed `combat_events` rows (command kind mapped to `event_type`:
     `combat_death→death`, `combat_damage→damage`, `combat_wound→wound`,
     `combat_revive→revive`, `vehicle_destroyed→vehicle_destroyed`,
     `vehicle_damage→damage`), then one fold into the dossier aggregates with
     `applyCombatEventsToDossier(tx, …)`, which sums the batch per (player, weapon),
     (player, vehicle) and (player, victim vehicle, weapon) and upserts each row once.
3. After the transaction commits, publish the `combat.event` / `combat.vehicle` frame of
   every newly inserted line, in line order, on the `live-bus` Redis channel. The API
   delivers every `combat.*` frame only to sockets with `combat:view`. A failed
   publish is logged and does not undo the recorded events.

The generic `events` row stays: it is the idempotency anchor (`combat_events` has no
unique key, and adding one to a partitioned table of this size cannot be done in a
migration), the match-end roster reads kills, deaths, wounds and revives back from
it (`src/match-roster/combat.ts`), and the events journal shows combat kinds.

Cost of 95 damage lines of one server (`test/combat-batch.integration.test.ts`): one
line at a time, 760 SQL statements (BEGIN/COMMIT included) and 190 Redis commands (a
roster GET and a PUBLISH per line); as one batch, 20 statements and 96 Redis
commands (one roster GET, a PUBLISH per line).

Idempotency: on offset replay the envelope conflicts, the line is not inserted, and
the `combat_events` insert, the aggregate fold **and** the live-bus publish are all
skipped for it — a redelivered line never double-counts. Atomicity: any error in the
transaction rolls back the envelope, the `combat_events` row and the aggregate delta
together. `match_id` is written `NULL` (a `bigint` column that log-ingest's `uuid`
match id cannot fill — a COMBAT-2/DOSSIER-1 schema gap; the aggregates and the
reconcile guard ignore it). `wound`/`revive` rows are recorded in `combat_events`
but move no aggregate. `player_sessions` is written by `worker-rcon` from the
`ListPlayers` roster snapshot (PRES-1), not from this flow — see
`docs/components/workers/rcon/data-model.md`.

## Match open and stale matches

On an `open` match command, `closeStaleMatches` (`src/match/store.ts`) first closes the server's `matches` rows with `ended_at IS NULL` that started before the new match (`end_reason = 'server_restarted'`, `ended_at` = the new match's start). The assembler only tracks the match it saw start, so a worker restart mid-round would otherwise leave that row open forever. Rows that started at or after the new match are never touched, so a replayed older `open` cannot close the live round.

## Match close (`match_players`)

On a `close` / `close_server_down` match command, `handleMatchClose` (`src/match-roster/store.ts`) writes one `match_players` row per player with at least 60 s of play:

- `joined_at`, `left_at`, `play_seconds` come from `player_sessions` overlapping the match window.
- `team` and `squad_name` come from worker-rcon's last Redis roster: `rcon:roster:{id}` (team and squad number) and `rcon:squads:{id}` (squad name). Only players in that snapshot, meaning online at close, are placed. Anyone who left earlier keeps `null`, and so does a squad missing from `rcon:squads`. A snapshot polled outside `[started_at, ended_at + 120 s]` is ignored as belonging to another match. If Redis is unreachable, the rows are still written with `null` placements.
- Kills, deaths and the rest come from combat `events` (`applyMatchCombatStats`).

## Squad fatal detection patterns

| Pattern | Source line shape | Captured groups |
|---|---|---|
| `SQUAD_LOG_EXIT` | `[<ts>][<tick>]LogExit: <msg>` | `ts`, `msg` |
| `SQUAD_FATAL_ERROR` | `[<ts>][<tick>]Fatal error: <msg>` | `ts`, `msg` |
| `SQUAD_ASSERTION_FAILED` | `... Assertion failed: <msg> [File:<file> Line: <line>]` | `msg`, `file`, `line` |

`file` / `line` are populated only for the assertion variant; the other two pass them as `null`.

## Player-connect correlation

Squad emits up to three separate log lines for a player join:

1. `LogNet: AddClientConnection: … RemoteAddr: <ip>:<port> … EOSNetDriver …` — sets `recentIp = { ip, ts }`. Only the EOS/IP driver variant carries a real dotted-quad address; the Steam driver variant puts the SteamID64 in the `RemoteAddr` slot instead and is ignored.
2. `LogNet: Join succeeded: <name>` — if `recentIp` is set and its age is within the correlation window, its `ip` is attached; either way `recentIp` is cleared and `recentJoin = { name, ts, ip }` is set.
3. (within 2500 ms of step 2) `LogRedpointEOS: … EOS:<id> … Steam:<id>` — if `recentJoin` is set and the age is within the window, emit `player.connected` with name + IDs + `recentJoin.ip`, then clear `recentJoin`.

If the EOS line arrives more than 2500 ms after `Join succeeded`, the join is dropped. This is intentional to avoid spurious connections. If no `AddClientConnection` line correlates before `Join succeeded`, `ip` is `null`.

## GeoIP (country and city of connect IPs)

`GeoIpProvider` (`src/geoip/provider.ts`) follows the singleton `geoip_settings` row the API writes (`/api/v1/integrations/geoip`). Nothing happens until GeoIP is `enabled` and an account id and license key are stored.

- **Refresh** (startup, then hourly): when the database is missing or older than 7 days, `refreshGeoLite2Db` downloads GeoLite2-City with HTTP Basic credentials (license key decrypted with `APP_ENCRYPTION_KEY`), `extractMmdbFromTarGz` pulls the `.mmdb` out of the archive, it is written atomically to `GEOIP_DATA_DIR`, and `geoip_settings.db_path` / `last_refreshed_at` are updated. Failures are logged as warnings and retried at the next hourly check.
- **Lookup**: on `player.connected`, `handlePlayerConnected` resolves the IP through `createMmdbLookup(db_path)` (the `maxmind` package of `@squad/db`; the settings row is re-read every 60 s) and stores country, region, city, time zone and coordinates in `player_ip_history` via `recordIpObservation`. Without a database the IP is stored with empty geo fields, which a later observation backfills.

## Graceful shutdown (SIGTERM / SIGINT)

1. Stop heartbeat.
2. Stop the hourly raw log retention interval.
3. Clear reconcile interval.
4. Call all abort functions; clear `aborters` map.
5. Wait up to 10 s for the queued match, vote, report and combat work of the tails (`WorkTracker`); a warning names how much was left when the wait timed out.
6. `redis.quit()`.
7. `bridge.close()`.
8. `process.exit(0)`.

## Error handling

| Scenario | Behaviour |
|---|---|
| Bridge socket unavailable on start | `BridgeClient` queues the connection; reconnects automatically |
| `containerLogsFollow` stream ends | Log warn; next reconcile reattaches |
| `publish()` Redis error | Log error; no dedup key is left, so a replay of the line publishes it again |
| Raw log retention bridge failure | Log error, emit `log.retention.sweep_failed`, retry on next hourly tick |
| Malformed log line | `parseLine` returns null; line is dropped silently |
| DB query failure in reconcile | Log error; skip this cycle |
