# worker-rcon — Data model

## Postgres tables written

### `players`

Upserted on every `ListPlayers` poll via `persist.ts:upsertPlayers`. The whole roster is read with one query (`eos_id` or `steam_id64`, the eos match wins). A known player whose name is unchanged and whose identity needs no repair is **not written** until its `last_seen_at` is older than `PLAYER_LAST_SEEN_REFRESH_MS` (5 minutes); a changed name or a stale `last_seen_at` is written for all such players together, in one transaction: one `UPDATE players ... FROM (VALUES ...)` and one multi-row `player_name_history` upsert, a fixed handful of statements whatever the roster size (an unchanged 80-player roster used to cost 400 statements per poll, 80 transactions of five). A "last seen" or last-seen ordering of a player who is online right now can therefore lag by up to five minutes; a player who leaves is stamped by log-ingest's disconnect handler. New players and players whose identity needs repair (a missing `eos_id`/`steam_id64` link, a split identity) are written one by one, each in its own transaction; a player whose transaction fails is logged (`player upsert failed`) and the rest of the poll continues, and a failed batch falls back to the same per-player path. A new row is inserted with `ON CONFLICT DO NOTHING` and, if log-ingest created it first, the worker re-reads and updates that row. `upsertPlayers` returns the resolved `players.id` per `eos_id`, which the kit-time and session steps of the same poll reuse instead of looking the roster up again.

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | UUIDv7 for rows created here |
| `eos_id` | `text` | Back-filled when the matched row has none |
| `steam_id64` | `bigint` | Back-filled when the matched row has none (audit `player.steam_linked`, written after the UPDATE) — unless another row already holds that steam id |
| `steam_eos_conflict` | `boolean` | Set when the eos row and the steam row are different `players` rows (split identity, #967); audit `player.eos_steam_conflict` is written once, when the flag is raised |
| `canonical_name` | `text` | Latest name seen |
| `canonical_name_normalized` | `text` | `normalizePlayerName` (`@squad/shared-config`): lowercase + strip leading clan tags and non-letter chars |
| `last_seen_at` | `timestamptz` | Updated when the name changes or the value is older than 5 minutes |
| `updated_at` | `timestamptz` | Updated together with `last_seen_at` |

### `player_name_history`

Upserted alongside `players`. Unique on `(player_id, name_normalized)`, so a name change inserts a new row while the same normalized name keeps updating the existing one.

| Column | Type | Notes |
|---|---|---|
| `player_id` | `uuid` FK → `players.id` | |
| `name` | `text` | Raw name (UTF-8 preserved) |
| `name_normalized` | `text` | `normalizePlayerName`: lowercase + strip leading clan tags and non-letter chars |
| `last_seen_at` | `timestamptz` | Updated when the name changes, and refreshed at most every 5 minutes while it stays |
| `observation_count` | `int` | Incremented when the name comes into use again (a change, or a return to an earlier name), not on every poll |

### `player_sessions`

Reconciled on every full `ListPlayers` poll via `persist.ts:reconcilePlayerSessions` (PRES-1). The roster snapshot — not the log stream — is the source of truth for presence: every poll is a complete roster, so a dropped log tail or a missed disconnect line self-heals at the next poll instead of leaking an open session.

| Column | Type | Notes |
|---|---|---|
| `player_id` | `uuid` FK → `players.id` | Resolved from the roster entry's `eos_id`, falling back to `steam_id64` |
| `server_id` | `uuid` FK → `servers.id` | The polled server |
| `connected_at` | `timestamptz` | The roster's `first_seen_at` when known, clamped to at most two poll intervals before the poll so an RCON reconnect cannot credit offline time; otherwise the poll instant |
| `disconnected_at` | `timestamptz` | Set at the first poll where the player is absent from the roster, or at the last successful poll when the RCON connection drops (`persist.ts:closeServerSessions`) |
| `duration_seconds` | `int` | `disconnected_at - connected_at`, floored at 0 |
| `closed_reason` | `text` | `disconnect` on both paths |
| `mode` | `text` | `seed` while the seeding state machine reports `seeding`, else `online`. SEED-1 boundary transitions re-split open sessions (`splitOpenSessionsAtSeedingTransition`) |

Presence is therefore poll-granular: a session shorter than one poll interval (30 s by default) can be missed entirely, and `connected_at` is only as precise as the 5 s roster refresh that recorded `first_seen_at`. A hard worker crash leaves sessions open until the next start, whose first reconcile closes everyone absent at that poll — overcounting by roughly the downtime.

Downstream, `worker-presence-daily` recomputes `player_daily_presence` and `players.total_time_played_seconds` from these rows on its hourly tick.

### `events` (squad history)

`squad.created`, `squad.leader_changed` and `squad.disbanded` rows are inserted directly by `SquadHistory.emitSquadEvent`, the same way as the seeding transitions (`onConflictDoNothing` on `(event_id, occurred_at)`). `actor_kind = 'player'`, `actor_id` = the EOS id of the squad's creator (`created`, `disbanded`) or of the leader who gave up command (`leader_changed`), so `events_actor_occurred_idx` serves per-player lookups. Payload schemas: `packages/shared-types/src/events.ts` (`squadCreatedPayload`, `squadLeaderChangedPayload`, `squadDisbandedPayload`). Retention follows the `events` partitions (24 months).

## Postgres tables read

### `servers`

Queried every 15 s: `SELECT id, status FROM servers`.
Only rows with `status IN ('starting', 'running')` are kept as targets.

### `server_credentials`

Joined with `servers`: provides `rcon_host`, `rcon_port`, `rcon_password_encrypted` (AES-256-GCM blob).

### `server_settings`

Joined with `servers` to satisfy the inner join; no columns currently consumed but the join ensures the settings row exists before targeting.

## Redis keys

| Key | TTL | Description |
|---|---|---|
| `rcon:status:{serverId}` | 300 s | RCON connection state + poll results |
| `rcon:squads:{serverId}` | 90 s | Latest `ListSquads` snapshot grouped with team context |
| `rcon:squad-crowns:{serverId}` | 6 h, refreshed on write | Hash: creator EOS id → `SquadCrown` JSON for the current match; deleted on match reset |
| `rcon:command-result:{requestId}` | 120 s | Result of a queued P0 operator command |
| `worker:heartbeat:rcon` | 30 s | Liveness heartbeat |
| `events:server:{serverId}` | stream (MAXLEN ~10000) | Published events |
| `rcon:commands:{serverId}` | stream (MAXLEN ~500 by API producer) | P0 operator commands consumed by worker-rcon |

## Redis stream entries read

### `rcon:commands:{serverId}`

Worker-rcon owns consumer group `worker-rcon:commands:v1`.

| Field | Type | Notes |
|---|---|---|
| `request` | JSON | `request_id`, `command`, optional `args`, optional `actor_player_id`, optional `enqueued_at` |
| `deadline_at` | ISO-8601, optional | Set by the API producer to the end of its result wait (`RCON_COMMAND_DEADLINE_FIELD`). Past it the worker does not execute the command, stores an `ok:false` result with `error: "expired"` and `XACK`s (#36). Kept outside `request` so an older worker's strict schema still parses the request. |

Allowed `command` values: `AdminBroadcast`, `AdminEndMatch`, `AdminReloadServerConfig`.

## Credential blob schema

`server_credentials.rcon_password_encrypted` is a `bytea` column storing a UTF-8-encoded JSON blob:

```json
{
  "v": 1,
  "kv": 1,
  "iv": "<base64 12 bytes>",
  "tag": "<base64 16 bytes>",
  "ct": "<base64 N bytes>"
}
```

Decrypted with AES-256-GCM using `APP_ENCRYPTION_KEY` (32-byte base64).
