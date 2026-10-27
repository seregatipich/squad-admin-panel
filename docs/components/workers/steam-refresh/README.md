# worker-steam-refresh

Gradually fills and renews the Steam snapshot stored on `players`. A tick repeats the batch below for up to ten batches (1,000 players, about 25,000 Steam calls a day at the hourly default) and five minutes. It stops earlier when nobody is stale, when more than half of a batch failed (outage or rate limit), or when a batch is not full.

1. Select at most 100 players with a SteamID whose `steam_checked_at` is NULL or at least seven days old, oldest first.
2. Fetch profiles and bans in requests of at most 100 accounts. A failed request rejects the whole batch (nothing is stamped, the tick reports `run_failed`), so only an account Steam really omits is stamped unresolvable for seven days.
3. Fetch Squad ownership and playtime per account, at most four in flight.
4. Save a player only when profile, ban and ownership responses are all present. For an incomplete player only `steam_checked_at` is advanced, so one unresolvable SteamID cannot hold the front of every batch.

Publishes `worker:heartbeat:steam-refresh` and `steam_refresh.*` diagnostic events. With no `STEAM_API_KEY` it stays healthy with heartbeat status `disabled` and sends no Steam requests.

The Steam requests and Redis caches live in `@squad/steam-api`, shared with the manual refresh route `POST /api/v1/players/:playerId/steam-refresh`. Cache lifetimes: 1 hour profiles, 6 hours bans, 24 hours ownership and playtime.

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
