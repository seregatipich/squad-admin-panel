# worker-automation - Flows

## Startup

`runWorker` connects Postgres and Redis (exit 1 if either URL is missing), starts the heartbeat and then the dispatch loop (a `LoopJob` of the plan, so a loop that dies ends the process and one that stops iterating stops the heartbeat); `SIGINT`/`SIGTERM` stop the loop and close both.

## Dispatch loop (`runDispatchLoop`, `src/dispatch.ts`, on `runStreamConsumer` from `@squad/worker-kit`)

1. Discover streams (`events:global` + `SCAN events:server:*`) at most every 30 s; a failed discovery keeps the previous set.
2. Create a missing consumer group (`XGROUP CREATE ... 0 MKSTREAM`, `BUSYGROUP` swallowed). It starts at `0` so events published before discovery are delivered. A failed creation is retried next iteration.
3. Every 30 s and at boot, `XAUTOCLAIM` entries idle over 30 s and process them like new ones.
4. `XREADGROUP` over all streams (`BLOCK` 1 s, `COUNT` 50). `NOGROUP` (Redis lost data) forgets the created groups so they are re-created.
5. Per entry:
   a. Parse and validate the `envelope` field (malformed: log, ack, skip).
   b. `GET dedup:<group>:<event_id>`: present means already handled, ack, skip.
   c. Run `processAutomationEnvelope`: map the envelope to a trigger input (`player_count` from `rcon.players_polled`; `player_flag` from `player.connected`; `time_of_day` from any event), load rules, `evaluate`, and `runMatch` each match - enqueue the RCON command or notify, write `automation_runs` + `audit_log`. The RCON request id is `automation:<event_id>:<ruleId>`, so a redelivered envelope cannot run the same kick/warn/command twice (worker-rcon runs a request id at most once). A `time_of_day` match is gated by the `automation:tod:<ruleId>:<serverId>` cooldown; a firing whose `runMatch` throws releases it. A firing that records `failed` keeps the claim (and the `player_count` latch) when the failure will repeat (`action_result.retryable = false`: the game rejected the command or the request is invalid), so the rule records one failed run per window or per crossing instead of one per event or roster poll; a failure a later attempt can fix (worker-rcon not connected, a stale command, Redis down) cuts the claim to a 60 s retry backoff. Both are failure markers tied to the rule's version, so editing the rule re-arms it (see [data-model.md](./data-model.md)). If the rule set or trigger input cannot be loaded (e.g. database down) the hook rejects before anything fired.
   d. `SET dedup:<group>:<event_id> ... NX`, then `XACK`.
6. Delivery is at-least-once: any failure in step 5 leaves the entry pending without a dedup key and the reclaim retries it. If the loop itself ever rejects, the process exits 1 so the container restarts.

## Shutdown

Set the stop flag, stop the heartbeat, await the in-flight iteration, `redis.quit()`, exit 0.
