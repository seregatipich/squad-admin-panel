# Flows

## Refresh sweep

1. The worker computes a cutoff seven days before the current time.
2. PostgreSQL returns up to 100 Steam players ordered by
   `steam_checked_at ASC NULLS FIRST`. Steps 2 to 6 repeat for the next batch while the
   previous one was full and at most half of it failed, up to
   `STEAM_REFRESH_MAX_BATCHES_PER_TICK` (10) batches and `STEAM_REFRESH_TICK_BUDGET_MS`
   (5 min). Every candidate of a batch gets a new `steam_checked_at` (see step 5), so the
   same cutoff selects different players next time. The tick emits one diag event with
   the totals.
3. `@squad/steam-api` serves cached fields where possible and batches cold
   profile and ban requests.
4. Ownership requests run with concurrency four because Steam accepts one
   account per request.
5. A complete snapshot updates the player and advances `steam_checked_at`.
   A player with missing profile or ban data, or whose save the database
   rejects, counts as `failed`: only `steam_checked_at` is advanced (no profile
   data changes), so the player is retried once it is again seven days old. A
   failed ownership lookup (rate limit, outage) counts as `failed` too but backs
   `steam_checked_at` off to one hour from being due, so the player is retried
   on a later sweep instead of after a week. One failing player never aborts the
   sweep for the others.
6. If the shared profile or ban request fails with nothing recovered, the tick
   throws before any write or ownership request for that batch, emits
   `steam_refresh.run_failed` and leaves that batch's players untouched, so the next
   tick selects them again. Batches that finished earlier in the tick stay saved.

## Scheduling

One pass runs at startup and then every `STEAM_REFRESH_INTERVAL_MS`. Overlapping
passes are allowed (`overlap: 'allow'`). A failure of the startup pass is logged
and does not stop the worker.

## Disabled mode

An empty `STEAM_API_KEY` skips the database scan and all outbound requests. The
worker still publishes heartbeat status `disabled` and a
`steam_refresh.disabled` diagnostic event.
