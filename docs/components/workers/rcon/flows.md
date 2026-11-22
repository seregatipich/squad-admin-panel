# worker-rcon — Flows

## Startup and reconcile (every 15 s)

Startup: `runWorker` fatal-exits if `DATABASE_URL` or `REDIS_URL` is missing, connects Postgres and Redis (log lines also go to the panel log stream) and starts the heartbeat; `setup` fatal-exits if `APP_ENCRYPTION_KEY` is missing or not 32 bytes, then the worker subscribes to the refresh hints, runs `reconcile()` once and arms the 15 s interval. The heartbeat stops while the reconcile pass is stale or no connected server's polling loop makes progress.

Reconcile:

1. Select `servers` joined with `server_credentials` and `server_settings`; decrypt each password blob (a decrypt failure logs an error and skips that server; a DB failure skips the cycle).
2. For each `starting`/`running` server: create and start a `PerServerSupervisor` if none exists, otherwise update its target (password rotation; a changed endpoint recreates it).
3. Stop supervisors whose server is no longer wanted.
4. If anything was added or removed, fire-and-forget emit `rcon.targets.changed` (`{ added, removed, total }`); nothing is emitted for an unchanged set.

## Per-server connection loop

`PerServerSupervisor.connectLoop` repeats:

1. Write `rcon:status:{id}` = `{ state: "connecting" }`; open TCP (5 s timeout); send `SERVERDATA_AUTH` and wait for Squad's two-packet reply (empty `SERVERDATA_RESPONSE_VALUE` id 0, then `SERVERDATA_AUTH_RESPONSE` with the request id).
2. Success: `state: "connected"`, `rcon.connected` envelope and diag event, start the command-queue consumer, then the poll timers. A full poll runs at once (not after the 30 s timer), so a reconnect reconciles `player_sessions` right away. When that first roster after an outage finds open sessions it emits diag `rcon.sessions_resumed` (`resumed`, `closed`, `outageMs`, `origin`, `disconnectReason`); an outage that found no open session emits nothing.
3. Failure: `rcon auth rejected` (id=-1) or `rcon auth timeout` also emits diag `rcon.auth_failed`. Always emit the `rcon.disconnected` envelope and diag event (`reason`: `remote-close`, `explicit-close`, the auth error string or `unknown`), write `state: "connecting"` with `reason: "reconnect-backoff"`, emit `rcon.reconnect_attempt`, sleep with exponential backoff (1 s to 60 s) and retry. Authenticating does not reset the backoff; only a session that stayed up 60 s does, so a server that accepts auth and then drops is redialled at growing intervals. The third such young connection in a row (a failed dial in between restarts the count) emits diag `rcon.displaced` once and silences `rcon.reconnect_attempt`; the episode ends as soon as a connection has stayed up for 60 s, or a dial fails, and the redial continues throughout.

Every 90 s `RconClient.keepalive()` sends `ShowServerInfo` so the socket does not die silently from inactivity.

## Command journal

