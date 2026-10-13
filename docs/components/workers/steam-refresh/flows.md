# Flows

## Refresh sweep

1. Cutoff is seven days before now.
2. PostgreSQL returns up to 100 players by `steam_checked_at ASC NULLS FIRST`. Steps 2 to 6 repeat while the previous batch was full and at most half failed, up to 10 batches and 5 minutes. Every candidate gets a new `steam_checked_at`, so the same cutoff selects different players next time. One diag event carries the totals.
3. `@squad/steam-api` serves cached fields and batches cold profile and ban requests.
4. Ownership requests run four at a time (Steam takes one account per request).
5. A complete snapshot updates the player and advances `steam_checked_at`. A player with missing profile or ban data, or whose save the database rejects, counts as `failed`: only `steam_checked_at` advances, so it is retried after seven days. A failed ownership lookup (rate limit, outage) also counts as `failed` but sets `steam_checked_at` to one hour from being due, so it is retried on a later sweep. One failing player never aborts the others.
6. If the shared profile or ban request fails with nothing recovered, the tick throws before any write or ownership request for that batch and emits `steam_refresh.run_failed`; that batch's players stay untouched and are selected again next tick. Earlier batches stay saved.

## Scheduling

One pass at startup, then every `STEAM_REFRESH_INTERVAL_MS`; overlapping passes allowed (`overlap: 'allow'`). A failed startup pass is logged and does not stop the worker.

## Disabled mode

An empty `STEAM_API_KEY` skips the database scan and all outbound requests; the worker still publishes heartbeat status `disabled` and a `steam_refresh.disabled` event.
