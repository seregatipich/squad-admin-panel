# Reading player data from an external tool

How a tool outside the panel (RNSquadJS plugins, the community site that computes its own economy) reads player data over the REST API with a per-user API token. The panel exposes the raw figures (time on the servers per session mode, matches, combat aggregates); what a consumer derives from them, such as points or rewards, is its own logic. Every path and permission below is taken from the route source and matches the generated [route reference](route-reference.md).

## Authentication

1. A user whose role holds `api_token:create` mints a token in the panel (the tokens page, `/settings/tokens`, or `POST /api/v1/me/tokens` with a cookie session). `scopes` is a subset of the owner's own permissions; for the endpoints below `player:view` and `events:view` are enough, plus `combat:view` for raw combat data (see [Combat data](#combat-data-combatview)). The plaintext `sqp_<uuid>_<secret>` is shown once.
2. Every request sends `Authorization: Bearer sqp_...` and no cookie (a `__Host-sid` cookie wins over the header).
3. The token acts with `owner permissions ∩ scopes`, recomputed per request: demoting the owner shrinks it within 30 s, and an owner without `panel_access` makes it answer 401. Revocation (`DELETE /api/v1/me/tokens/:id`) applies on the next request.
4. A role flag reaches a token only through its permission key: `combatView` needs the `combat:view` scope (and the owner's role must still have `combat_view`). Without it, routes gated on the flag answer 403 `{ error: 'forbidden', required: ['combat_view'] }`. Flags without a key (`canManageMedia`, `canManageClans`, ...) are never delegated.

Errors: 401 `unauthenticated` (unknown, revoked or malformed token), 403 `{ error: 'forbidden', required: [...] }` (scope missing), 429 `{ error: 'rate_limited', retry_after_s }` above 1200 requests per minute per IP and player. Times are ISO-8601 UTC, days are `YYYY-MM-DD` UTC, durations are whole seconds. Token storage and scope rules: [api-tokens](../api-tokens/README.md).

## Endpoints

Ids are panel UUIDs (`players.id`, `servers.id`), not SteamIDs: resolve a player first with `GET /api/v1/players/search` or the `q` filter of `GET /api/v1/players`.

### Players (`routes/players.ts`, `player:view`)

| Path | Query | Returns |
|---|---|---|
| `GET /api/v1/players` | `q`, `sort` (`nickname`, `last_seen` default, `created`, `total_time`), `dir`, `filter=new`, `limit` (default 200, max 500), `offset` | `{ items: [{ id, steam_id64, canonical_name, eos_id, first_seen_at, last_seen_at, total_time_played_seconds }], total }` |
| `GET /api/v1/players/search` | `q` (3..64 chars; current or past name, exact SteamID64 or EOS id) | Up to 25 `{ id, steam_id64, canonical_name, eos_id, last_seen_at, clan_id, clan_name }` |
| `GET /api/v1/players/:playerId` | — | `{ player, clan, names, ips, locations, ips_visible, geo_configured }`: Steam snapshot fields, name history; `ips` only with `player:view_ips` |

### Presence and seeding (`routes/player-presence.ts`, `routes/player-seed-contribution.ts`, `player:view`)

Presence is time in each `player_sessions.mode` (`online`, `boost`, `queue`, `seed`), rolled up per player, server and UTC day by `worker-presence-daily` into `player_daily_presence`. **`queue_seconds` is always `0`:** queued players are not in `ListPlayers`, so no code opens a `queue` session and per-player queue time cannot be observed over RCON (#273). The server-level queue is measured instead: the full RCON poll tallies `ShowServerInfo` `PublicQueue_I` into `server_queue_daily`, and `server_daily_stats.avg_queue` (the statistics chart "Средняя очередь за день") is the day's mean of those samples. Days before the `server_queue_daily` migration was deployed have no samples and stay `0`.

| Path | Query | Returns |
|---|---|---|
| `GET /api/v1/players/:playerId/presence` | `end` (day, default today) | The 7 days ending at `end`: `totals` and `by_server[]` with `online_seconds`, `boost_seconds`, `queue_seconds`, `seed_seconds` (plus `session_count` per server), `sessions[]` (`id, server_id, server_name, server_slug, mode, connected_at, disconnected_at`, at most 2000), `week { from, to }` |
| `GET /api/v1/players/:playerId/presence/daily` | `range` (`30` default, `90`, `365`), `end` | `{ range, from, to, total_time_played_seconds, live { online, since }, series: [{ day, online_seconds, boost_seconds, queue_seconds, seed_seconds }] }` |
| `GET /api/v1/players/:playerId/primetime` | — | Last 30 days: `{ window, timezone, offset_minutes, total_seconds, histogram, rolling_average, primetime }`; `timezone` is `null` and the histogram is UTC without `player:view_ips` |
| `GET /api/v1/players/online-status` | — | `{ online_player_ids: [...] }`: players with an open session (at most 1000) |
| `GET /api/v1/players/:playerId/seed-contribution` | `days` (1..90, default 30) | `{ window { from, to, days }, total_seed_seconds, by_server: [{ server_id, server_name, server_slug, seed_seconds }], series: [{ day, seed_seconds }] }` |

There is no separate sessions endpoint: individual sessions come from `presence` (one week per call, step `end` back for older weeks).

### Matches (`routes/player-matches.ts` with `player:view`; `routes/matches.ts` with `events:view`)

| Path | Query | Returns |
|---|---|---|
| `GET /api/v1/players/:playerId/match-summary` | — | `recent` (last 10: `match_id, server_*, layer, map, game_mode, winner, is_seed, started_at, ended_at, duration_seconds, team, play_seconds, outcome`) and `winrate { wins, losses, draws, decided, considered, window: 30 }` |
| `GET /api/v1/matches` | `serverIds` (repeatable), `layer`, `dateFrom`, `dateTo`, `hideSeeding` (default `true`), `winner`, `playerId`, `sort` (`started_at` default, `duration_seconds`, `layer`), `order`, `limit` (default 50, max 100), `cursor` | `{ items: [{ id, server_id, server_name, server_slug, layer, map, game_mode, team1_faction, team2_faction, team1_tickets, team2_tickets, winner, is_seed, started_at, ended_at, duration_seconds, end_reason }], next_cursor, limit }`; pass `next_cursor` back as `cursor` |
| `GET /api/v1/matches/count` | the same filters | `{ total }`: the number of filtered matches |
| `GET /api/v1/matches/export` | the same filters, `format=csv` | CSV of the filtered matches |
| `GET /api/v1/matches/:id` | — | The match plus `roster[]` (`player_id, nickname, team, squad_name, play_seconds, left_at, left_early, kills, deaths, teamkills, wounds, revives`), `teams`, `previous_match`, `next_match`; `combat_events` (the kill/wound/revive timeline) is `null` unless the token holds `combat:view` |

### Leaderboards (`routes/leaderboards.ts`, `player:view`)

`GET /api/v1/leaderboards` reads the materialised `player_stat_periods` rows. Query: `metric` (required: `online`, `seeding`, `kills`, `deaths`, `teamkills`, `revives`, `kd`, `matches`, `boost`), `period` (`day`, `week`, `month`, `season`, `alltime` default), `period_start` (day; defaults to the current period, and selects a past season by its start day), `server_id` (`all` default or a UUID), `order`, `search`, `limit` (default 100, max 200) / `offset`, or `page` / `per_page`. Each row: `rank, player_id, current_name, eos_id, metric_value` and `secondary { online_seconds, seeding_seconds, kills, deaths, revives, teamkills, kd, matches_played }`. `kills`, `deaths`, `teamkills`, `revives`, `kd` and `matches` count live rounds only: rounds flagged `is_seed` are left out, as in the player dossier, so both show the same K/D for a player. The `online`, `seeding` and `boost` times count every minute. A consumer computing its own economy reads the `online`, `seeding` and `boost` time. Responses are cached for 60 s.

### Dossier (`routes/player-dossier.ts`, `player:view`)

`GET /api/v1/players/:playerId/dossier` (another player's needs `combat:view` too; `combatGuard` in `lib/combat-guard.ts`) with `from`, `to`, `serverId` (`all` default), `weaponsLimit` (1..100, default 20) returns one payload: `skill` (kills, deaths, teamkills, revives, `kd`, wins/losses/draws, `winrate`, `matches`, `online_seconds`; seed matches excluded), `kd_trend` by month, `weapons` and `weapons_total`, `vehicles`, `vehicle_kills`, `kits` (`kit, seconds, last_played_at`). Cached for 60 s.

### Combat data (`combat:view`)

`GET /api/v1/combat-events`, `GET /api/v1/combat-events/export`, `GET /api/v1/moderation/teamkills`, `GET /api/v1/players/:playerId/teamkills` and `GET /api/v1/vehicle-catalog` (`routes/combat-events.ts`, `routes/teamkills.ts`, `routes/vehicle-catalog.ts`) are gated on the `combatView` role flag. A token carries it only when its scopes include `combat:view` and its owner's role has `combat_view`; clearing the flag on the role turns the token's combat reads into 403 within the 30 s permission cache (at once when cleared through the panel). Without the scope these routes answer 403 `{ error: 'forbidden', required: ['combat_view'] }`, `matches/:id` returns `combat_events: null`, and another player's `dossier` is refused. The `roster` kills/deaths/teamkills and the leaderboard combat metrics need only `player:view`/`events:view` (#256).

## Where the data comes from

- Presence and seeding come from RCON player lists (`worker-rcon` opens and closes `player_sessions`), so they exist for every server the panel polls over RCON.
- Matches, rosters, combat aggregates, the dossier and the combat leaderboard metrics come from parsing `SquadGame.log` (`worker-log-ingest`). A panel-run server is always parsed; an external server (`runtime='external'`) has this data only when it has an enabled log source (`server_log_sources`, read over SSH). Without one, its matches, kills and teamkills are empty while its presence is still recorded. See [log-ingest](../workers/log-ingest/README.md).
