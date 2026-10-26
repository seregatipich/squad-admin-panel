# worker-log-ingest — Flows

## Startup

`runWorker` requires `DATABASE_URL` and `REDIS_URL` (fatal exit otherwise) and starts the heartbeat. `setup` creates the `BridgeClient`, runs the raw-log retention sweep once and then hourly, and declares the reconcile tick (run immediately and every 15 s) and the two stream-consumer loops. The heartbeat stops when the reconcile pass or either consumer completes no iteration for its stale-after window; a quiet tail is not a stall.

## Reconcile loop (every 15 s)

1. Query `servers JOIN server_settings`; `wanted` = rows with `status IN ('running','starting')` as `{ serverId, beaconPort }`.
2. `TailManager.reconcile(wanted)` starts a tail (constructs `LogIngestor`, calls `tailContainerLogs`, stores the abort closure) for each new id and aborts tails no longer wanted. A non-empty delta emits `tails.changed`; unchanged ticks emit nothing.
3. A tick that finds the previous reconcile still running is skipped by the runner. A DB failure logs an error and skips the cycle.

## Log tail (per server)

`tailContainerLogs()` calls `bridge.containerLogsFollow({ name: 'squad-{uuid}', tail: 100 })`:

1. `onStarted()` fires before the bridge call (`tail.started`).
2. Only `stdout` frames are processed; bytes are line-buffered and dispatched to `onLine`. Rates are logged at `debug` every 60 s.
3. On stream end or error: warn `tail dropped → restart`, `onStopped({ reason: 'stream-end' | 'stream-error' })`; the worker's handler calls the factory's `onDead` for any reason except `'aborted'`, so the next reconcile reattaches. An explicit abort fires `onStopped({ reason: 'aborted' })`.

## Raw log retention sweep (startup + hourly)

`retention.ts` calls `bridge.squadLogRetentionSweep({ archive_server_ids })`, the servers with `server_settings.archive_logs_to_backup` on (re-read each tick). The worker passes no paths; the bridge owns them. Bridge policy:

1. Scan only `/var/lib/squad-panel/saved/{uuid}/Logs/`; delete only regular files matching `SquadGame*.log`, never the exact `SquadGame.log`, and only when `mtime + 10d < now`.
2. For an archive-enabled server, first copy the file into the restic staging tree (`$PANEL_BACKUP_DUMP_ROOT/log-archive/{uuid}/`, snapshotted by the `backup` sidecar under `--keep-daily 7 --keep-weekly 4 --keep-monthly 6`). A copy failure records an error and keeps the file: it is never deleted unarchived. Other servers are delete-only.
3. Continue after per-file/per-server errors and return counters.

The worker logs the counters and emits `log.retention.sweep` (severity `warn` when `error_count > 0`). A failed bridge call emits `log.retention.sweep_failed` (error) and the next hourly tick retries; an in-flight guard prevents overlapping sweeps.

## Event parsing and publishing

For each line:

