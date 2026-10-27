# worker-discord — Flows

Three independent loops run in one process; any can be idle without affecting the others. The notify and role-sync loops block in `XREADGROUP` on their own Redis connection (`redis.duplicate()`); the heartbeat and status-channel loop share the main one. A loop that returns or throws before shutdown ends the process with exit code 1 so compose restarts it, rather than leaving a dead loop behind a live heartbeat. A loop that is alive but stuck is caught by the heartbeat gate (silent for about 10 minutes).

## Notify

Discover event streams (keyspace `SCAN`, every 30 s) and reclaim anything a dead consumer left pending (every 30 s and at boot), then `XREADGROUP`, map the envelope type to a Discord event type, render the stored (or default) template, POST to every enabled matching webhook, set the dedup key, `XACK`. Delivery is at-least-once: the dedup key is written only after every matching webhook received the embed, and the `XACK` only after that. An event type with no Discord mapping is acked without a dedup key.

**Consumer groups.** A group is created the first time a stream is seen, starting at `0`, so a new server's events published before discovery are still delivered. A failing group creation skips the stream until the next iteration; on `NOGROUP` (stream key deleted and recreated) the cache is cleared and the group is recreated, so one recreated stream never stalls delivery for other servers.

**Failed delivery.** A webhook that still fails after its in-call retries (connection refused before sending, a 5xx, a 429 asking to wait more than 60 s, or retries that would sleep more than 60 s in total) leaves the entry pending. A POST that timed out after 10 s or whose connection broke after the request was sent is unconfirmed: Discord may have accepted it and webhooks have no idempotency key, so it is not re-posted but recorded as delivered for that webhook and logged at `warn`. The reclaim sweep retries after `DISCORD_NOTIFY_RECLAIM_MIN_IDLE_MS`, and webhooks that already got the embed are skipped via the per-webhook mark `dedup:<group>:<event_id>:<webhook_id>`. After 10 failed attempts (counter `discord:notify:attempts:<group>:<event_id>`) the entry is acknowledged with an error log so one broken webhook cannot pin it forever.

## Role sync

**Reaction (within 60 s).** `PUT`/`DELETE /api/v1/players/:playerId/role` and `POST`/`DELETE /api/v1/roles/:id/members[/:playerId]` commit, then publish `{ player_id, reason }` to `discord:role-sync`. The bulk role-member routes (`import`, `bulk-delete`, `move`) publish one `{ player_id: null }` request (a full reconcile) instead of one per player. The loop resolves the bot credentials and re-derives that player's (or every linked player's) roles.

**Per-player derivation.** No `player_discord_links` row means no-op. The union of `discord_role_id`s of all enabled mappings is the managed set; the subset keyed by the player's `players.role_id` is the desired set. `GET /guilds/{guild}/members/{user}` gives the current roles (`404` = not in the guild, a no-op). Add `desired \ current`, remove `(managed ∩ current) \ desired`. A role outside the managed set is never touched.

**Reconcile (hourly or on demand).** A `player_id: null` request, from the tick or `POST /api/v1/integrations/discord/role-mappings/reconcile`, runs the derivation for every link row; the panel wins both ways (a hand-removed role is restored, a hand-granted managed role stripped). The link table is walked because batch member listing needs the privileged `GUILD_MEMBERS` intent. A sweep loads mappings and links joined with panel roles once (two queries), then calls Discord player by player, retrying a `429` on the member lookup after `Retry-After`. Several `player_id: null` requests in one batch run one sweep, and shutdown stops the sweep between players. Reconcile is also the durability backstop for the best-effort `XADD`: a lost request self-heals within one interval.

**Failure reporting.** Every outcome is written to `discord:role-sync:status`; a Discord `403` becomes `state: "error", reason: "missing_permissions"`, shown as a banner on the settings page.

## Status channel

**Tick** (default 10 min, `DISCORD_STATUS_CHANNEL_MS`). Resolve credentials via `loadDiscordBotContext` (without them the tick finds nothing to do). If `DISCORD_APPLICATION_ID` is set and commands are not yet registered this boot, `registerApplicationCommands` `PUT`s `DISCORD_COMMAND_DEFINITIONS`; the full-replace `PUT` is idempotent, so retrying on a later tick after a failure is safe.

**Per-server rename.** Load every non-deleted server with a `status_channel_id`, plus the panel-access admin `steam_id64` set once per tick. For each: read `rcon:status:{serverId}` and `rcon:roster:{serverId}`, build the name `{emoji}{map}_{players}x{queue}_👮{admins}` (offline and zeroed when the status cache is absent or not `connected`, a paused server included; limited to Discord's 100 characters), and call `renameStatusChannel`. `👮N` counts online roster players whose SteamID is in the panel-access set, the same rule as the slash-command gate.

**Rate limiting.** `renameStatusChannel` skips the call when the desired name equals the last applied name (a no-op rename still spends budget). Otherwise it enforces Discord's two renames per ten minutes per channel (`STATUS_CHANNEL_RENAME_WINDOW_MS` = 600000, `STATUS_CHANNEL_MAX_RENAMES_PER_WINDOW` = 2) in the `discord:status-channel:{channelId}` key, so the budget survives restarts. Over budget it reports rate-limited instead of sending, since Discord locks the channel out for minutes otherwise.
