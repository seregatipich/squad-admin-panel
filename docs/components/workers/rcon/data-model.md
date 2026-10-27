# worker-rcon — Data model

Schemas: `packages/db/src/schema/`. Only the non-obvious write behaviour is described here.

## Postgres tables written

### `players` and `player_name_history`

Upserted on every `ListPlayers` poll by `persist.ts:upsertPlayers`. The whole roster is read with one query (`eos_id` or `steam_id64`, the eos match wins).

- A known player whose name is unchanged and whose identity needs no repair is not written until `last_seen_at` is older than `PLAYER_LAST_SEEN_REFRESH_MS` (5 min), so "last seen" of an online player can lag by up to 5 minutes; a player who leaves is stamped by log-ingest's disconnect handler.
- Changed names and stale `last_seen_at` are written together in one transaction: one `UPDATE players ... FROM (VALUES ...)` and one multi-row `player_name_history` upsert, a fixed handful of statements whatever the roster size.
- New players and players whose identity needs repair (missing `eos_id`/`steam_id64` link, split identity) are written one by one, each in its own transaction; a failure is logged (`player upsert failed`) and the poll continues; a failed batch falls back to this path. A new row is inserted with `ON CONFLICT DO NOTHING`; if log-ingest created it first the worker re-reads and updates it.
- `eos_id` / `steam_id64` are back-filled when the matched row has none (audit `player.steam_linked`), unless another row already holds that steam id. Setting a missing `eos_id` on a player with a role that has a Squad permission or a live clan priority also inserts an `admins_cfg_sync_outbox` row per container server (reason `player.eos_linked`) in the same transaction, so the player enters `Admins.cfg`; if that insert fails the transaction rolls back and the next poll retries both. `steam_eos_conflict` is set when the eos row and the steam row are different `players` rows; audit `player.eos_steam_conflict` is written once, when the flag is raised.
- `canonical_name_normalized` / `name_normalized` use `normalizePlayerName` (`@squad/shared-config`): lowercase, strip leading clan tags and non-letter chars.
- `player_name_history` is unique on `(player_id, name_normalized)`; `observation_count` increments when a name comes into use again, not on every poll.
- `upsertPlayers` returns the resolved `players.id` per `eos_id`; the kit-time and session steps of the same poll reuse it.

### `server_queue_daily`

One row per server and UTC day, written by `persist.ts:recordQueueSample` from the full poll (not the light roster refresh): `sample_count + 1`, `queue_sum + n`, `queue_peak = greatest(queue_peak, n)` in one atomic upsert, where `n` is `ShowServerInfo` `PublicQueue_I`. A reply without the field, or with a negative or non-integer value, writes nothing. A failure is logged (`queue sample failed (db); rcon connection unaffected`) and is not counted as a poll failure. `recomputeServerDailyStats` turns the tally into `server_daily_stats.avg_queue` (`round(queue_sum / sample_count)`, an unweighted mean of the polls); see [external-read-api.md](../../api/external-read-api.md).

### `player_sessions`

Reconciled on every full poll by `persist.ts:reconcilePlayerSessions`. The roster snapshot, not the log stream, is the source of truth for presence, so a missed disconnect line self-heals at the next poll.

- `connected_at`: the roster's `first_seen_at` when known, clamped to at most two poll intervals before the poll (an RCON reconnect cannot credit offline time); otherwise the poll instant.
- `disconnected_at`: the first poll where the player is absent (for the first poll after an RCON outage, the last successful poll before it), or the last successful poll when the outage outlasts `sessionOutageCapMs` or the target is removed (`closeServerSessions`). `closed_reason` is `disconnect` on every path; `duration_seconds` is floored at 0. A dropped socket, a worker restart or a deploy closes nothing by itself: the players did not leave the game.
- `mode`: `seed` while the seeding state machine reports `seeding`, else `online`; seeding boundary transitions re-split open sessions (`splitOpenSessionsAtSeedingTransition`).

Presence is poll-granular: a session shorter than one poll interval (30 s) can be missed, and `connected_at` is only as precise as the roster refresh (2 s by default, `RCON_ROSTER_INTERVAL_MS`). The last reconciled roster instant is kept in Redis as `rcon:presence:observed:{id}` (ISO time, 24 h TTL, written every full poll), so a restarted worker knows how long RCON was unobserved: at most the cap, it resumes the open sessions and closes only the players missing from its first roster, at the marker instant; older than the cap, it closes every open session at the marker instant. Without a marker (Redis lost) the hard-crash behaviour applies: the first reconcile closes everyone absent at its own poll instant, overcounting by roughly the downtime. `worker-presence-daily` recomputes `player_daily_presence` and `players.total_time_played_seconds` from these rows hourly.

### `events` (squad history)

`squad.created`, `squad.leader_changed`, `squad.disbanded` are inserted by `SquadHistory.emitSquadEvent` (`onConflictDoNothing` on `(event_id, occurred_at)`), with `actor_kind = 'player'` and `actor_id` = EOS id of the creator (`created`, `disbanded`) or of the leader who gave up command. Payload schemas: `packages/shared-types/src/events.ts`. Retention follows the `events` partitions (24 months).

## Postgres tables read

`servers` joined with `server_credentials` (`rcon_host`, `rcon_port`, `rcon_password_encrypted`, an AES-256-GCM blob) and `server_settings` (join only), every 15 s; only `status IN ('starting', 'running')` rows become targets. The blob is a UTF-8 JSON `{ "v": 1, "kv": 1, "iv", "tag", "ct" }` (base64), decrypted with `APP_ENCRYPTION_KEY` (32-byte base64).

## Redis keys

| Key | TTL | Description |
|---|---|---|
| `rcon:status:{serverId}` | 300 s | Connection state (`connected`, `connecting`, `disconnected`, `paused`) and poll results |
| `rcon:pause:{serverId}` | the pause itself (at most 240 min) | Operator pause written by the API; read-only for the worker ([api.md](api.md)) |
| `rcon:roster:{serverId}`, `rcon:squads:{serverId}` | 90 s | Latest roster / `ListSquads` snapshot |
| `rcon:squad-crowns:{serverId}` | 6 h, refreshed on write | Hash: creator EOS id to `SquadCrown` JSON for the current match; deleted on match reset |
| `a2s:status:{serverId}` | 90 s | A2S probe result |
| `rcon:command-result:{requestId}` | 120 s | Result of a queued P0 command |
| `worker:heartbeat:rcon` | 30 s | Liveness |
| `events:server:{serverId}` | stream, MAXLEN ~10000 | Published events |
| `rcon:chat:{serverId}` | stream, MAXLEN ~2000 | Chat lines for log-ingest |
| `rcon:commands:{serverId}` | stream, MAXLEN ~500 (API producer) | P0 operator commands, consumer group `worker-rcon:commands:v1` |

Entry shapes: [api.md](api.md).
