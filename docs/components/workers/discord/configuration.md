# worker-discord — Configuration

| Name | Required | Default | Description |
|---|---:|---|---|
| `LOG_LEVEL` | no | `info` | Pino log level |
| `REDIS_URL` | no | — | Without it the worker has no heartbeat and no loop |
| `DATABASE_URL` | no | — | Needed together with `APP_ENCRYPTION_KEY`; without either the worker stays in heartbeat-only idle |
| `APP_ENCRYPTION_KEY` | no | — | Base64 32-byte key used to decrypt webhook URLs and the Discord bot token |
| `PANEL_PUBLIC_URL` | no | — | Builds `{player_url}` links in embeds |
| `DISCORD_NOTIFY_RECLAIM_MIN_IDLE_MS` | no | `30000` | Idle time after which the notify loop reclaims an unacked entry from a dead consumer |
| `DISCORD_ROLE_SYNC_RECONCILE_MS` | no | `3600000` | Role-sync drift repair interval; `0` disables the periodic tick (the reactive stream path keeps working) |
| `DISCORD_STATUS_CHANNEL_MS` | no | `600000` (`DEFAULT_STATUS_CHANNEL_TICK_MS`) | Status-channel rename tick; matches the ten-minute window Discord meters renames over |
| `DISCORD_APPLICATION_ID` | no | — | When set, the status-channel loop registers the slash commands once per boot; the status channel works without it |

## Discord bot credentials

Role sync and the status channel share one gate: a guild id and bot token stored in the `discord_integration` singleton row via `PUT /api/v1/integrations/discord`, not in the environment. The bot needs **Manage Roles** (role sync) and **Manage Channels** (status channel) and must sit above every mapped role in the guild hierarchy.

Until the row is enabled and carries both values, `loadDiscordBotContext` (`role-sync.ts`) returns `null` and each loop ticks or consumes requests without touching Discord. Credentials are re-read every cycle, so finishing the setup needs no restart.
