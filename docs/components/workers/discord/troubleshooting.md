# worker-discord — Troubleshooting

Start with `docker compose logs worker-discord --since 5m`.

- **Heartbeat absent:** `REDIS_URL` is unset. If it is set and the key vanishes while the container is up, the notify or role-sync loop is stuck (no completed iteration for about 10 minutes) and the beat stops on purpose; check the logs for the last Discord or Redis error, a restart clears it.
- **"idle — DATABASE_URL/APP_ENCRYPTION_KEY unset":** all three loops are disabled by design; set both.
- **"loop crashed; exiting so the worker restarts":** a loop failed on an error it could not retry and the worker exited on purpose; the `loop` field names which one.
- **A notification arrived late or twice:** a webhook failed and the reclaim sweep (about 30 s, up to 10 attempts) retried it; webhooks that already got it are skipped, so only a crash between the POST and the per-webhook mark can repeat a message. A timed-out POST is not re-posted ("discord webhook post unconfirmed"), so a slow Discord can lose that message instead. "discord delivery still failing after every retry; acknowledging the entry" means the event was given up on.

## Roles are not granted or revoked

1. Read the banner on `/settings/integrations/discord` (it renders `discord:role-sync:status`). «У бота нет права Manage Roles» means Discord answered `403`: the bot needs **Manage Roles** and must sit above every mapped role (above only some fails on the rest).
2. Silence with no banner usually means `discord_integration` is not `enabled` or lacks `guild_id`/`bot_token_encrypted`.
3. No-ops by design: a player without a `player_discord_links` row, a linked player not in the guild (`404`), a mapping with `enabled = false`.
4. A change that did not propagate (best-effort `XADD`) is repaired by the hourly reconcile (`DISCORD_ROLE_SYNC_RECONCILE_MS`); «Синхронизировать сейчас» on the settings page runs it immediately.

## Status channel is not renaming

1. `discord_integration` must be enabled with guild id and bot token (same gate as role sync), and the server must have a `status_channel_id`.
2. The bot needs **Manage Channels** on that channel; otherwise the logs show `discord rejected a channel rename (Missing Permissions)`.
3. Only two renames per ten minutes per channel: a third change is deferred to the next tick; inspect the `renames` timestamps in `discord:status-channel:{channelId}`.
4. A name equal to the last applied one sends no request, which is expected.

## Slash commands do not appear

1. `DISCORD_APPLICATION_ID` must be set, and the bot token needs the `applications.commands` scope (else "discord slash command registration failed; will retry next tick").
2. Registration runs inside the status-channel tick, so the guild id and bot token must be stored.
3. First global registration can take Discord up to an hour to reach clients; that is not a worker fault.
