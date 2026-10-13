# worker-rcon — Testing

## Running tests

```bash
pnpm --filter @squad/workers exec vitest run --project rcon
# or from the repo root:
pnpm turbo run test --filter=@squad/workers
```

## Test files

All tests live under `apps/workers/test/rcon/`.

### `protocol.test.ts`

Unit tests for the Valve RCON encoder/decoder.

| Test | What it verifies |
|---|---|
| Encodes AUTH packet matching §0A.4 wire dump | Correct byte layout: size, id, type, body, double null terminator |
| Decodes the auth-ok double packet Squad sends | Empty `SERVERDATA_RESPONSE_VALUE` followed by `SERVERDATA_AUTH_RESPONSE` |
| Buffers partial packets across `push()` calls | `RconPacketStream` correctly reassembles split TCP frames |

### `parse-list-players.test.ts`

Unit tests for the `ListPlayers` response parser.

| Test | What it verifies |
|---|---|
| Returns empty list for an empty server | Both headers present, no player lines |
| Parses a single active player with all fields | `rcon_id`, `eos_id`, `steam_id64`, `name`, `team_id`, `squad_id`, `is_leader`, `role` |
| Handles `Squad ID: N/A` | `squad_id` is `null` |
| Ignores rows below the disconnected header | Recently-disconnected players are not returned |
| Keeps Cyrillic and emoji nicknames from real server-style output | UTF-8 nicknames survive parsing unchanged |

### `parse-list-squads.test.ts`

Unit tests for the `ListSquads` response parser.

| Test | What it verifies |
|---|---|
| Returns empty list for empty or malformed output | Non-squad output is ignored |
| Parses squads with team context, lock state, size, and creator ids | Team header context is copied into every squad row |
| Ignores squad rows before the first team header | Orphan rows do not leak a fake team |

### `parse-show-next-map.test.ts`

Unit tests for the `ShowNextMap` parser.

| Test | What it verifies |
|---|---|
| Parses a concrete next layer | `level` and `layer` are extracted |
| Returns null fields while the next layer is still a vote | `To be voted` does not masquerade as a layer |
| Returns null for empty or unexpected output | RCON errors do not throw |

### `parse-server-info.test.ts`

Unit tests for the `ShowServerInfo` JSON parser (Squad UE4 FName key convention).

### `supervisor.test.ts`

Unit tests for `RconSupervisor` reconcile lifecycle.

| Test | What it verifies |
|---|---|
| Starts a per-server supervisor on reconcile | `size()` increments when a target is added |
| Removes stopped target on reconcile | `size()` decrements when target removed from reconcile list |
| Does not re-add existing target on repeated reconcile | Idempotent reconcile does not double-count targets |
| Polls `ListSquads` and `ShowNextMap` and writes the squad cache | Real TCP fixture verifies the full poll command set |
| Executes queued operator commands over the connected worker RCON session | Real TCP fixture verifies `rcon:commands:{id}` consumption, result write, and `XACK` |

### `commands.test.ts`

Unit tests for the Redis Stream command queue.

| Test | What it verifies |
|---|---|
| Builds only whitelisted operator commands | `AdminBroadcast`, `AdminEndMatch`, `AdminReloadServerConfig` are accepted |
| Rejects unsupported commands and unsafe broadcast text | Arbitrary RCON and CR/LF/NUL broadcast payloads are blocked |
| Creates the consumer group from stream id `0` | Already-accepted commands are not skipped on first worker startup |
| Stores success and failure results and acknowledges stream entries | API callers receive a result through `rcon:command-result:{requestId}` |
| Reclaims idle pending entries through `XAUTOCLAIM` | Commands delivered to a dead consumer are replayed by the active consumer |
| Skips execution when a claimed entry already has a result key | Crash after result write but before `XACK` does not duplicate the RCON side effect |

### `supervisor-diag.test.ts`

Unit tests for the diag-emit surface added in Task 11 of the diagnostic-bundle plan. Uses a `vi.fn()` `Diag` stub plus a small in-process `net.createServer()` fixture that speaks the Squad two-packet AUTH dance to drive the connect-loop.

