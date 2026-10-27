# `steam-api` — API reference

```ts
import {
  fetchSteamProfile, fetchSteamProfiles, fetchSteamBans, fetchSteamOwnedGames,
  STEAM_BATCH_SIZE, STEAM_REQUEST_TIMEOUT_MS, SQUAD_APP_ID,
  type SteamApiDeps, type SteamProfile, type SteamBanInfo, type SteamOwnedGames,
} from '@squad/steam-api';
```

## Types

- `SteamApiDeps`: `apiKey` (empty makes every fetcher return `null` with no Redis or network call), `redis` (`get` and `set(key, value, 'EX', seconds)`), optional `fetch` (injectable), `timeoutMs` (default `STEAM_REQUEST_TIMEOUT_MS`), `bypassCache` (skip the Redis read, still write the fresh result; no caller uses it yet), `requireComplete` (profiles and bans return `null` when any request failed, instead of a partial map; the steam-refresh worker sets it).
- `SteamProfile`: `persona` (`personaname`, default `''`), `avatarUrl` (`avatarfull`, `''`), `visibility` (`communityvisibilitystate`, `null` if not finite), `createdAt` (`timecreated` Unix seconds, `null` if not finite).
- `SteamBanInfo`: `steamId64`, `communityBanned`/`vacBanned` (true only when exactly `true`), `vacBanCount`, `gameBanCount` (default 0), `daysSinceLastBan` (`null`), `economyBan` (`null` if not a string). An entry without `SteamId` is skipped.
- `SteamOwnedGames`: `ownsSquad` (`true`/`false` when Steam returned a `games` array, `null` for a private list) and `playtimeMinutes` (`playtime_forever` of the Squad entry, else `null`).

## Constants

`STEAM_BATCH_SIZE` 100 (also `STEAM_BANS_BATCH_SIZE`), `STEAM_REQUEST_TIMEOUT_MS` 10 000, `SQUAD_APP_ID` 393380 (the game; `@squad/shared-config` exports a different `SQUAD_APP_ID`, 403240, for the dedicated-server depot, so never swap them).

## Functions

- `fetchSteamProfiles(steamIds: readonly bigint[], deps): Promise<Map<string, SteamProfile> | null>`: map keyed by decimal SteamID64. Ids are deduplicated, cache hits come from Redis, cold ids are requested in sequential batches of 100. An id Steam does not return is absent and not cached.
- `fetchSteamProfile(steamId64, deps)`: `fetchSteamProfiles([id])` for one entry; `null` for both failure and unknown account.
- `fetchSteamBans(steamIds, deps)`: same shape as `fetchSteamProfiles`.
- `fetchSteamOwnedGames(steamId64, deps): Promise<SteamOwnedGames | null>`: one id per call.

A partial result is indistinguishable from a complete one in the return value, so callers needing every id compare `result.size` (without `requireComplete`; the worker sets it, so a failed request rejects its batch and a missing id means Steam has no such account). 250 cold ids cost 3 sequential requests; a failing batch does not discard earlier batches or cached entries.

## Error contract

| Condition | Profiles / bans | Owned games |
|---|---|---|
| `apiKey` empty | `null`, no Redis/network call | same |
| Non-2xx, network error, timeout, non-JSON or wrongly shaped body (JSON `null`, `players`/`games` not a list) | that batch is skipped and flagged failed, nothing cached | `null` |
| Some batches fail, others or the cache yield entries | partial map returned; `null` with `requireComplete` | n/a |
| Failures and nothing recovered | `null` | n/a |
| Everything served from cache | map returned, no request | cached value, no request |
| `redis.get` rejects | propagates | propagates |
| `redis.set` rejects | the batch counts as failed; collected entries are still returned (`null` only if empty) | propagates |

Treat `null` as "do not trust, try later" and wrap calls in `try/catch` if Redis can be down (`auth-steam.ts` does).

## Request details

`GET https://api.steampowered.com` with the key as the `key` query parameter. Every request carries `AbortSignal.timeout(deps.timeoutMs ?? 10_000)`, which also cuts a stalled body read. No retries; a call issues at most one request at a time.

| Fetcher | Path | Extra query parameters |
|---|---|---|
| profiles | `/ISteamUser/GetPlayerSummaries/v0002/` | `steamids` (comma-joined, up to 100) |
| bans | `/ISteamUser/GetPlayerBans/v1/` | `steamids` (up to 100) |
| owned games | `/IPlayerService/GetOwnedGames/v1/` | `steamid`, `include_appinfo=false`, `include_played_free_games=true`, `appids_filter[0]=393380` |

## Redis cache

Three JSON string keys per SteamID64, written with `SET key value EX ttl`; nothing else is stored, and the API key never goes to Redis.

| Key | Value | TTL |
|---|---|---|
| `steam-profile:<steamId64>` | `SteamProfile` | 3 600 s |
| `steam-bans:<steamId64>` | `SteamBanInfo` | 21 600 s |
| `steam-owned-games:<steamId64>` | `SteamOwnedGames` | 86 400 s (`OWNED_GAMES_CACHE_TTL_SECONDS`); 3 600 s when `ownsSquad` is `null` (`OWNED_GAMES_UNKNOWN_CACHE_TTL_SECONDS`) |

- Only successful results are cached; a failed batch, non-2xx, timeout or omitted id leaves no key.
- Entries are validated on read and a bad one is treated as cold (refetched and overwritten): profiles must be a JSON object (missing fields are defaulted); bans and owned games must match the full shape (`isSteamBanInfo`, `isSteamOwnedGames`).
- Reads for a whole id list are issued together with `Promise.all` so ioredis pipelines them.
- The cache is shared by the API process and `worker-steam-refresh`.
