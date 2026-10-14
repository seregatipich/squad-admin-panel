# worker-discord — Data model

Read-only: the worker writes nothing to Postgres.

| Table | Used for |
|---|---|
| `discord_webhooks` | Which webhook gets which event type (URL AES-256-GCM encrypted) |
| `discord_message_templates` | Embed template per event type, falling back to the packaged default |
| `servers` | Display name for embeds; `status_channel_id` and `deleted_at` select status-channel targets |
| `discord_integration` | Guild id and encrypted bot token (`loadDiscordBotContext`) |
| `discord_role_mappings` | Panel role to Discord role, `enabled` rows only |
| `player_discord_links` | Player to Discord user id |
| `players`, `roles` | `players.role_id` for role sync; `steam_id64` joined to `roles.panel_access` (plus the system `Owner` role) for the status channel's admin count |

## Redis

| Key / stream | Direction | Meaning |
|---|---|---|
| `events:global`, `events:server:*` | read (group `discord-notify:v1`) | Event envelopes to deliver as embeds |
| `discord:role-sync` | read (group `discord-role-sync:v1`) | Role-sync requests from the API |
| `discord:role-sync:status` | write | Last role-sync outcome, read by `GET /api/v1/integrations/discord/role-mappings` |
| `rcon:status:{serverId}`, `rcon:roster:{serverId}` | read | worker-rcon's cached status (map, players, queue) and roster (admin count) |
| `discord:status-channel:{channelId}` | read/write | Rename budget: last applied name and timestamps of renames in the current ten-minute window (`STATUS_CHANNEL_RENAME_WINDOW_MS`) |
| `dedup:<group>:<event_id>[:<webhook_id>]`, `discord:notify:attempts:<group>:<event_id>` | read/write | Delivery dedup marks and attempt counter ([flows.md](flows.md#notify)) |
| `worker:heartbeat:discord` | write | Liveness |
