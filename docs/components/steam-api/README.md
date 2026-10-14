# `steam-api` — Steam Web API client with Redis caching

`@squad/steam-api` reads three Steam Web API resources for SteamID64s: persona/avatar summaries (`ISteamUser/GetPlayerSummaries`), ban status (`GetPlayerBans`) and Squad ownership/playtime (`IPlayerService/GetOwnedGames`). It is a plain function library in one file, [`src/index.ts`](../../../packages/steam-api/src/index.ts); every call goes through a Redis cache and a per-request timeout. API reference, cache keys and error contract: [api.md](api.md).

It does not read environment variables (the caller passes the key in `deps.apiKey`), create a Redis client (the caller passes `Pick<Redis, 'get' | 'set'>`), retry, rate-limit, touch Postgres or implement Steam OpenID login (that is `apps/api/src/lib/steam-openid.ts`). `ioredis` is imported as a type only; `@squad/shared-types` (`parseResponseJson`, `parseJson`, `lenientOptional`) validates every Steam response and cache entry.

## Consumers

| Consumer | Uses | Notes |
|---|---|---|
| [`apps/api/src/routes/auth-steam.ts`](../../../apps/api/src/routes/auth-steam.ts) | `fetchSteamProfile` | After a verified login with `timeoutMs: 3_000`. `persona`/`avatarUrl` replace the placeholder `Player <last 4>`; any throw (e.g. Redis) is caught and logged as non-fatal, so a slow Steam delays login by at most about 3 s |
| [`apps/api/src/routes/player-steam-refresh.ts`](../../../apps/api/src/routes/player-steam-refresh.ts) | profile, bans, owned games | `POST /api/v1/players/:playerId/steam-refresh`, three calls in parallel, 10 s timeout, 20 requests per minute per user |
| [`apps/workers/src/steam-refresh/tick.ts`](../../../apps/workers/src/steam-refresh/tick.ts) | all three, `STEAM_BATCH_SIZE` | Background sweep, see [`worker-steam-refresh`](../workers/steam-refresh/README.md) |

Manual refresh outcomes: 404 `player_not_found`, 409 `no_steam_id`, 503 `steam_api_key_missing`, 502 `steam_api_error` when any of the three results is `null` (the log shows which), otherwise the snapshot is written to `players` and returned.

Sweep (`runSteamRefreshTick`): selects up to 100 players never checked or checked more than 7 days ago; fetches profiles and bans for all in parallel (if either returns `null` the tick fails); fetches owned games per candidate with concurrency 4 (a rejection becomes `null`); a candidate missing any of the three results only gets `steam_checked_at` touched and is retried after the staleness window. Interval: `STEAM_REFRESH_INTERVAL_MS` (default 3 600 000). The cache is shared with the API, so a manual refresh inside a TTL is served from Redis to the next sweep.

## Configuration

The package reads no environment variables. Callers read:

| Variable | Read by | Notes |
|---|---|---|
| `STEAM_API_KEY` | `apps/api/src/config.ts`, `apps/workers/src/steam-refresh/index.ts` | Passed as `deps.apiKey` (`?? ''`). Unset or empty disables every call (fetchers return `null` without Redis or network). API route answers 503 `steam_api_key_missing`; worker reports heartbeat status `disabled` (diag event `steam_refresh.disabled`) |
| `STEAM_REFRESH_INTERVAL_MS` | worker | Sweep interval (default 3 600 000) |

See [environment-variables.md](../../operations/environment-variables.md). Constants (batch size 100, timeout, cache prefixes and TTLs) are fixed in source. The `development` export condition lets vitest and `tsx` import the source without a build; `test` and `test:unit` depend on `^build` in [`turbo.json`](../../../packages/steam-api/turbo.json).

## Testing

Unit tests only (`packages/steam-api/test/*.test.ts`): an in-memory Redis stub and an injected `fetch`; no Postgres, Redis or network. Consumer behavior is covered by `apps/api/test/integration/steam-refresh.test.ts` (needs the API harness, see [local-test-setup.md](../../development/local-test-setup.md)) and `apps/workers/test/steam-refresh/tick.test.ts`. Real calls to `api.steampowered.com` are not tested.

```bash
pnpm --filter @squad/steam-api exec vitest run
```

See [testing.md](../../development/testing.md).

## Troubleshooting

- Every call returns `null` at once: `STEAM_API_KEY` is empty. Login falls back to `Player <last 4 digits>` with no avatar. Set the key in `.env` and recreate the api and `worker-steam-refresh` containers.
- 502 `steam_api_error`: at least one fetcher returned `null` (non-2xx, network error, 10 s timeout, non-JSON or wrongly shaped body, or for the profile an id Steam omitted). Check `docker compose logs api --since 10m | grep 'steam refresh aborted'` and test the key: `curl -s -o /dev/null -w '%{http_code}\n' "https://api.steampowered.com/ISteamUser/GetPlayerBans/v1/?key=$STEAM_API_KEY&steamids=76561197960287930"`.
- `fetchSteamProfile` cannot tell "Steam does not know the id" from "the request failed"; both are `null`, and an omitted id is not cached.
- Stale data: results are cached 1 h / 6 h / 24 h. Force a refetch with `redis-cli DEL steam-profile:<id> steam-bans:<id> steam-owned-games:<id>` or `bypassCache: true`.
- `ownsSquad: null`: the player's game list is private. It is a successful result cached for only 1 h, and the worker treats it as valid.
- A call rejects instead of returning `null`: only Redis errors do that (see the error contract in [api.md](api.md#error-contract)).
- Some players never refresh: see [`worker-steam-refresh` troubleshooting](../workers/steam-refresh/troubleshooting.md).
