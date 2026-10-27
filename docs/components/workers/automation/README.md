# worker-automation

## Purpose

The trigger-rule engine. It consumes every `EventEnvelope` from `events:global` and each `events:server:<id>` stream, evaluates the user-defined `automation_rules` against each event and executes every match's action.

## Behaviour

- Redis consumer-group loop (`src/dispatch.ts` over `runStreamConsumer` in `@squad/worker-kit`) on a `redis.duplicate()` connection of its own, closed at shutdown, so the blocking `XREADGROUP` never queues the heartbeat, diag or rule-engine commands; streams are discovered with `SCAN`, not a DB query. Dedup per consumer group via `dedup:<group>:<event_id>`.
- Loads enabled `automation_rules` (cached ~15 s), builds a trigger input per event and evaluates every in-scope rule with the pure engine (`evaluate` in `@squad/shared-types`). Event-driven conditions handled here: `player_count` (off `rcon.players_polled`, edge-triggered per server), `player_flag` (off `player.connected`, flags from the `players` row), `time_of_day` (off any event, per-rule cooldown). `chat_keyword` is evaluated in `worker-log-ingest` (chat is not on the event stream).
- Actions run through the shared `runMatch`: `rcon_command`/`kick`/`warn` enqueue an operator command on `rcon:commands:<serverId>` for worker-rcon; `notify_admin` is only recorded (`automation_runs` + `audit_log`) and logged at warn level, not delivered by email/web-push.
- Every firing is written to `automation_runs` and `audit_log`. Rules are managed and dry-run through the API, see [api.md](./api.md).
- Publishes `worker:heartbeat:automation`.

## Code location

```
apps/workers/src/automation/
  index.ts          - `runWorker` spec: the dispatch loop and the rule runtime
  dispatch.ts       - consumer group, envelope parsing, dedup key, onEnvelope hook
  rules/runtime.ts  - envelope -> trigger input, evaluate, fire matches (cooldown, edge latch)
  rules/deps.ts     - load rules, resolve player flags, enqueue RCON, record run + audit
```

The engine (`automation-engine.ts`, `automation-actions.ts`) lives in `@squad/shared-types` so the worker and the dry-run API route share one implementation.

## Related docs

- [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md)
- [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