Every command that goes out over a panel-owned RCON connection leaves rows in `rcon_command_journal` ([data-model](../../db/data-model.md#rcon_command_journal)), so "which commands did anything send to this server in the last minute, from where, with what reply" is a SQL query (#185). The panel's own polls (`ListPlayers`, `ListSquads`, `ShowServerInfo`, `ShowNextMap` sent by the pollers, and the idle keepalive) are tagged `poll` / `keepalive` and are not written one by one, because they are high-volume, read-only and their replies hold player identities: each verb leaves one `rollup` row per minute (`poll_count`, `poll_errors`, `duration_ms` = p95, `duration_max_ms`, `ts` = the minute), written when the first poll of a later minute arrives or the connection ends, plus a full row for every failed poll and for the first poll of each connection (never with a list reply). The same verbs from any other source are journalled in full. Every row carries the `connection_id` of its socket.

- **Where.** `RconClient.exec(command, meta)` reports to `RconClientOptions.journal`: a `sent` event immediately before the first socket write (the write-ahead record; awaited for at most 250 ms and failing open, so a journal outage never blocks a kick), then a terminal one. The client imports neither a database nor Redis. `RconCommandQueue` reports what the client cannot see, the command it declines before the wire (`stale`, `expired`, `duplicate`, `invalid_request`), as one `refused` event.
- **Who.** The stream entry carries an optional `source` field next to `request` (`api:<route>`, `worker:<component>`), outside the strict request JSON so a worker of the previous release still reads the entry; an entry without it is `legacy`. The queue hands `{ requestId, source, actorPlayerId }` to the client.
- **How it travels.** `RedisJournalWriter` appends each row to the Redis stream `rcon:journal` (`MAXLEN ~ 100000`); the `journal-flush` loop of `worker-rcon` (`runJournalFlush`, the shared `runStreamConsumer`, group `rcon-journal-flush:v1`) inserts it with `ON CONFLICT (id, ts) DO NOTHING` and deletes the delivered entry. A malformed entry is dropped, a row the database rejects is retried and dead-lettered by the shared reclaim sweep. `RCON_COMMAND_JOURNAL=off` disables both. A failing write is logged once a minute and leaves a gap; it never fails a command.
- **Join to the audit log.** A route that sends a command passes its request to `sendRconCommandViaWorker` (`linkTo`), and the request's audit row stores the RCON request ids in `audit_log.context.rcon_request_ids`, the key of `rcon_command_journal.request_id`. Every operator route that sends a command does this: broadcast, player and squad messages, squad actions, the map routes, server stop, and the moderation routes (single action, bulk, local ban of an external ban). The direct fallbacks and the config reload push carry no id. A route that enqueued nothing adds no key.
- **The API's direct connection** (`rconSendOnce`, used by the server stop route and the config reload when the worker is not connected) bypasses worker-rcon, so it journals itself, with source `api:direct:<route>`, straight into the table (`directRconJournal`). `journal-ratchet.test.ts` fails if a new call of `RconClient.exec`, a new implementation of the protocol or a bare `rconSendOnce` call appears.
- **Outcome vocabulary.** `sent` then `replied` is a reply; `sent` then `timeout`, `socket_closed` or `client_closed` is a command that may have reached the game (`sent` alone, with no terminal row, is a process killed mid-command); `refused` never reached the wire. A `sent` row older than the command timeout (10 s) with no terminal row is the command that was in flight when something died.
- **In flight at a drop.** The `rcon.disconnected` diagnostic carries the `connection_id` of the socket and its `last_commands`; the journal answers the same question with `SELECT request_id FROM rcon_command_journal WHERE server_id = $1 AND connection_id = $2 AND phase IN ('socket_closed', 'client_closed', 'timeout')` (and a `sent` row with no terminal row for a process killed mid-command).
- **What it cannot see.** Only the panel's own sockets: another client holding the RCON password (a script, a hosting panel, RNSquadJS) is invisible to it. The reconciliation below catches such a client indirectly.

### Reconciliation with the game log

The game logs every admin command it runs (`LogSquad: ADMIN COMMAND: <summary> from RCON`, parsed by log-ingest into `rcon.admin_command` events). Every 60 s `JournalReconciler` (`reconcile.ts`, enabled with the journal) takes the events of the window since its last pass, up to 2 minutes ago (log-ingest and the journal flusher need that long), drops the read-only summaries (`ListPlayers`, `ListSquads`, `ShowServerInfo`, `ShowNextMap`, `ListDisconnectedPlayers`), the commands whose source is not `RCON` and the summaries matching `RCON_RECONCILE_ALLOWED_SUMMARIES` (known second clients), and matches each remaining command one-to-one with a journal `sent` row of the same server within 10 s. Commands left over raise one `rcon.unjournaled_command` diagnostic per server (count, the first word of up to five summaries, first and last time; no ids or free text). The log names the source `RCON`, never the sender, so a finding says "not the panel's client" and nothing more. It needs a log source for the server (no `rcon.admin_command` events, no findings), and a journal write that failed open shows up as a finding too. The first pass starts at the worker's start; a failed pass is repeated over the same window. Only the summary forms `ListPlayers from RCON` and `Kick applied from RCON` are fixtures; the wording of other summaries is unverified for game v10.6.2, so every summary that is not on the read-only list counts as mutating.

## Operator pause (#194)

A host that allows one RCON connection lets a maintenance tool or a manual console in only if the panel stays away. An operator with `server:rcon_pause` (and the `manageserver` squad permission) pauses the server for 1 to 240 minutes (default 30): `PUT /api/v1/servers/:id/rcon-pause` writes `rcon:pause:{id}` and publishes the server id on `rcon:pause:changed`; `DELETE` lifts it. The reconcile pass hands the pause to the server's `PerServerSupervisor` (`Target.pause`, which `connectionChanged` ignores, so a pause never replaces the supervisor), and the 15 s pass is the fallback when the message is missed and the only path for an expiring pause.

- **Taking effect.** A live connection ends through the ordinary disconnect path (diag `rcon.disconnected`, reason `paused by operator`): timers stop, the command-queue consumer stops and the client closes. `player_sessions` follow the outage rule above: they stay open and are closed at the last poll if the pause outlasts `sessionOutageCapMs` (120 s). It does not go through `stop()`, which is one-shot.
- **While paused.** The loop dials nothing and publishes `rcon:status:{id}` = `{ state: "paused", until, by_name, ... }` instead of `connecting`, so a deploy during a pause does not flicker to "переподключение"; the status is rewritten every 120 s because its key expires after 300 s. A worker restart or a credentials edit builds a new supervisor that starts paused from the same key. Diag `rcon.paused` is raised once per pause. Chat sent during the pause is not archived, the live roster is blank and session, kit-time and seeding accounting have a gap.
- **Ending.** At the deadline, on `DELETE` or when the key is gone the loop starts over from the initial backoff (diag `rcon.resumed`).
- **Commands.** `sendRconCommandViaWorker` answers `{ attempted: false, reason: 'rcon_paused', detail: <until> }` and enqueues nothing; the API's direct `rconSendOnce` fallbacks (server stop, config reload) are skipped as well, because a connection of their own would displace the tool the pause is for. Background producers keep enqueueing; their entries are dropped as `stale` (45 s) once a queue runs again, never replayed.
- **Readers.** Discord shows a paused server as offline; `metrics-sampler` keeps sampling its container; config-sync's best-effort `Admins.cfg` reload is skipped and nothing re-sends it after the resume (worker-rcon sends no reload on connect: the game reads the written file at its next restart or reload), while the outbox delivery keeps retrying until the reload is confirmed; the server page shows a warning banner with the operator, the deadline and a "Возобновить" button.

## Live refresh (roster 2 s, server info 5 s, hints at once)

Two light, RCON-only refreshes feed the panel's live views and never touch the database:

- **Roster**: `ListPlayers` + `ListSquads` to `rcon:roster:{id}`, `rcon:squads:{id}`, the `rcon.roster` live-bus event and `player_count`/`squad_count` in `rcon:status:{id}`. Bodies are sent with a full `SET` only when their content changes; every other refresh overwrites just the fixed-width `polled_at` in place (`SETRANGE`, one Lua script) and renews the 90 s TTL, so the AOF gets a few dozen bytes instead of the ~25 KB roster every 2 s. Parsers accept the Squad 25594911 layouts (`Party ID`, trailing `Vehicle`, `- Tickets: n`) and older ones. `RosterParseGuard` refuses a roster it cannot trust: a reply with rows the parser could not read, or a `ListPlayers` list shorter than the `ShowServerInfo` player count by more than `max(3, 10 %)`. The refresh then keeps the last roster/squads, skips squad tracking (a shrunken list would read as squads disbanding and close the sessions of every dropped player), publishes `roster_parse_error` and emits `rcon.roster_distrusted` ([api.md](api.md#redis-key-rconstatusserverid)).
- **Server info**: `ShowServerInfo` + `ShowNextMap` to `current_map`, `next_level`, `next_layer`, `game_mode`, `public_queue`, `tickrate_rt` in `rcon:status:{id}`.

Writes merge into the fields other paths read, so a roster write never blanks the map. `rcon:status:changed` is published only when a rendered field or the state changes (tickrate and timestamps excluded).

Both run once right after connect, then on their timers, and out of band on a refresh hint: worker-log-ingest parses `player.connected`, `player.disconnected`, `match.started` or `match.ended` and `PUBLISH`es `{server_id, scopes, reason}` on `rcon:refresh` (`roster` for joins/leaves, `roster` + `info` for match boundaries). Hints within 100 ms share one round-trip, and a busy client makes the hint wait instead of dropping it. A roster hint is repeated once 1.5 s later because Squad logs a join slightly before `ListPlayers` lists the player.

## Squad history (every roster refresh)

Both refreshes pass their rows to `trackSquads` right after writing `rcon:squads:{id}`:

1. `buildSquadSnapshot()` keys each squad by `(team_id, squad_id, creator EOS id)` (Squad reuses numbers; squads whose creator has no EOS id are skipped) and finds each leader.
2. `diffSquads()` (`squad-tracker.ts`) compares with the previous snapshot. A new identity is `squad.created`, dated by the unsolicited RCON notice `... has created Squad <n> (Squad Name: ...)` if one arrived in the last 10 s (`squad-broadcast.ts`), otherwise by the refresh time. A different leader is `squad.leader_changed` with `reason` `passed` (old leader still in the squad), `left_squad` (online elsewhere) or `disconnected` (not in `ListPlayers`). A vanished identity is `squad.disbanded` (with `creator_was_leader`). A change faster than one refresh (A, B, C) is recorded as A to C.
3. Each event is XADDed to `events:server:{id}` and inserted into `events`.
4. `applySquadEvent()` (`squad-crowns.ts`) folds it into the creator's history; creators with a crown are written to `rcon:squad-crowns:{id}`.

No false events: the first snapshot after start or (re)connect is a baseline (crowns are reloaded from Redis). A `match.started`/`match.ended` hint deletes the crown hash and makes the next snapshot a baseline; after `match.ended`, snapshots stay baselines until one lists no squads or `match.started` arrives. If every squad of a snapshot with at least 3 squads vanishes in one refresh (a map change without a hint), crowns are cleared and nothing is reported. Tracking never throws: failures are logged (`squad tracking failed`, `squad event persist failed`).

## Poll cycle (every 30 s)

1. `ListPlayers` then `upsertPlayers()` then `accruePlayerKitTime()`.
2. `reconcilePlayerSessions()` opens a `player_sessions` row for every roster player without one and closes rows of players no longer listed. Best-effort: a failure is logged and is not a poll failure.
3. `ListSquads` to `rcon:squads:{id}`; `ShowServerInfo`; `ShowNextMap`; A2S probe.
4. Emit `rcon.players_polled`; write `rcon:status:{id}`.
5. After 3 consecutive poll failures the client is closed and the reconnect loop runs. Open sessions are **not** closed by the disconnect: the first reconcile after the reconnect keeps players still on the roster and closes the others at the last successful poll, so the unobserved gap is not credited as play time. If RCON stays unobservable for `sessionOutageCapMs` (120 s), the outage timer closes every open session at the last successful poll. A roster the parse guard distrusts is not reconciled and keeps the sessions open until the cap. The timer starts once per outage; failed redials do not restart it.

## Operator command queue

The API writes P0 commands to `rcon:commands:{id}`; the worker consumes the stream only while that server's RCON client is authenticated.

1. `RconCommandQueue.ensureGroup()` creates group `worker-rcon:commands:v1` at id `0` with `MKSTREAM`, so commands accepted before the first worker start are not skipped.
2. `XREADGROUP ... >` receives up to 10 entries; each request is validated against the shared contract and mapped to one whitelisted command (`AdminBroadcast <message>`, `AdminEndMatch`, `AdminReloadServerConfig`, the squad actions `AdminForceTeamChangeById`, `AdminDisbandSquad`, `AdminRemovePlayerFromSquadById`, ...).
3. If the entry carries a passed `deadline_at`, the worker skips execution, writes an `ok:false` result with `error: "expired"` and `XACK`s: the API already answered `timeout`, so running it now would leave no audit record and could double-apply after a retry.
4. Otherwise it executes through `RconClient.exec()` (same FIFO as polling and keepalive), writes `rcon:command-result:{request_id}` (TTL 120 s) and `XACK`s. Validation or RCON failures write `ok:false` and still `XACK` (the `error` of a timed-out command is `rcon exec timeout: <verb>`, never the arguments, because it reaches HTTP clients and the diagnostic stream); malformed entries without `request_id` are only acknowledged.
   `ok:true` means only that the socket delivered a reply: the worker does not read the text, so a command the game refused (`Unable to find player ...`) is `ok:true` too. The readers classify the stored `response`: `classifyRconReply` marks a known rejection or, given the command, its captured success wording (broadcast, layer commands, end match, config reload), and `rconReplyOutcome` turns the rest into `unconfirmed` (kick, ban and warn have no captured success wording; the squad actions have their own verified wording; see [Game replies](../../api/api.md#game-replies-all-rcon-backed-routes)). A fire-and-forget producer that does not read the result records "queued", not "applied".
5. Every 30 s the consumer `XAUTOCLAIM`s entries idle over 60 s and replays them; if `rcon:command-result:{request_id}` already exists it only `XACK`s.
   Each entry is handled on its own: one that throws (Redis failing mid-entry) is logged as `rcon command entry failed; left pending for the reclaim sweep` and the rest of the batch still runs. A `NOGROUP` reply to the read (the stream was deleted) makes the loop re-create the consumer group.

If the API accepted a command into the stream and then times out waiting, it does not retry through direct RCON, which avoids double side effects for `AdminEndMatch` and config reload. The queue is at-least-once around the real side effect: a crash after Squad accepts the command but before the result is written may execute it again on reclaim.

## Graceful shutdown

Clear the reconcile interval, wait for a pass in flight, `supervisor.stop()` for all targets (stops consumers, closes sockets, rejects pending commands), quit the hint connection, stop the heartbeat, close Postgres, `redis.quit()`, exit 0. A shutdown that stalls is forced to exit 0 after 3 s. A shutdown, a deploy or an endpoint redial leaves `player_sessions` open for the next supervisor to resume (see the presence marker in [data-model.md](data-model.md)); only a target removed from the set closes its sessions.

## Error handling

| Scenario | Behaviour |
|---|---|
| Connect (5 s) or auth failure | Reconnect with backoff |
| `exec()` timeout (10 s) | `consecutivePollFails++`; after 3, reconnect |
| Redis `XADD` failure | Log warn, continue |
| Command stream read failure | Log warn, retry while connected |
