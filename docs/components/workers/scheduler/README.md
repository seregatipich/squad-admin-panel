# worker-scheduler

Executes time-driven work for Squad servers. Every 30 s (default) it runs three ticks:

- **Scheduled tasks:** `scheduled_tasks` run restart / broadcast actions on a one-off instant or a recurring cron. A broadcast can rotate through `params.messages` (cursor `rotation_index`) and is echoed into `chat_messages` (scope `broadcast`, source `panel`) as the task creator.
- **Season finalisation:** closes every `active` season whose `ends_at` has passed, setting `status='closed'` and `finalized=true` in one statement (only while `finalized` is false, so an overlapping pass writes no second audit row), then flushes the `leaderboard:*` cache. `loadActiveSeasonTarget` returns only active, non-finalized rows, so the leaderboard aggregator stops recomputing a finalised season.
- **Stale ban-list fetch (#196, S6):** at most every five minutes, finds running servers with an active bound ban token whose game missed the list fetch of its latest match start while a ban lives only in the published list (`loadBanListFetchStaleness` in `@squad/db`, the same verdict as the `stale_fetch` flag of `GET /api/v1/servers/:id/bans/effective`) and writes one `alert_events` row per enabled `custom` alert rule with `eventKind = remotelist.stale_fetch`, once per stale episode; a server whose fetches cannot be assessed (`assessable: false`: no match data, or the newest match start older than 3 hours) is never alerted. Detection only; see [Remote lists](../../../operations/remote-lists.md#stale-fetch-warning-s6-mitigation).

## Code

```
apps/workers/src/scheduler/
  index.ts                    runWorker spec: the tick, the bridge
  scheduled-task-tick.ts      tasks + broadcast rotation/echo
  season-finalize-tick.ts     closes and freezes expired seasons
  stale-list-fetch-tick.ts    alerts when a server missed the ban-list fetch of a match start (S6)
  deps.ts, deps/              loaders, writes and tick deps per tick (shared.ts: depot check, RCON enqueue, audit)
```

The scheduler does not touch the map rotation: it is edited only as `LayerRotation.cfg` in the config editor ([ADR](../../../architecture/decisions.md#map-rotation-is-edited-only-as-a-config-file)). Rows of the removed `set_next_layer` / `change_layer` task types that are still in `scheduled_tasks` are never loaded.

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
