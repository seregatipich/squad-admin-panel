# T12 survey: RCON codecs, clients and outcome contract (origin/dev 2de0599b8, 2026-10-29)

These are inputs for the T12.x briefs (#182). Every anchor is verified against `2de0599b8`.

## Codecs (2)

- **Worker codec** (`apps/workers/src/rcon/protocol.ts:1-140`). It exports the `SERVERDATA_*` constants, `RconPacket`, `encodePacket` and `RconPacketStream`. The stream strips Squad's 7-byte tail after the second empty probe reply (`101-112`, `130-139`), and it handles chat packets.
- **API codec** (`apps/api/src/lib/rcon-send.ts`). It is private to that file: its own constants, `encodePacket`, and a `decodePackets` generator. It uses fixed ids 1/2/3, has no tail handling (it closes on the first probe echo) and has no auth timeout.

## Clients (2)

- **Worker client.** `RconClient.connect` in `apps/workers/src/rcon/client.ts:177-221` refuses passwords containing CR, LF or NUL and guards against restricted addresses. It is built only in `supervisor/per-server.ts:387`.
- **API client.** `rconSendOnce` in `apps/api/src/lib/rcon-send.ts:71` has neither the address guard nor the password check. It is called from `routes/servers/stop.ts:124` and `:194`, and from `lib/server-configs/reload.ts:79`.

## Outcome decoding

There are 17 non-test `.attempted` reads in 9 files under `apps/api/src`:

| File | Lines |
|---|---|
| `moderation-actions.ts` | 796 |
| `server-squad-actions.ts` | 195, 260, 330 |
| `moderation-bulk.ts` | 226, 422 |
| `external-bans.ts` | 314 |
| `server-messaging.ts` | 82, 166, 240 |
| `moderation-enforce.ts` | 159 |
| `servers/stop.ts` | 101, 173 |
| `server-configs/reload.ts` | 50 |
| `server-map.ts` | 139, 195, 243 |

Types:

- `WorkerRconCommandOutcome` (`apps/api/src/lib/rcon-worker-command.ts:37-69`).
- `rconSendOnce`, which returns a raw `string` and throws on failure.
- `packages/shared-types/src/rcon-outcome.ts`, which holds `RconReplyVerdict`, `RconActionOutcome`, `RconOutcome` (stage), `AwaitedRconResult` and `RconDispatchOutcome`.
- Wrappers: `ReloadOutcome`, `EnforceModerationActionResult`, `SquadActionOutcome`, `KickResult` and `AdminsCfgReloadOutcome`. The last name is defined twice, in `workers/config-sync/rcon-reload.ts:19` and in `packages/db/src/schema/admins-cfg-sync-outbox.ts:14`.

## Journal and pause

- **Journal.** The worker path writes to the Redis stream `rcon:journal`, which `journal-flush` copies into the table `rcon_command_journal`. The API direct path uses `directRconJournal` and inserts rows directly with `requestId: null` and `actorPlayerId: null`, even though `stop.ts` knows the actor.
- **Pause.** The pause is the Redis key `rconPauseKey`. Only the worker reads it. The API learns about a pause only through the worker's status key (state `paused`).
- **Direct-path pause gap (inferred, not tested).** When `worker-rcon` is down, its status key expires after 300 s (`supervisor/status-publisher.ts:111-112`). The API direct fallback then dials `squad1` even while a pause key is set.

## Producers for `rcon:commands:<id>`

- **API.** Every API producer goes through `sendRconCommandViaWorker`, which always sets `deadline_at`. The timeout is 3000 ms in `stop.ts` and the default 4000 ms elsewhere.
- **Workers.** Every worker producer goes through `enqueueRconCommand` and sets no `deadline_at`. That covers:
  - config-sync `requestAdminsCfgReload` (fire-and-forget) and `confirmAdminsCfgReload` (4000 ms poll);
  - log-ingest kick enforcement, automation rules and the log-ingest chat trigger, which all go through `dispatchRconCommand` with a 2500 ms wait.
- **Consumer.** The consumer (`workers/src/rcon/commands.ts`) drops commands older than 45 s and enforces `deadline_at` when it is present.

## Tests that pin outcomes today

- **Stop:** `server-stop-rcon.test.ts`, `servers.test.ts`, `rcon-journal-direct.integration.test.ts`.
- **Reload:** `server-config-reload.test.ts`, `server-config-reload-worker.test.ts`, `server-configs.test.ts`, `config-sync/rcon-reload.test.ts`, `delivery.integration.test.ts`.
- **Broadcast:** `server-messaging.test.ts`, `server-rcon-pause.test.ts`.
- **Kick:** `moderation-bulk.test.ts`, `moderation-action-enforcement-failure.test.ts`, `rcon-game-rejection.test.ts`, `kick-enforcement.test.ts`, `dispatch-at-most-once.integration.test.ts`, `command-not-sent-diag.integration.test.ts`.
- **Mapping:** `rcon-worker-command.test.ts`, `rcon-worker-command-results.test.ts`, `shared-types/test/rcon-outcome.test.ts`.
