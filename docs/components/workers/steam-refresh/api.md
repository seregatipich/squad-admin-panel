# API

No HTTP API and no port. The related route `POST /api/v1/players/:playerId/steam-refresh` (API service) refreshes one player on demand: permission `player:view`, audited as `player.steam_refresh`, 20 requests per minute per user, same `@squad/steam-api` functions and caches.

## Code

[`src/tick.ts`](../../../../apps/workers/src/steam-refresh/tick.ts): `runSteamRefreshTick(deps)` (one sweep of up to ten batches; returns `{ disabled, selected, updated, failed }`), `createSteamRefreshDeps(db, redis, apiKey)` (`redis` needs only `get` and `set`), `STEAM_REFRESH_STALE_MS` (7 days), `STEAM_REFRESH_BATCH_SIZE` (100). `@squad/steam-api` provides `fetchSteamProfiles`, `fetchSteamBans`, `fetchSteamOwnedGames`, `STEAM_BATCH_SIZE`, `SQUAD_APP_ID` (393380), `STEAM_REQUEST_TIMEOUT_MS`.

## Outbound HTTP

`GET` calls to `api.steampowered.com` with the operator key in the `key` query parameter and a 10 s deadline (body included).

| Endpoint | Used for | Batching |
|---|---|---|
| `/ISteamUser/GetPlayerSummaries/v0002/` | Persona name, avatar, visibility, account creation time | Up to 100 `steamids`, cold ids only |
| `/ISteamUser/GetPlayerBans/v1/` | VAC and game ban counts, days since last ban | Up to 100 `steamids`, cold ids only |
| `/IPlayerService/GetOwnedGames/v1/` | Squad ownership and playtime (`appids_filter[0]=393380`, `include_played_free_games=true`, `include_appinfo=false`) | One account per request, at most four in flight |

## Redis

| Key | TTL | Content |
|---|---|---|
| `worker:heartbeat:steam-refresh` | 30 s, refreshed every 5 s | `status` is `running` with an API key, `disabled` without |
| `steam-profile:<steamId64>` | 1 hour | JSON `SteamProfile` |
| `steam-bans:<steamId64>` | 6 hours | JSON `SteamBanInfo` |
| `steam-owned-games:<steamId64>` | 24 hours (1 hour for `ownsSquad: null`) | JSON `SteamOwnedGames`; a private library is cached as `ownsSquad: null` |
| `diag:queue` | n/a | Diagnostic events |

A cached value that fails shape validation is treated as cold. No other streams or channels.

## Diagnostic events

Component `worker-steam-refresh`.

| Kind | Severity | Emitted when | Payload |
|---|---|---|---|
| `steam_refresh.started` | `info` | Startup | `{ intervalMs, configured }` |
| `steam_refresh.stopped` | `info` | SIGINT or SIGTERM | `{ sig }` |
| `steam_refresh.disabled` | `info` | Every tick with an empty `STEAM_API_KEY` | `{ disabled: true, selected: 0, updated: 0, failed: 0 }` |
| `steam_refresh.run_ok` | `info` | No stale players, or every selected player updated (one per tick) | `{ disabled, selected, updated, failed }` |
| `steam_refresh.run_partial` | `warn` | At least one selected player failed | same |
| `steam_refresh.run_failed` | `error` | The shared profile or ban request recovered nothing; rethrown to the runner | `{ selected, error }` |

A save that throws for one player counts as `failed` without aborting the sweep. A failure of the candidate query itself emits no event, only a runner log.