1. `parseLine`, then `isBenignNoise` drops noise (no diag emit).
2. `detectSquadFatal(line)` emits `squad.log.fatal` on `Fatal error:` / `Assertion failed: … [File:… Line:…]`. It runs before the prefix parser so assertion lines (no timestamp prefix) still surface.
3. If `parseLine` returned null, the line started with `[` and no fatal matched, emit `parser_error` (`regex: 'PREFIX'`); otherwise drop silently.
4. `LogIngestor.handleMessage(category, message, ts)` returns zero or more envelopes; a throw becomes a `parser_error` with the category as `regex`.
5. For each envelope `persistIsNewEvent` stores it in `events` (a replayed line is a no-op) and `publish` checks the dedup key, runs `XADD`, then sets the key.
6. The connect-time kicks of the banned-name, banned-IP and external-ban handlers read worker-rcon's result (`enqueueKick`, up to 2.5 s per attempt): a kick dropped before the game (stale, client not connected) is re-sent once under `<request_id>#1`; one that stays undelivered or was rejected by the game leaves `kick_enqueued: false` and releases the per-identity cooldown so the next connect is enforced; the ledger context records `kick_outcome` (`replied`, `pending`, `indeterminate`, `not_sent`, `rejected`, `enqueue_failed`). A kick that timed out on the socket is never re-sent.
   For `player.connected`, the moderation handlers (alt-ban, banned name, banned IP, external ban, ledger ban, VIP expiry warning) run only when the `events` insert reported a new row, because a restart (`tail: 100`) or SSH reconnect (`tail -n 200`) replays old lines and would re-kick. A failed insert counts as new, so a join never escapes enforcement.
   The banned-name regex tier runs each rule in a `vm` sandbox under a per-rule (50 ms) and a total (150 ms) budget of thread CPU time, shared with the API preview ([`bounded-regex.ts`](../../shared-config/api.md#bounded-regexts)). A rule that uses up its budget counts as not matching and logs `banned-name regex rule exceeded its time budget`; a timeout after the thread barely ran (the process was paused or descheduled) is retried once instead of letting a banned name through.
7. The identity handler (`handlePlayerConnected`) is replay-safe independently: it compares the line `ts` (capped at now) with the stored `last_seen_at`. A newer line applies normally (`last_seen_at` never moves backwards; name change/history, steam link or conflict, IP observation). A line that is not newer only back-fills a missing `eos_id` / `steam_id64`: no `canonical_name`/steam id rollback, conflict or history, and `recordIpObservation` ignores an already-seen pair so `observation_count` does not grow. worker-rcon's poll also stamps `last_seen_at`, so a connect processed after a later poll counts as a replay and defers its name/conflict update to the next connect or poll. Whenever it sets a missing `eos_id` (replay or not) on a player with a role that has a Squad permission or a live clan priority, it inserts the `admins_cfg_sync_outbox` rows (reason `player.eos_linked`) in the same transaction, so the player enters `Admins.cfg`.
8. Alert rules (`handleAlertEvent`) set their per-event dedup key after the alerts were stored and release a cooldown whose alert could not be stored, so transient failures are retried by the stream reader.

## Combat & vehicle events

`combat_*` and `vehicle_*` commands are recorded by `src/combat/store.ts` (`recordCombatBatch`). A busy server logs 5-15 damage lines a second, so each server's lines go through a `CombatBatcher` (`src/combat/batcher.ts`): flush when 100 lines wait or 200 ms after the first, one batch at a time, oldest first, new lines collecting meanwhile. From 250 waiting lines damage lines (`combat_damage`, `vehicle_damage`) are shed first, so wounds, deaths and revives keep their room; at 500 waiting lines every further line is dropped and counted (one `combat backlog full, dropped events` warning per 10 s window with `dropped`).

Per batch (`flushCombatLines`; a failing batch retries each line alone):

1. Before the transaction, per line: resolve or create attacker/victim `players` rows, detect teamkill from the RCON roster, resolve the open `matches` row, via `CombatLookups` (`src/combat/lookups.ts`) caches: `rcon:roster:{id}` snapshot 1.5 s, player id by EOS/Steam id 1 min, open match (or its absence) 5 s and dropped on a match event. A join or squad change thus reaches the teamkill flag up to 1.5 s late. The log names a victim without ids; ids come from the roster only when exactly one roster member has that name. Several holders, or two name-history matches with no current holder, leave the victim `NULL`. When an EOS id and a SteamID resolve to different `players` rows the EOS row wins with no backfill; a backfill losing a unique-index race is skipped.
2. One `db.transaction`: a multi-row `events` insert (`onConflictDoNothing` on `(event_id, occurred_at)`; a line repeated inside the batch is a replay); then, only for lines actually inserted, a multi-row `combat_events` insert (`combat_death->death`, `combat_damage->damage`, `combat_wound->wound`, `combat_revive->revive`, `vehicle_destroyed->vehicle_destroyed`, `vehicle_damage->damage`) and one fold into the dossier aggregates (`applyCombatEventsToDossier`, summed per (player, weapon), (player, vehicle), (player, victim vehicle, weapon)).
3. After commit, publish `combat.event` / `combat.vehicle` frames of the newly inserted lines in order on the `live-bus` channel (the API delivers `combat.*` only to sockets with `combat:view`). A failed publish is logged and does not undo the records.

The generic `events` row stays as the idempotency anchor (`combat_events` has no unique key; adding one to a partitioned table this size is not possible in a migration) and for the match-end roster (`src/match-roster/combat.ts`) and the events journal. `wound`/`revive` rows move no aggregate. `player_sessions` is written by worker-rcon, see [../rcon/data-model.md](../rcon/data-model.md). Cost of 95 damage lines (`test/log-ingest/combat-batch.integration.test.ts`): 760 SQL statements and 190 Redis commands one by one, 20 and 96 batched.

### Line shapes and their evidence

The combat rules in `src/parser/combat.ts` were written against synthetic fixtures; the two connect rules in `src/parser/patterns.ts` are listed here because theirs were too (#266). Which shape each one reads, and where that shape comes from:

| Rule | Shape read | Evidence |
|---|---|---|
| `PostLogin` | `LogSquad: PostLogin: NewPlayer: BP_PlayerController_C <path>:PersistentLevel.<controller> (IP: <ip> \| Online IDs: EOS: <eos> steam: <steam>)` | public SquadTS capture (2025-01-27), SquadJS `player-connected.js`; not captured from the owner's servers (#224) |
| `UChannel::Close` | `LogNet: UChannel::Close: Sending CloseBunch. … PC: <PlayerController>_C_<n>, … UniqueId: RedpointEOS:<eos>` (upper case possible) | public SquadTS capture (2025-01-27), SquadJS `player-disconnected.js`; not captured from the owner's servers (#224) |
| `Wound()` / `Die()` | `LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:<name> KillingDamage=-<n> from <controller> (Online IDs: ... \| Contoller ID: ...) caused by <pawn or weapon>_C` | 37k stored rows from a live server; public SquadTS fixtures |
| `ActualDamage` | `LogSquad: Player:<name> ActualDamage=<n> from <name> (Online IDs: ... \| Player Controller ID: ...)caused by <weapon>_C`, with or without a space before `caused by` (#190) | SquadJS `player-damaged.js`; the space-less form is not captured from the owner's servers |
| `OnPossess` / `OnUnPossess` | Seat lines: `LogSquadTrace: [DedicatedServer]OnPossess(): PC=<name> (Online IDs: ...) Entered Vehicle Pawn=<pawn>_C_<n> (Asset Name = <hull>_C) FullPath=... Seat Number=<n>` and `OnUnPossess(): ... Exited Vehicle Pawn=<name> (Asset Name=<hull>_C) FullPath=... Seat Number=<n>`; the soldier possess `Pawn=BP_Soldier_..._C_<n> FullPath=...`. Also accepted, with the pawn class as the vehicle: the SquadJS form `[DedicatedServer]ASQPlayerController::OnPossess(): PC=... Pawn=<pawn>_C_<n>` and the bare `LogSquad: OnPossess()` form of the fixtures (#181) | exit line and soldier possess: public captures (SquadTS 2025-02-13, squad-layer-manager 2026-09-27); the enter line is built in the same format by squad-layer-manager, `squad-logs` `vehicleSeat.ts` reads it; the SquadJS and fixture forms have no capture. Nothing is captured from the owner's servers (#224) |
| `TraceAndMessageClient()` vehicle health lines | `SQVehicleSeat::TakeDamage[...] <actor>_C_<n> for <damage> damage`, and `<actor or occupant>: <damage> damage taken by causer <causer>_C_<n> instigator (Online Ids: <name>) EOS: ... steam: ... health remaining <n>`, optionally behind `ASQVehicleSeat::` (#193) | public captures (squad-layer-manager 2026-09-27, SquadTS 2025-02-13), `squad-logs` `vehicleDamaged.ts`; not captured from the owner's servers |

The text after `from` on a `Wound()` / `Die()` line is the attacker's PlayerController (`BP_PlayerController_C_<n>`), so `CombatIdentity.name` and `payload.attacker_name` hold that token. When such an attacker has to be created as a new player, `nameForNewPlayer` (`combat/store.ts`) names the row after the roster entry with the same EOS id or SteamID, else after the EOS id (or SteamID), which the RCON sync replaces on its next sight of the player (#267). Existing rows are repaired by step G of [log-ingest-data-repair.md](../../../operations/log-ingest-data-repair.md).

### Weapon of a death (#184, #195)

Squad writes the victim's own soldier pawn class (`BP_Soldier_RU_Medic_C_<n>`) after `caused by` on the `Die()` line of a player who was downed first; the weapon is on the preceding `Wound()` line. `LogIngestor` keeps one `WoundTracker` entry per victim name (`src/parser/wounds.ts`): the last wound by a real weapon, with its attacker, the vehicle the attacker occupied at that moment and the time. A `combat_death` whose cause is a pawn class (`^BP_Soldiers?_`) from the same attacker within 300 s of that wound, with no `combat_revive` of the victim in between, gets `resolvedWeapon` and the wound-time `attackerVehicle`. `weapon` keeps the raw token, so `deterministicEventId` and replays are unchanged. The store writes the resolved weapon to `combat_events.weapon`, the dossier event, the live frame and `events.payload.weapon`, and the raw token to `events.payload.cause`. The state sits in the ingestor, in front of the batcher, so it does not depend on which lines the batcher drops; it is lost when the ingestor is re-created (the death then keeps its raw cause and still counts as a kill).

A `Wound()` whose cause is a pawn class names no weapon: it is stored with `weapon = NULL` (raw token in `payload.cause`), and with `damage = 0` it is neither a teamkill nor a wound credit in `match_players`. Deaths with no attacker (`from nullptr`) are not credited to anyone; whether a bleed-out should credit the last wounder is an open product decision (#195).

Teamkill counters never count a row whose attacker is the victim, whatever `is_teamkill` says: the dossier folds and SQL recomputations, the match roster (`aggregateCombatStats`), `server_daily_stats` and the teamkill API (`apps/api/src/lib/teamkill-sql.ts`).

`is_teamkill` means "attacker and victim were on the same team" on every event type, so one real teamkill is stored as an `ActualDamage` row, a wound row and a death row that all carry it (and splash on a teammate leaves damage rows with it although nobody died). **One rule counts teamkills on every surface: `death` rows only** (#271), the same rows that give kills and deaths in the dossier, the match roster (`match_players`), the leaderboards and the clan statistics. It holds in `server_daily_stats.teamkills` (`recomputeServerDailyStats`), in the teamkill API (`genuineTeamkill`), in the dossier folds and SQL recomputations, and in `aggregateCombatStats`; `apps/api/test/teamkill-rule-agreement.regression.test.ts` feeds the three rows of one teamkill to all of them and expects 1.

Difference from SquadJS: it raises its `TEAMKILL` event on the wound (`PLAYER_DIED` only sets the flag). A teammate who is wounded and then revived leaves no death row, so SquadJS counts that teamkill and the panel does not; the wound row stays in the combat log (`/api/v1/combat-events`, filterable by the flag) for a moderator who wants it. Counting the wound as well was rejected: it counts the same teamkill twice whenever the victim then dies, which is what `server_daily_stats` and the teamkill API did before #271 (3 where the dossier showed 1 for the crafted rows of the test).

Team damage and self-inflicted damage are also left out of the dossier weapon and vehicle damage (`shots_events`, `damage`), in the incremental fold and in the reconcile and repair SQL alike. There is no separate team-damage counter.

Existing databases: `server_daily_stats.teamkills` is recomputed by the worker for yesterday and today only, so older days keep the old count (deaths plus wounds) until `pnpm db:server-daily-teamkills` has run once after the release; it rewrites that one column, only on days where the server still has combat rows (a day whose events were dropped by retention keeps its stored figure), is idempotent, and prints the number of rows it changed. The dossier figures need [dossier-repair.md](../../../operations/dossier-repair.md) only on a database that holds `damage` rows. See step F of [log-ingest-data-repair.md](../../../operations/log-ingest-data-repair.md).

### Vehicle destruction (#193)

Squad prints no "vehicle destroyed" line, and the former `ASQVehicle::Die(): Vehicle:` and `Vehicle: ActualDamage` rules matched only invented fixtures; they were removed. `VehicleDestroyDetector` (`src/parser/vehicle-health.ts`, owned by `LogIngestor`) emits one `vehicle_destroyed` for the hit that takes a vehicle's health from above zero to zero or below, using the `health remaining` of the hit line. The health before the hit is the tracked value, or `remaining + damage` for a vehicle not seen before, which also keeps a wreck that keeps taking damage (and a re-attached ingestor that lost its state) from being counted again. The subject of the line is the vehicle actor when it is empty and the occupant's name when crewed; for a crewed vehicle the actor comes from the `TakeDamage` line with the same damage among those of the last second (a hit that reaches a turret and the hull logs one per seat, in either order), and a crewed hit without it is ignored. The wreck of a destroyed vehicle logs through `TakeDamage():`, not `TraceAndMessageClient()`, and is not read. The attacker is the instigator, or the last player who hit that vehicle when the instigator carries no ids (fire, collision). The class is the actor name without `_C_<n>`; the weapon is the causer class. No `vehicle_damage` rows are produced (a high-volume health line would compete with wounds and deaths for the batcher); the store still accepts that kind.

The assumption that `damage taken` equals the health lost rests on one pair of public lines (`-130.00` then `50.00` damage then `-180.00`); a capture from our own servers should confirm it.

### Vehicle of a possessed player (#181)

`attacker_vehicle` is the hull blueprint of the `Entered Vehicle` line: the `Asset Name` without `_C` (`BP_M60T_Desert`, `BP_UH60_TLF_PKM`). The pawn of a turret seat is the turret actor (`BP_M60T_Turret_Desert_C_<n>`), and the client export (`vehicles.tsv`, build 26005399) lists hulls only, so a hull is the id that joins the catalog (#171). **Hypothesis: the `Asset Name` of a turret seat is the hull.** No capture shows a turret seat's `Asset Name` (the only real capture is a helicopter exit; squad-layer-manager labels its turret enter line "constructed"). Should the game name the turret there, `hullBlueprint` drops the first `_Turret` token, never the whole name (`BP_M60T_Turret_Desert` becomes `BP_M60T_Desert`), a mapping inferred from two examples, not a table. The follow-up is a golden capture of a turret seat (#224). The SquadJS and fixture forms carry no asset name; there the pawn class is kept.

Squad writes the possess of the next pawn before the unpossess of the previous one (the SquadTS capture shows the soldier possess before the `Exited Vehicle` line), so `LogIngestor` keeps the seat (`<hull>#<seat number>`) and the actor of the `FullPath` (`BP_M60T_Turret_Desert_C_<n>`) next to the vehicle. An `Exited Vehicle` line for another seat leaves the player where they are. So does one for another vehicle of the same type, told apart by the instance number of the `FullPath` actor, but only when both lines name an actor of the **same class**: the turret and the hull of one vehicle are different actors with different instance numbers, so an enter that names the turret and an exit that names the hull are not compared and the exit ends the stay (the safe side; a stay that outlived its exit would credit later kills to the vehicle). **Unverified assumption:** that the enter and exit lines of one seat name the same actor class, and which one; no capture shows both lines of one seat. If a build wrote different instances for the same class, the exit would be ignored and the stay would last until the soldier possess that follows it. A soldier possess, a plain unpossess and a disconnect clear the vehicle, with one exception: a plain `OnUnPossess(PC=...)` whose log time is at most a second after the entry that set the stay is the release of the soldier pawn and is ignored (the entry logs its `OnPossess()` before it, the order the SquadTS capture shows for exits). **Unverified assumption** until a Training capture (#224): that a vehicle entry is logged in that order. If the unpossess came first it finds no stay and the grace is never used; if it came after the entry without the grace, it would clear the stay at once and `attacker_vehicle` would stay empty for every kill with every canary green.

The name in a possess line comes from the `PC=` field, so a player who puts `(Online IDs: ...)` into their name can forge the identity of the line; the wound and death rules have the same weakness and it is not handled here.

Each server's ingestor counts, per family, the lines that look like the family and those a rule read, and emits a `parser.line_family` diag event per window (`family`, `seen`, `matched`; `warn` when fewer than half were read). Every family is judged on its own, so one that breaks alone is not hidden by a healthy neighbour:

| Family | Counted | Read when | Window |
|---|---|---|---|
| `vehicle_seat_enter` | `OnPossess()` lines with `Entered Vehicle` | the `Asset Name` **and** the `Seat Number` were read (a line only the pawn-class fallback reads, or without a seat number, is unread; the vehicle is still stored, with no seat) | 25 |
| `vehicle_seat_exit` | `OnUnPossess()` lines with `Exited Vehicle` | the same | 25 |
| `possess` | every other line that starts with the `OnPossess()` / `OnUnPossess()` call (behind `[DedicatedServer]` and a class prefix); a name that quotes the call in a wound or damage line is not counted | any possess rule read it | 500 |
| `vehicle_health` | health lines under `[DedicatedServer]` / `[DedicatedServer]ASQVehicle*::` whose subject is a vehicle actor (nobody sits in it), and every health line the rule could not read | the rule read it (it reads `[DedicatedServer]` and `[DedicatedServer]ASQVehicleSeat::`) | 500 |
| `vehicle_crewed_hit` | health lines whose subject is not an actor (an occupant: a crewed vehicle); `SQVehicle*::TakeDamage[` lines (with or without `ASQVehicleSeat::` in front) | a health line: it found the vehicle actor through its `TakeDamage` line. A `TakeDamage` line: the seat-hit rule read it and a health line the rule reads followed within a second (the turret line of a two-seat hit is not consumed by the hull's health line, but shares its tick) | 50 |

A crewed hit that works counts twice, both read: the `TakeDamage` line and its health line. A crewed hit counts once, unread, when the `TakeDamage` line is missing (the unresolved health line) or when the health line is reworded or re-prefixed so that the rule cannot read it (the `TakeDamage` line expires unmatched); once read and once unread (half a window, reported at info) when the damage of the health line matches no `TakeDamage` line; twice, both unread, when the `TakeDamage` line exists but the rule cannot read it and the health line therefore does not resolve. A vehicle nobody sits in is a legitimate case and is never counted as unread; a crewed health line without a `TakeDamage` line within a second, with the damage of the health line, is treated as a moved line (an assumption, no capture of ours: a crewed hit always has one). A `TakeDamage` line is judged when a readable health line follows or when a later line is more than a second newer, so the last one of a stream still waits. A window with an unread line is always reported; the first fully read window after it at once, as a recovery (`recovered`, info), so a warning never stands for an hour without the all-clear; any other fully read window at most once per hour per family, the first one at once, so a healthy server is quiet and the first event after a start shows that the canary runs. The counts live in memory and start again with each ingestor, so a restart drops a partial window, and a family is only reported after a full window, so a handful of moved seat lines (fewer than 25) waits for the next ones.

What the canary can and cannot detect, by what changes in the log:

| Change | Detected |
|---|---|
| `Asset Name` format or `Seat Number` moved on the Enter or Exit line | yes, `vehicle_seat_enter` / `vehicle_seat_exit` reads near 0 within 25 lines, on whichever of the two broke, however many soldier lines surround them |
| Only the Enter or only the Exit line changed | yes, each is judged alone |
| `SQVehicleSeat::TakeDamage[` renamed (`SQVehicleSeatX::`), or a TakeDamage line gone | yes, `vehicle_crewed_hit` reads near 0 and no crewed vehicle is destroyed |
| The health line of a crewed hit reworded (`damage received from`) or re-prefixed (`ASQVehicle::`) while the `TakeDamage` line stays | yes, the `TakeDamage` lines stay unmatched, `vehicle_crewed_hit` reads 0 and no crewed vehicle is destroyed (a re-prefixed one is also unread in `vehicle_health`) |
| The health line itself moved while its prefix and the phrase `damage taken by causer` stay | yes, `vehicle_health` reads near 0 |
| The verb renamed on an Enter line (`Boarded Vehicle`) | only as unread lines of `possess`, diluted by the soldier lines among its 500: a warning needs most of them, not a few |
| The verb renamed on an Exit line (`Left Vehicle`) | no: the plain unpossess rule reads any `OnUnPossess(): PC=...` line, and the vehicle is then cleared as on any unpossess |
| The log category of the seat lines (`LogSquadTrace`) or the call name (`OnPossess()`) changed | no: the lines no longer look like any family |
| The phrase `damage taken by causer` replaced on the health line of an empty vehicle | no: the line no longer looks like a health line, and no `TakeDamage` line stands beside it; `vehicle_destroyed` of empty vehicles stops with no warning (on a crewed hit the unmatched `TakeDamage` lines show it) |
| The `TraceAndMessageClient()` prefix of an empty vehicle's health line changed to another `ASQVehicle*::` class | yes, unread in `vehicle_health` |
| The prefix changed outside `ASQVehicle*::` (`ASQSoldier::`) or the call renamed | no: the line looks like nothing the canary watches |
| The format of the vehicle actor name (`BP_<class>_C_<n>`) changed | partly: the empty vehicles then look crewed and read as unresolved in `vehicle_crewed_hit` |

## Ban observations (#196)

A server that pulls its ban list from a URL ([remote-lists.md](../../../operations/remote-lists.md)) applies remote bans in memory and writes nothing to `Bans.cfg`, so the game log is where the panel sees what the game did. Two lines are read, both captured on a Squad v10.6.2 Training server on 2026-10-17 (`src/parser/ban.ts`, ids replaced here):

| Line | Event |
|---|---|
| `LogSquad: ADMIN COMMAND: N/A Banned player 3. [Online IDs= EOS: <eos> steam: <steam>] <name> for interval 4m from RCON`, written when `AdminBan` runs | `ban.observed` (and, as before, `rcon.admin_command`) |
| `LogGameMode: Unable to PreLogin Player <eos> due to Unable to join, banned from server., remove from PendingPlayers map if they are already in it`, written when a banned player's join is refused; captured for a ban held in `Bans.cfg` (an `AdminBan` of an EOS-keyed player, Training 2026-10-20) and for a ban that came only from the panel's remote list (Training 2026-10-21; a player already connected is kicked by the game at match start instead, with an empty reason and no `PreLogin` line) | `ban.join_refused` |

The `LogOnlineGame: Banning player` / `Kicking player` lines of the same ban and the `LogNet: PreLogin failure` twin of the refusal carry nothing new and stay unread. `N/A` (admin label) and `RCON` (source) are what an RCON ban prints; the shape of a ban typed by an in-game admin was not captured, so both fields accept any text. `interval` is the ban length as logged (`4m`, `1d`, `0`); `expires_at` is the line time plus `interval` with the panel's `ban_length` grammar (`@squad/shared-config`), `null` for a permanent ban or an interval outside the grammar.

Both events are stored in `events` and published like any other, so they appear in the events journal with the player ids redacted for readers without `player:view`. A `ban.join_refused` runs no join-time handler: the refused player never produces `player.connected`, so alt-ban, banned-name, banned-IP, external-ban and the VIP warning (and the `enqueueKick` they use) behave as before, and the join correlation of a neighbouring player is untouched.

For a new `ban.observed`, `handleBanObserved` (`src/ban-observation/store.ts`, run by `enforceOnNewEvent`) decides who caused the ban:

1. It looks for the panel's own ledger row: a `moderation_actions` row with `action_type = 'ban'`, the same server, the same player (SteamID64 or EOS id) and `created_at` within 2 minutes of the log line, not yet linked, closest in time first. The panel records its ban only after worker-rcon returned the game's reply, so the log line can be handled first: the lookup repeats after pauses of 1 s, 3 s and 6 s (10 s in all).
2. A match gets `context.game_observed_event_id` and `context.game_observed_at`. Besides telling which log line belongs to the ban, this is the first confirmation that the game really applied it (the RCON reply wording is still unproven). The claim is a conditional `UPDATE`, so one ledger row is linked to one log line even when two arrive together.
3. No match (an in-game admin, another tool, a ban whose ledger row is older than the window) leaves the observation alone. **No ledger row is created from an observation by log-ingest**: a ban the panel issued cannot be recorded twice, and a ban the panel did not issue cannot reach the published remote ban list on its own. Only an operator can turn one into a ledger row (`POST /api/v1/servers/:id/bans/adopt`, [remote-lists.md](../../../operations/remote-lists.md#adopting-an-unmanaged-ban)). A player the panel has not seen yet is not created either.

Replays are harmless: the handler runs only for an event the `events` insert reported as new. A worker restart inside the 10 s retry window loses the link of a line handled just before it; the observation itself is already stored. Every refused join attempt is one `ban.join_refused` row; there is no throttle, because the log read for #196 held three in about 15 hours for one player.

## Match open and close

- Squad prints every `Match State Changed from X to Y` line twice, under `LogGameMode` and under `LogGameState`, a few milliseconds apart (captured on v10.3.1, `test/log-ingest/patterns.test.ts`). `LogIngestor` keeps the last target state `Y` and ignores a line whose `Y` equals it, whichever category comes first or when only one is logged, so a round yields one `match.started`, one `match.ended` and one `matches` row. The state resets on `LogWorld: Bringing World` and on a server exit (#191).
- The layer comes only from `Bringing World` (classname, e.g. `Harju_RAAS_v1`). The `close` command carries it and `closeMatch` fills `layer`, `map` and `game_mode` when the row was opened without them. The human name on the ticket line (`Harju RAAS v1`) is never stored as the layer.
- When the ingestor never saw the round start (it was re-created after a worker restart or a re-attach), `match.ended` and a server exit become a `close_server_down` with `startedAt = null`. The store closes the newest open round that began at or before the end line, so the replayed tail of the previous round cannot close the live one (#186). `CombatLookups.matchId` takes the newest round that started at or before a line and attaches the line only if that round had not ended; it never falls through to an older open row.
- `handleMatchCommand` reports through `onOpenConflict` an `open` dropped because a round with the same `started_at` exists (logged as `match open dropped`).
- On an `open` match command, `closeStaleMatches` (`src/match/store.ts`) closes the server's `matches` rows with `ended_at IS NULL` that started before the new match (`end_reason='server_restarted'`, `ended_at` = new match start). Rows starting at or after it are untouched, so a replayed older `open` cannot close the live round.
- On `close` / `close_server_down`, `handleMatchClose` (`src/match-roster/store.ts`) writes one `match_players` row per player with at least 60 s of play: `joined_at`/`left_at`/`play_seconds` from overlapping `player_sessions`; `team` and `squad_name` from `rcon:roster:{id}` and `rcon:squads:{id}`, only for players online at close (others, and squads missing from `rcon:squads`, stay `null`); a snapshot polled outside `[started_at, ended_at + 120 s]` is ignored; if Redis is down the rows are written with `null` placements. Kills, deaths and the rest come from combat `events` (`applyMatchCombatStats`).

## Player-connect correlation

1. `LogSquad: PostLogin: NewPlayer: … (IP: <ip> | Online IDs: EOS: <eos> steam: <steam>)` queues `{ chainId, ts, ip, eosId, steamId64 }`, where `chainId` is the `[n]` after the timestamp. A `PostLogin` without a `steam:` id (Epic-only player) does not match and produces nothing, because the `player.connected` payload requires a Steam id.
2. `LogNet: Join succeeded: <name>` takes the queued entry with the same chain id, only within 2500 ms of the `PostLogin`, and emits `player.connected` with the name from the join line. A join line whose chain id has no queued entry emits nothing: taking the oldest entry instead would give the identity of a player whose join never arrived to the next one (SquadJS pairs by chain id only). Entries older than the window are dropped.
3. `LogNet: UChannel::Close … PC: <PlayerController>_C_<n>, … UniqueId: RedpointEOS:<eos>` emits `player.disconnected` with the lower-cased EOS id and `steam_id64: null`: the line has no Steam id. A close line with `PC: NULL` (a connection refused before login) emits nothing.

The rules replaced the `AddClientConnection … RemoteAddr` and `LogRedpointEOS: EOSNet … EOS:<id> Steam:<id>` rules of the first versions, which matched no line a real server writes (#266). `PostLogin` and the chain-id pairing follow SquadJS `player-connected.js` / `player-join-succeeded.js`; the fixtures of `test/log-ingest/real-connect-lines.regression.test.ts` are the shapes of a public SquadTS capture (2025-01-27) with the ids and the address replaced. Enabling the rules these events feed (banned names and IPs, alt-ban, external bans, VIP warning, clan guard, GeoIP) is an owner decision, see #266.

## GeoIP

`GeoIpProvider` (`src/geoip/provider.ts`) follows the singleton `geoip_settings` row (`/api/v1/integrations/geoip`) and does nothing until GeoIP is enabled with an account id and license key.

- Refresh (startup, then hourly): when the database is missing or older than 7 days, `refreshGeoLite2Db` downloads GeoLite2-City with HTTP Basic credentials (key decrypted with `APP_ENCRYPTION_KEY`), extracts the `.mmdb` (`extractMmdbFromTarGz`), writes it atomically to `GEOIP_DATA_DIR` and updates `geoip_settings.db_path` / `last_refreshed_at`. Failures warn and retry hourly.
- Lookup: on `player.connected`, `handlePlayerConnected` resolves the IP through `createMmdbLookup(db_path)` (settings re-read every 60 s) and stores country, region, city, time zone and coordinates in `player_ip_history` via `recordIpObservation`. Without a database the geo fields stay empty and a later observation backfills them.

## Graceful shutdown (SIGTERM / SIGINT)

Stop heartbeat, retention interval and reconcile interval; abort all tails; wait up to 10 s for queued match, vote, report and combat work (`WorkTracker`, a warning names what was left); `redis.quit()`; `bridge.close()`; exit 0.

## Error handling

| Scenario | Behaviour |
|---|---|
| Bridge socket unavailable on start | `BridgeClient` queues and reconnects |
| `containerLogsFollow` stream ends | warn; next reconcile reattaches |
| `publish()` Redis error | error log; no dedup key, so a replay publishes again |
| Malformed log line | `parseLine` returns null; dropped silently |

## Ledger bans held only by the published list (#196)

A panel ban on a server that pulls the ban list (`servers.bans_via_remote_list` on and a bound token fetched recently) is a ledger row with `context.enforced_via = 'remote_list'`, a kick and an entry in the list, not a line in `Bans.cfg`; the game applies it at its next match start. `handleLedgerBanConnect` (`src/ledger-ban/store.ts`, run next to the other connect handlers) covers the time until then and a match start whose list fetch failed (the game then loads 0 bans): for a `player.connected` it looks up unreverted `ban` rows of that server for the player's SteamID64 or EOS id with `enforced_via = 'remote_list'`, keeps those `isBanInForce` (`@squad/shared-config`, the rule the list uses) and queues an `AdminKick` (`Banned: <reason>`) through `enqueueKick`. A 5-second per-player-per-server dedupe window (`ledgerban:cooldown:<server id>:<id>`) only absorbs a duplicated connect line or a redelivery; a player who is kicked or refused and reconnects later is kicked again (the 60-second kick-loop window of the other handlers would have let him stay in). A kick that was not delivered releases the window. It writes no ledger row and no event (the ban already has a row; the kick is in the RCON journal). File-held bans (`bans_cfg`, or rows from before `enforced_via` existed) are ignored here: the game refuses their join itself.