| Test | What it verifies |
|---|---|
| Emits `rcon.targets.changed` on net delta with `added`/`removed`/`total` | Adds, additions, and removals each produce one emit with the right payload |
| Does not emit `rcon.targets.changed` when the polling set is unchanged | Repeated reconcile of the same target list emits exactly once (initial add) and stays silent thereafter |
| Omits diag emits entirely when no `diag` is provided | `SupervisorOptions.diag` is optional; absence is a clean no-op |
| Emits `rcon.connected` with `serverId` when AUTH succeeds | Real TCP fixture, payload `{ host, port }`, severity `info` |
| Emits `rcon.auth_failed` with `error` severity when AUTH is rejected | Real TCP fixture replies with id=-1, payload `{ host, port, err }` |

### `contract.test.ts`

Subprocess contract tests (Redis DB 14, spawns `dist/rcon/index.js`).

| Test | What it verifies |
|---|---|
| Publishes heartbeat within 30s of start | `worker:heartbeat:rcon` key has TTL ≤ 30s |
| Heartbeat gate (`supervisor-progress.test.ts`, `index.test.ts`) | healthy with no targets, with answering servers and when the only server is down; stalled when every connected server's loop is stuck; healthy while one connected server progresses (the stuck one is counted in `stalled`); the beat stops when the reconcile pass is silent |
| Roster guard (`roster-parse-guard.test.ts`, `roster-format-change.integration.test.ts`) | a partly parsed reply and a roster far shorter than the reported count are not applied, the previous roster stays, a redacted `rcon.roster_distrusted` event is emitted; slack boundaries |
| Cache writes (`status-publisher.integration.test.ts`, `supervisor.test.ts`) | against real Redis: the ~25 KB `rcon:roster` / `rcon:squads` body is sent once while unchanged and rewritten when it changes; unchanged polls refresh `polled_at` and the TTL in place; a vanished key is recreated as valid JSON; a failed refresh falls back to a full write; `rcon.players_polled` carries `player_count` only |
| Exits 0 on SIGTERM within 5s | Graceful shutdown path |

## Coverage gaps

- `client.ts` is unit-tested with an in-process TCP fixture for command serialization; `supervisor-diag.test.ts` also exercises it indirectly for connect/auth-fail paths.
- `persist.ts` is covered by `persist.test.ts` (mocked client: which writes a poll issues), `persist.integration.test.ts` (real Postgres: an unchanged 80-player roster costs one statement, a stale or renamed one a fixed five regardless of roster size; `observation_count` counts name changes), `kit-time.integration.test.ts` and `player-sessions.integration.test.ts` (the ids `upsertPlayers` resolved are reused without a second lookup).
- The command queue is at-least-once for the actual RCON side effect. A crash after RCON execution but before result write can still replay after reclaim; a crash after result write but before `XACK` is covered by the result-key guard.
- `rcon.disconnected` and `rcon.reconnect_attempt` diag emits are not asserted in unit tests because the connect loop's backoff sleep makes their timing brittle in fake-timer mode; the e2e suite exercises them end-to-end during graceful-stop.

## Test data

Tests use hardcoded Squad log line samples matching actual v10.3.1 output documented in `§0A.4` and `§0A.5` of the project spec. No external fixtures are required.

## Squad 25594911 roster layouts, A2S and address checks (#126, #127, #96)

| File | What it pins |
|---|---|
| `parse-list-players.test.ts`, `parse-list-squads.test.ts` | the new `Party ID` / `Vehicle` / `Tickets` layouts, the old ones, and the unparsed-row counts |
| `roster-parse-guard.test.ts`, `redact.test.ts` | unreadable vs empty replies, once-a-minute warnings, no ids or names in a sample |
| `roster-format-change.integration.test.ts` | real supervisor, Redis and Postgres: the new layout is read; an unreadable one is flagged, keeps the last roster and emits no `squad.disbanded` |
| `a2s.test.ts`, `a2s-probe.test.ts` | probe outcomes, address policy with a stub resolver, the checked address is the one queried, `visible: null` plus `last_success_at` |
| `client.test.ts` | the RCON client refuses hostnames resolving to loopback, link-local, unspecified or non-allowlisted private addresses (stub resolver) |
| `chat-broadcast.integration.test.ts` | each chat line is XADDed to `rcon:chat:{id}`; a feed failure does not cost the archive or the live frame |
| `supervisor-backoff.test.ts` | a server that accepts auth and drops the session keeps doubling the reconnect backoff; a session that stayed up `stableConnectionMs` resets it |
| `chat-queue-bound.test.ts` | the per-server chat queue drops lines beyond 500 queued (`BoundedChain` itself is tested in `packages/worker-kit`) |
