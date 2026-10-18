# worker-scheduler

Executes time-driven work for Squad servers. Every 30 s (default) it runs two ticks:

- **Scheduled tasks:** `scheduled_tasks` run restart / broadcast actions on a one-off instant or a recurring cron. A broadcast can rotate through `params.messages` (cursor `rotation_index`) and is echoed into `chat_messages` (scope `broadcast`, source `panel`) as the task creator.
- **Season finalisation:** closes every `active` season whose `ends_at` has passed, setting `status='closed'` and `finalized=true` in one statement (only while `finalized` is false, so an overlapping pass writes no second audit row), then flushes the `leaderboard:*` cache. `loadActiveSeasonTarget` returns only active, non-finalized rows, so the leaderboard aggregator stops recomputing a finalised season.

## Code

```
apps/workers/src/scheduler/
  index.ts                    runWorker spec: the tick, the bridge
  scheduled-task-tick.ts      tasks + broadcast rotation/echo
  season-finalize-tick.ts     closes and freezes expired seasons
  deps.ts, deps/              loaders, writes and tick deps per tick (shared.ts: depot check, RCON enqueue, audit)
```

The scheduler does not touch the map rotation: it is edited only as `LayerRotation.cfg` in the config editor ([ADR](../../../architecture/decisions.md#map-rotation-is-edited-only-as-a-config-file)). Rows of the removed `set_next_layer` / `change_layer` task types that are still in `scheduled_tasks` are never loaded.

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
