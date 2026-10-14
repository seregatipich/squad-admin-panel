# worker-scheduler

Executes time-driven work for Squad servers. Every 30 s (default) it runs five ticks:

- **Rotation calendar:** one-off `rotation_schedule` entries enqueue `AdminSetNextLayer` or `AdminChangeLayer` through worker-rcon. Weekly `rotation_profiles` replace only the managed `LayerRotation.cfg` segment through the host bridge.
- **Scheduled tasks:** `scheduled_tasks` run restart / layer / broadcast actions on a one-off instant or a recurring cron. A broadcast can rotate through `params.messages` (cursor `rotation_index`) and is echoed into `chat_messages` (scope `broadcast`, source `panel`) as the task creator.
- **Map auto-selection:** picks the next layer from a per-server candidate pool (weighted-random or least-recently-played, with layer/map cooldowns) and applies exactly one `AdminSetNextLayer` per match, idempotently, skipping depot-update windows. If the worker is down at a match boundary no pick is applied and the server falls back to the static `LayerRotation.cfg` list last synced (accepted trade-off of the map-rotation ADR).
- **Season finalisation:** closes every `active` season whose `ends_at` has passed, setting `status='closed'` and `finalized=true` in one statement (only while `finalized` is false, so an overlapping pass writes no second audit row), then flushes the `leaderboard:*` cache. `loadActiveSeasonTarget` returns only active, non-finalized rows, so the leaderboard aggregator stops recomputing a finalised season.

## Code

```
apps/workers/src/scheduler/
  index.ts                    runWorker spec: the tick, the bridge
  rotation-schedule-tick.ts   one-off execution
  rotation-profile-tick.ts    weekly managed-segment application
  scheduled-task-tick.ts      tasks + broadcast rotation/echo
  map-vote-tick.ts            per-match map auto-selection
  season-finalize-tick.ts     closes and freezes expired seasons
  deps.ts, deps/              loaders, writes and tick deps per tick (shared.ts: depot check, RCON enqueue, audit)
```

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
